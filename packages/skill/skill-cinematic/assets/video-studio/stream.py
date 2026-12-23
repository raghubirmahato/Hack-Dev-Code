"""Run big networks in little memory: matrices stay in their file on the disk; each visits the graphics card, a few rows at a time,
only while it works. What fits into the allowed memory stays on the card, so more memory means more speed and never another picture."""
import gc
import os
import sys
import numpy as np
import torch
import torch.nn.functional as F
import gguf
from accelerate import init_empty_weights
from diffusers.quantizers.gguf.utils import dequantize_functions
Q = gguf.GGMLQuantizationType
PIECE = 12_000_000   # Numbers unpacked at once.


def room():
    """Free memory in GB: on the graphics card, and of the computer."""
    card = torch.cuda.mem_get_info()[0] / 1e9 if torch.cuda.is_available() else 0.0
    try:
        if sys.platform == 'win32':
            import ctypes
            class Status(ctypes.Structure):
                _fields_ = [('size', ctypes.c_ulong), ('load', ctypes.c_ulong)] + [(k, ctypes.c_ulonglong) for k in ('total', 'free', 'a', 'b', 'c', 'd', 'e')]
            m = Status()
            m.size = ctypes.sizeof(Status)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
            return card, m.free / 1e9
        return card, os.sysconf('SC_AVPHYS_PAGES') * os.sysconf('SC_PAGE_SIZE') / 1e9
    except (OSError, ValueError, AttributeError):
        return card, 4.0


class Store:
    def __init__(self, path, stay=0.0, dtype=torch.bfloat16, near=0.0):
        # Only the table of contents is kept: a file that is mapped into memory fills it as it is read.
        g = gguf.GGUFReader(path)
        self.t = {t.name: (Q(t.tensor_type), tuple(int(v) for v in reversed(t.shape)), int(t.data_offset), int(t.n_bytes)) for t in g.tensors}
        del g
        gc.collect()
        self.file = open(path, 'rb', buffering=0)
        self.near, self.shelf = int(near * 1e9), {}   # What may wait in ordinary memory instead of on the disk.
        self.stay, self.home, self.dtype, self.moved = int(stay * 1e9), {}, dtype, 0

    def shape(self, name):
        return self.t[name][1]

    def raw(self, name, a, b):
        """The packed rows a to b, on the card."""
        _, shape, at, size = self.t[name]
        if name in self.home:
            return self.home[name][a:b]
        wide = size // shape[0]
        if size <= self.stay and a == 0 and shape[0] > 1:
            self.stay -= size
            self.home[name] = self.read(at, size).view(shape[0], wide)
            return self.home[name][a:b]
        self.moved += (b - a) * wide
        if name not in self.shelf and size <= self.near and a == 0 and shape[0] > 1:
            self.near -= size
            self.shelf[name] = self.read(at, size, 'cpu').view(shape[0], wide)
        if name in self.shelf:
            return self.shelf[name][a:b].to('cuda', non_blocking=True)
        return self.read(at + a * wide, (b - a) * wide).view(b - a, wide)

    def give_way(self):
        """Let go of everything that only stayed for speed."""
        self.home.clear()
        self.stay = 0
        drop()

    def read(self, at, size, where='cuda'):
        buffer = np.empty(size, np.uint8)
        self.file.seek(at)
        view, done = memoryview(buffer), 0
        while done < size:
            done += self.file.readinto(view[done:done + (1 << 26)])
        return torch.from_numpy(buffer).to(where)

    def rows(self, name, a, b):
        wide = int(np.prod(self.shape(name)[1:]) or 1)
        r = self.raw(name, a, b)
        kind = self.t[name][0]
        if kind == Q.F32:
            return r.reshape(-1).view(torch.float32).view(b - a, wide).to(self.dtype)
        if kind == Q.F16:
            return r.reshape(-1).view(torch.float16).view(b - a, wide).to(self.dtype)
        if kind == Q.BF16:
            return r.reshape(-1).view(torch.bfloat16).view(b - a, wide).to(self.dtype)
        block, size = gguf.GGML_QUANT_SIZES[kind]
        return dequantize_functions[kind](r.reshape(-1, size), block, size).reshape(b - a, wide).to(self.dtype)

    def whole(self, name):
        s = self.shape(name)
        return self.rows(name, 0, s[0]).reshape(s)


class Wide(torch.nn.Module):
    """A matrix that is never whole on the card unless there is room."""

    def __init__(self, store, name, bias=None, part=0, parts=1):
        super().__init__()
        self.store, self.name, self.bias = store, name, bias
        rows = store.shape(name)[0]
        self.a, self.b, self.step = rows * part // parts, rows * (part + 1) // parts, max(16, PIECE // store.shape(name)[1])
        self.in_features, self.out_features = store.shape(name)[1], self.b - self.a
        self.weight = torch.nn.Parameter(torch.empty(0, dtype=store.dtype, device='cuda'), requires_grad=False)
        self.add = None   # What later training changed: (down, up, change of the bias).

    def forward(self, x):
        x = x.to(self.store.dtype)
        if self.a == 0 and self.b - self.a <= self.step:
            y = F.linear(x, self.store.rows(self.name, self.a, self.b))
        else:
            y = x.new_empty(*x.shape[:-1], self.b - self.a)
            for r in range(self.a, self.b, self.step):
                e = min(self.b, r + self.step)
                y[..., r - self.a:e - self.a] = F.linear(x, self.store.rows(self.name, r, e))
        if self.add is not None:
            down, up, more = self.add
            flat_x, flat_y = x.reshape(-1, x.shape[-1]), y.view(-1, y.shape[-1])
            for r in range(0, len(flat_x), 4096):   # In slices and in place: a long clip has no room for a second copy.
                flat_y[r:r + 4096] += F.linear(F.linear(flat_x[r:r + 4096], down), up)
            if more is not None:
                y += more
        if self.bias is not None:
            y += self.store.whole(self.bias).to(y)
        return y


class Words(torch.nn.Module):
    """An embedding that fetches only the words it needs."""

    def __init__(self, store, name):
        super().__init__()
        self.store, self.name = store, name
        self.weight = torch.nn.Parameter(torch.empty(0, dtype=store.dtype, device='cuda'), requires_grad=False)

    def forward(self, ids):
        some, back = torch.unique(ids.cpu(), return_inverse=True)
        return torch.cat([self.store.rows(self.name, int(i), int(i) + 1) for i in some])[back.to('cuda')]


def fit(model, store, where):
    """Give an empty network its weights. where(name) -> (tensor name, part, parts); large matrices stay in the file."""
    for path, m in list(model.named_modules()):
        if isinstance(m, torch.nn.Linear):
            name, part, parts = where(path + '.weight')
            b = where(path + '.bias')[0] if m.bias is not None else None
            new = Wide(store, name, b, part, parts)
        elif isinstance(m, torch.nn.Embedding):
            new = Words(store, where(path + '.weight')[0])
        else:
            for k, p in list(m.named_parameters(recurse=False)):
                if p.device.type == 'meta':
                    setattr(m, k, torch.nn.Parameter(store.whole(where(f'{path}.{k}'.lstrip('.'))[0]).reshape(p.shape), requires_grad=False))
            continue
        up, _, leaf = path.rpartition('.')
        parent = model.get_submodule(up) if up else model
        if leaf.isdigit(): parent[int(leaf)] = new
        else: setattr(parent, leaf, new)
    for m in model.modules():
        for k, b in list(m.named_buffers(recurse=False)):
            m._buffers[k] = b.to('cuda')
    return model.eval()


def thrift(net, step=8192):
    """Let the movement model work on long, large clips: it kept timings for every patch, though a clip has only two."""
    embed = net.condition_embedder.forward
    where = {}

    def once(timestep, words, picture=None, timestep_seq_len=None):
        if timestep_seq_len is None:
            return embed(timestep, words, picture)
        some, where['of'] = torch.unique(timestep, return_inverse=True)
        temb, proj, words, picture = embed(some, words, picture, timestep_seq_len=len(some))
        return temb[:, where['of']], proj, words, picture

    def work(b, x, words, temb, turn):
        table, of, n = (b.scale_shift_table.unsqueeze(0) + temb.float())[0], where['of'], x.shape[1]
        seen = torch.empty_like(x)
        for r in range(0, n, step):
            m = table[of[r:r + step]]
            seen[:, r:r + step] = b.norm1(x[:, r:r + step].float()) * (1 + m[:, 1]) + m[:, 0]
        got = b.attn1(seen, None, None, turn)
        del seen
        x = x.clone()
        for r in range(0, n, step):
            x[:, r:r + step] = x[:, r:r + step].float() + got[:, r:r + step] * table[of[r:r + step]][:, 2]
        del got
        x += b.attn2(b.norm2(x.float()).type_as(x), words, None, None)
        for r in range(0, n, step):
            m = table[of[r:r + step]]
            y = b.ffn((b.norm3(x[:, r:r + step].float()) * (1 + m[:, 4]) + m[:, 3]).type_as(x))
            x[:, r:r + step] = x[:, r:r + step].float() + y.float() * m[:, 5]
        return x

    net.condition_embedder.forward = once
    for b in net.blocks:
        old = b.forward
        b.forward = lambda x, words, temb, turn, b=b, old=old: work(b, x, words, temb, turn) if temb.ndim == 4 else old(x, words, temb, turn)


def learn(model, path, before='diffusion_model.'):
    """Lay later training (a LoRA) over a network without touching its files. Returns how many layers it changed."""
    from safetensors import safe_open
    done = 0
    with safe_open(path, 'pt') as f:
        keys = set(f.keys())
        get = lambda k: f.get_tensor(k).to('cuda', torch.bfloat16) if k in keys else None
        for m in model.modules():
            if isinstance(m, Wide):
                n = before + m.name.removesuffix('.weight')
                if n + '.lora_down.weight' in keys:
                    m.add = (get(n + '.lora_down.weight'), get(n + '.lora_up.weight'), get(n + '.diff_b'))
                    done += 1
    return done


def aside(model, where):
    """Send what `learn` laid over a network off the card, or back."""
    for m in model.modules():
        if getattr(m, 'add', None) is not None:
            m.add = tuple(None if t is None else t.to(where) for t in m.add)


def drop():
    gc.collect(); torch.cuda.empty_cache()
