"""From one picture to a solid shape, on this computer: cuts the thing out of its background and works out its form from all sides.

    python kit.py sculpt photo.png --name owl [--tall 0.25] [--fine] [--seed 1]

Runs outside Blender, in a Python with PyTorch. Two free models do the work, both under the MIT licence: TripoSG by VAST-AI (the form)
and BiRefNet_lite by Peng Zheng (the cut-out). This file is written from their published layout and needs none of their code for the
form. Every part is loaded, used and freed again, so a graphics card with 6 GB is enough.
"""
import json
import math
import os
import struct
import sys
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
FILES = {   # What has to be there: from where, at which version, and for each file its size and SHA-256.
    'triposg': ('VAST-AI/TripoSG', '2c1c516d22d58db486a058d98d31bb6177344e06', {
        'transformer/diffusion_pytorch_model.safetensors': (5758280104, '9192b5923f7b605b394192809aa2ceb73bf0f4009674d8e3b999b45bb97d4bf2'),
        'vae/diffusion_pytorch_model.safetensors': (970685468, 'a2e667c24927a5a35e5f19fcb4c75890e9399aa966b6db8131d7df733a750c8b'),
        'image_encoder_dinov2/model.safetensors': (1217522888, '399fba97a95f22c36834418bc69373364a99af3a1153da1c0fb31db567c92e23'),
    }),
    'birefnet': ('ZhengPeng7/BiRefNet_lite', '2ae66b9b0d60c56f52edeb37328a1fa5e425bfcc', {
        'model.safetensors': (177634392, '4417d89795250e698c3cb0ae8df15743810065f646f48a694fdfa7ca052d0815'),
        'birefnet.py': (92134, 'af8568b5be406bf4d2a68a7ed6d72e40f73b37a1fb6fc9ebd71b5b3cbcd069c9'),
        'BiRefNet_config.py': (298, 'e7b8c2a74f6cea6a59553d517f71d47f2c1d90e670a13416af17c25fe2f3dc52'),
    }),
}


def folder():
    """Where the models are."""
    import library
    for d in (os.environ.get('STUDIO_IMAGE3D'), os.path.join(library.ROOT, 'image3d'), os.path.join(os.path.dirname(library.ROOT), 'image3d')):
        if d and os.path.isdir(d):
            return d
    return None


def ready(name='triposg'):
    d = folder()
    return bool(d) and all(os.path.exists(os.path.join(d, name, f)) for f in FILES[name][2])


class Weights:
    """A safetensors file, read piece by piece from the disk."""

    def __init__(self, path):
        with open(path, 'rb') as f:
            n = struct.unpack('<Q', f.read(8))[0]
            self.head = json.loads(f.read(n))
        self.head.pop('__metadata__', None)
        self.data = np.memmap(path, np.uint8, 'r', 8 + n)

    def __getitem__(self, key):
        import torch
        q = self.head[key]
        a, b = q['data_offsets']
        kind = {'F32': np.float32, 'F16': np.float16, 'I64': np.int64, 'BOOL': np.bool_}[q['dtype']]
        return torch.from_numpy(np.array(self.data[a:b]).view(kind).reshape(q['shape']))

    def under(self, prefix, device, dtype):
        return {k[len(prefix):]: self[k].to(device, dtype if self.head[k]['dtype'].startswith('F') else None) for k in self.head if k.startswith(prefix)}


def _norm(x, w, name, eps):
    import torch.nn.functional as F
    return F.layer_norm(x.float(), (x.shape[-1],), w[name + '.weight'].float(), w[name + '.bias'].float(), eps).to(x.dtype)


def _linear(x, w, name):
    import torch.nn.functional as F
    return F.linear(x, w[name + '.weight'], w.get(name + '.bias'))


def _rms(x, w):
    return (x.float() * (x.float().pow(2).mean(-1, keepdim=True) + 1e-6).rsqrt()).to(x.dtype) * w


def _attend(x, about, w, name, heads):
    """Attention the way this model was trained: query, key and value lie side by side before they are dealt out to the heads."""
    import torch
    import torch.nn.functional as F
    q, k, v = _linear(x, w, name + '.to_q'), None, None
    src = x if about is None else about
    k, v = _linear(src, w, name + '.to_k'), _linear(src, w, name + '.to_v')
    n = x.shape[0]
    if about is None:
        q, k, v = torch.cat((q, k, v), -1).view(n, x.shape[1], heads, -1).chunk(3, -1)
    else:
        q = q.view(n, x.shape[1], heads, -1)
        k, v = torch.cat((k, v), -1).view(n, src.shape[1], heads, -1).chunk(2, -1)
    if name + '.norm_q.weight' in w:
        q, k = _rms(q, w[name + '.norm_q.weight']), _rms(k, w[name + '.norm_k.weight'])
    out = F.scaled_dot_product_attention(q.transpose(1, 2), k.transpose(1, 2), v.transpose(1, 2))
    return _linear(out.transpose(1, 2).reshape(n, x.shape[1], -1), w, name + '.to_out.0')


def _forward(x, w, name):
    import torch.nn.functional as F
    return _linear(F.gelu(_linear(x, w, name + '.net.0.proj')), w, name + '.net.2')


def look(picture, where, device, dtype):
    """What the picture shows, as 257 vectors (DINOv2 large)."""
    import torch
    import torch.nn.functional as F
    w = Weights(os.path.join(where, 'image_encoder_dinov2', 'model.safetensors'))
    x = torch.from_numpy(np.asarray(picture.resize((256, 256), 3), np.float32)[16:240, 16:240] / 255).permute(2, 0, 1)[None].to(device)
    x = (x - torch.tensor((.485, .456, .406), device=device).view(1, 3, 1, 1)) / torch.tensor((.229, .224, .225), device=device).view(1, 3, 1, 1)
    e = w.under('embeddings.', device, torch.float32)
    x = F.conv2d(x, e['patch_embeddings.projection.weight'], e['patch_embeddings.projection.bias'], stride=14).flatten(2).transpose(1, 2)
    at = e['position_embeddings']
    grid = F.interpolate(at[:, 1:].reshape(1, 37, 37, -1).permute(0, 3, 1, 2), size=(16, 16), mode='bicubic', align_corners=False).permute(0, 2, 3, 1).reshape(1, 256, -1)
    x = (torch.cat((e['cls_token'], x), 1) + torch.cat((at[:, :1], grid), 1)).to(dtype)
    for i in range(24):
        b = w.under(f'encoder.layer.{i}.', device, dtype)
        h = _norm(x, b, 'norm1', 1e-6)
        q, k, v = (_linear(h, b, f'attention.attention.{n}').view(1, -1, 16, 64).transpose(1, 2) for n in ('query', 'key', 'value'))
        x = x + _linear(F.scaled_dot_product_attention(q, k, v).transpose(1, 2).reshape(1, -1, 1024), b, 'attention.output.dense') * b['layer_scale1.lambda1']
        h = _norm(x, b, 'norm2', 1e-6)
        x = x + _linear(F.gelu(_linear(h, b, 'mlp.fc1')), b, 'mlp.fc2') * b['layer_scale2.lambda1']
    return F.layer_norm(x.float(), (1024,), w['layernorm.weight'].to(device), w['layernorm.bias'].to(device), 1e-6).to(dtype)


def dream(seen, where, device, dtype, steps=50, guide=7.0, tokens=2048, seed=1, say=print):
    """The form as 2048 vectors, drawn out of noise step by step under the eye of the picture."""
    import torch
    w = Weights(os.path.join(where, 'transformer', 'diffusion_pytorch_model.safetensors'))
    blocks = [w.under(f'blocks.{i}.', device, dtype) for i in range(21)]
    rest = {k: w[k].to(device, dtype) for k in w.head if not k.startswith('blocks.')}
    rng = torch.Generator('cpu').manual_seed(seed)
    z = torch.randn((1, tokens, 64), generator=rng).to(device)
    about = torch.cat((torch.zeros_like(seen), seen))
    freq = torch.exp(-math.log(10000) * torch.arange(1024, device=device, dtype=torch.float32) / 1024)
    began = time.time()
    for s in range(steps):
        now, then = 1 - s / steps, 1 - (s + 1) / steps
        a = now * 1000 * freq
        t = torch.cat((a.sin(), a.cos())).to(dtype)[None]
        t = _linear(torch.nn.functional.gelu(_linear(t, rest, 'time_proj.linear_1')), rest, 'time_proj.linear_2')
        x = _linear(z.to(dtype), rest, 'proj_in')
        x = torch.cat((t[:, None], x), 1).repeat(2, 1, 1)
        kept = []
        for i, b in enumerate(blocks):
            if i > 10:
                x = _norm(_linear(torch.cat((kept.pop(), x), -1), b, 'skip_linear'), b, 'skip_norm', 1e-5)
            x = x + _attend(_norm(x, b, 'norm1', 1e-5), None, b, 'attn1', 16)
            x = x + _attend(_norm(x, b, 'norm2', 1e-5), about, b, 'attn2', 16)
            x = x + _forward(_norm(x, b, 'norm3', 1e-5), b, 'ff')
            if i < 10:
                kept.append(x)
        x = _linear(_norm(x, rest, 'norm_out', 1e-5)[:, -tokens:], rest, 'proj_out').float()
        z = z + (now - then) * (x[:1] + guide * (x[1:] - x[:1]))
        if s == 2:
            say(f'figure: about {(time.time() - began) / 3 * steps:.0f} s for the form')
    return z


def solid(z, where, device, dtype, fine=256, say=print):
    """The form as a grid of distances: coarse everywhere, then finer and finer near the skin. Inside is positive."""
    import torch
    import torch.nn.functional as F
    w = Weights(os.path.join(where, 'vae', 'diffusion_pytorch_model.safetensors'))
    x = F.linear(z.to(dtype), w['post_quant.weight'].to(device, dtype), w['post_quant.bias'].to(device, dtype))
    for i in range(16):
        b = w.under(f'decoder.blocks.{i}.', device, dtype)
        x = x + _attend(_norm(x, b, 'norm1', 1e-5), None, b, 'attn1', 8)
        x = x + _forward(_norm(x, b, 'norm3', 1e-5), b, 'ff')
    b = w.under('decoder.blocks.16.', device, dtype)
    d = {k: w['decoder.' + k].to(device, dtype) for k in ('norm_out.weight', 'norm_out.bias', 'proj_out.weight', 'proj_out.bias', 'proj_query.weight', 'proj_query.bias')}
    about = _norm(x, b, 'attn2.norm_cross', 1e-5)
    kv = torch.cat((_linear(about, b, 'attn2.to_k'), _linear(about, b, 'attn2.to_v')), -1).view(1, about.shape[1], 8, -1)
    k, v = (q.transpose(1, 2) for q in kv.chunk(2, -1))
    freq = 2.0 ** torch.arange(8, device=device, dtype=torch.float32)

    def ask(p):
        out = []
        for i in range(0, len(p), 60000):
            q = p[i:i + 60000].float()
            a = (q[..., None] * freq).reshape(len(q), -1)
            h = _linear(torch.cat((q, a.sin(), a.cos()), -1).to(dtype)[None], d, 'proj_query')
            g = _linear(_norm(h, b, 'norm2', 1e-5), b, 'attn2.to_q').view(1, len(q), 8, -1).transpose(1, 2)
            h = h + _linear(F.scaled_dot_product_attention(g, k, v).transpose(1, 2).reshape(1, len(q), -1), b, 'attn2.to_out.0')
            h = h + _forward(_norm(h, b, 'norm3', 1e-5), b, 'ff')
            out.append(_linear(_norm(h, d, 'norm_out', 1e-5), d, 'proj_out')[0, :, 0].float())
        return torch.cat(out)
    box, n = 1.005, fine // 4
    line = torch.linspace(-box, box, n + 1, device=device)
    V = ask(torch.stack(torch.meshgrid(line, line, line, indexing='ij'), -1).reshape(-1, 3)).view(n + 1, n + 1, n + 1)
    if not (V > 0).any() or not (V < 0).any():
        raise RuntimeError('no form was found in this picture; try another seed or a clearer picture')
    while n < fine:
        n *= 2
        sign = (V > 0).float()[None, None]
        near = (F.max_pool3d(sign, 3, 1, 1) - (1 - F.max_pool3d(1 - sign, 3, 1, 1))) > .5
        near = F.interpolate(near.half(), size=(n + 1,) * 3, mode='trilinear', align_corners=True)[0, 0] > .01
        del sign
        V = F.interpolate(V[None, None], size=(n + 1,) * 3, mode='trilinear', align_corners=True)[0, 0]
        at = near.nonzero()
        del near
        say(f'figure: {len(at):,} points at {n} steps')
        vals = torch.cat([ask(at[i:i + 600000].float() / n * 2 * box - box) for i in range(0, len(at), 600000)])
        V[at[:, 0], at[:, 1], at[:, 2]] = vals
        del at, vals
    return V.half().cpu().numpy(), box


def cut_out(picture, where, device, say=print):
    """How much of each pixel belongs to the thing in the picture, 0 to 1 (BiRefNet)."""
    import importlib.util
    import types

    import torch
    import torch.nn as nn
    import torch.nn.functional as F

    def deform(input, offset, weight, bias=None, stride=(1, 1), padding=(0, 0), dilation=(1, 1), mask=None):
        """Deformable convolution without torchvision."""
        x, (kh, kw) = input, weight.shape[-2:]
        two = lambda q: q if isinstance(q, (tuple, list)) else (q, q)
        (sy, sx), (py, px) = two(stride), two(padding)
        n, c, h, w_ = x.shape
        oh, ow = offset.shape[-2:]
        gy, gx = torch.meshgrid(torch.arange(oh, device=x.device, dtype=torch.float32) * sy - py, torch.arange(ow, device=x.device, dtype=torch.float32) * sx - px, indexing='ij')
        out = 0
        for i in range(kh * kw):
            y = gy + i // kw + offset[:, 2 * i].float()
            q = gx + i % kw + offset[:, 2 * i + 1].float()
            grid = torch.stack((2 * q / max(w_ - 1, 1) - 1, 2 * y / max(h - 1, 1) - 1), -1)
            s = F.grid_sample(x.float(), grid, mode='bilinear', padding_mode='zeros', align_corners=True).to(x.dtype)
            if mask is not None:
                s = s * mask[:, i:i + 1]
            out = out + F.conv2d(s, weight[:, :, i // kw, i % kw][..., None, None])
        return out if bias is None else out + bias.view(1, -1, 1, 1)

    def rearrange(x, how, hg=None, wg=None):
        how = ''.join(how.split())
        if how in ('bc(hgh)(wgw)->(bhgwg)chw', 'bc(hgh)(wgw)->b(chgwg)hw'):
            b, c, h, w_ = x.shape
            y = x.view(b, c, hg, h // hg, wg, w_ // wg)
            return y.permute(0, 2, 4, 1, 3, 5).reshape(b * hg * wg, c, h // hg, w_ // wg) if '(bhgwg)' in how else y.permute(0, 1, 2, 4, 3, 5).reshape(b, c * hg * wg, h // hg, w_ // wg)
        raise NotImplementedError(how)

    def laplacian(x, kernel_size):
        k = torch.ones(kernel_size, kernel_size, device=x.device, dtype=x.dtype)
        k[kernel_size // 2, kernel_size // 2] = 1 - kernel_size ** 2
        p = kernel_size // 2
        return F.conv2d(F.pad(x, (p,) * 4, mode='reflect'), (k / k.abs().sum())[None, None])

    class DropPath(nn.Module):
        def __init__(self, p=0.0, *_, **__):
            super().__init__()

        def forward(self, x):
            return x

    class Config:
        def __init__(self, **k):
            self.__dict__.update(k)

    class Model(nn.Module):
        def __init__(self, *_, **__):
            super().__init__()

        def post_init(self):
            pass
    nothing = lambda *a, **k: None
    stand_in = {'timm': {}, 'timm.layers': dict(DropPath=DropPath, to_2tuple=lambda q: q if isinstance(q, tuple) else (q, q), trunc_normal_=nothing), 'torchvision': {}, 'torchvision.ops': dict(deform_conv2d=deform),
                'torchvision.models': dict.fromkeys(('vgg16', 'vgg16_bn', 'VGG16_Weights', 'VGG16_BN_Weights', 'resnet50', 'ResNet50_Weights')), 'kornia': {}, 'kornia.filters': dict(laplacian=laplacian),
                'einops': dict(rearrange=rearrange), 'transformers': dict(PretrainedConfig=Config, PreTrainedModel=Model)}
    before = {k: sys.modules.get(k) for k in stand_in}
    try:
        for k, v in stand_in.items():
            m = types.ModuleType(k)
            m.__dict__.update(v)
            sys.modules[k] = m
        pack = types.ModuleType('birefnet_pack')
        pack.__path__ = [os.path.join(where)]
        sys.modules['birefnet_pack'] = pack
        for n in ('BiRefNet_config', 'birefnet'):
            spec = importlib.util.spec_from_file_location(f'birefnet_pack.{n}', os.path.join(where, n + '.py'))
            mod = importlib.util.module_from_spec(spec)
            sys.modules[f'birefnet_pack.{n}'] = mod
            spec.loader.exec_module(mod)
        net = mod.BiRefNet(bb_pretrained=False, config=sys.modules['birefnet_pack.BiRefNet_config'].BiRefNetConfig(bb_pretrained=False))
    finally:
        for k, v in before.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v
    w = Weights(os.path.join(where, 'model.safetensors'))
    lost = net.load_state_dict({k: w[k].float() for k in w.head}, strict=False)
    if lost.missing_keys:
        raise RuntimeError(f'the cut-out model does not fit: {lost.missing_keys[:3]}')
    net = net.to(device).eval()
    size = 1024
    x = torch.from_numpy(np.asarray(picture.convert('RGB').resize((size, size), 3), np.float32) / 255).permute(2, 0, 1)[None].to(device)
    x = (x - torch.tensor((.485, .456, .406), device=device).view(1, 3, 1, 1)) / torch.tensor((.229, .224, .225), device=device).view(1, 3, 1, 1)
    with torch.autocast(device, torch.float16, enabled=device == 'cuda'):
        y = net(x)[-1].float().sigmoid()
    y = F.interpolate(y, size=(picture.height, picture.width), mode='bilinear', align_corners=False)[0, 0].cpu().numpy()
    del net
    return y


def largest(mask):
    """Only the main thing: blobs under a twentieth of the largest go."""
    try:
        from scipy import ndimage
    except ImportError:
        return mask
    lab, n = ndimage.label(mask > .5)
    if n < 2:
        return mask
    size = np.bincount(lab.reshape(-1))[1:]
    keep = np.r_[False, size > size.max() * .05]
    return np.where((lab == 0) | keep[lab], mask, 0)


def apart(rgb, alpha, reach):
    """The colours of the thing alone: without the old background that shines through at its edge."""
    def blur(a):   # A box mean by running sums.
        for axis in (0, 1):
            n, pad = a.shape[axis], [(0, 0)] * a.ndim
            pad[axis] = (reach + 1, reach)
            run = np.cumsum(np.pad(a.astype(np.float64), pad, mode='edge'), axis)
            a = (np.take(run, np.arange(n) + 2 * reach + 1, axis) - np.take(run, np.arange(n), axis)) / (2 * reach + 1)
        return a.astype(np.float32)
    a = alpha[..., None]
    sure = np.clip((a - .5) * 2, 0, 1) ** 2
    near = blur(rgb * sure) / np.maximum(blur(np.repeat(sure, 3, 2)), 1e-3)
    known = np.clip(blur(sure), 0, 1) > .01
    return np.where((a < .98) & known, near * (1 - a) + rgb * a, rgb)


def openings(alpha):
    """Places inside the thing where the ground shows: (label map, [(label, x, y, share of the picture), ...]), the largest first."""
    try:
        from scipy import ndimage
    except ImportError:
        return None, []
    lab, n = ndimage.label(alpha < .5)
    rim = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]])))
    size, found = np.bincount(lab.reshape(-1), minlength=n + 1), []
    for k in range(1, n + 1):
        if k in rim or size[k] < alpha.size * .0004:
            continue
        ys, xs = np.nonzero(lab == k)
        mid = np.argmin(abs(xs - np.median(xs)) + abs(ys - np.median(ys)))   # A point that lies in it.
        found.append((k, int(xs[mid]), int(ys[mid]), size[k] / alpha.size))
    return lab, sorted(found, key=lambda f: -f[3])


def cut(args):
    """photo.png [--out cutout.png] [--on white|none|RRGGBB] [--trim] [--fill X,Y ...]: takes the main thing out of its background. --fill keeps
    what is in an opening, such as the fruit in a basket; without it, openings are named."""
    import torch
    from PIL import Image, ImageOps
    path = args[0]
    given = lambda f, d: args[args.index(f) + 1] if f in args else d
    out, ground = given('--out', os.path.splitext(path)[0] + '-cut.png'), given('--on', 'none').lstrip('#').lower()
    if not ready('birefnet'):
        print('figure: the cut-out model is not here. python kit.py get image3d says how large it is')
        return 2
    began, device = time.time(), 'cuda' if torch.cuda.is_available() else 'cpu'
    im = ImageOps.exif_transpose(Image.open(path)).convert('RGB')
    with torch.no_grad():
        alpha = largest(cut_out(im, os.path.join(folder(), 'birefnet'), device))
    alpha = np.clip((alpha - .06) / .88, 0, 1)
    if (alpha > .5).mean() < .002:
        print('figure: nothing stands out in this picture')
        return 2
    lab, holes = openings(alpha)
    wanted = [tuple(int(v) for v in args[i + 1].split(',')) for i, a in enumerate(args) if a == '--fill']
    for x, y in wanted:
        k = lab[y, x] if lab is not None and 0 <= y < im.height and 0 <= x < im.width else 0
        if k not in [h[0] for h in holes]:
            print(f'figure: there is no opening at {x},{y}')
            continue
        from scipy import ndimage
        alpha = np.maximum(alpha, ndimage.gaussian_filter(ndimage.binary_dilation(lab == k, iterations=max(4, max(im.size) // 250)).astype(np.float32), 1))
    left = [h for h in holes if not any(lab[y, x] == h[0] for x, y in wanted if 0 <= y < im.height and 0 <= x < im.width)]
    rgb = apart(np.asarray(im, np.float32), alpha, max(3, max(im.size) // 300))
    if ground == 'none':
        done = Image.fromarray(np.dstack([rgb, alpha * 255]).clip(0, 255).astype(np.uint8))
    else:
        back = np.array({'white': (255, 255, 255), 'black': (0, 0, 0)}.get(ground) or tuple(int(ground[i:i + 2], 16) for i in (0, 2, 4)), np.float32)
        done = Image.fromarray((rgb * alpha[..., None] + back * (1 - alpha[..., None])).clip(0, 255).astype(np.uint8))
    if '--trim' in args:
        ys, xs = np.nonzero(alpha > .03)
        done = done.crop((max(0, xs.min() - 8), max(0, ys.min() - 8), min(im.width, xs.max() + 9), min(im.height, ys.max() + 9)))
    done.save(out)
    print(f'figure: {out}, {done.width}x{done.height}, on {"nothing (transparent)" if ground == "none" else ground}, in {time.time() - began:.0f} s. Look at it once; there is nothing to install or to refine by hand.')
    if left:
        print('figure: the ground shows through at', '; '.join(f'{x},{y} ({s:.1%} of the picture)' for _, x, y, s in left[:6]) + '. If one of these belongs to the thing, run again with --fill X,Y')
    return 0


def main(args):
    """picture, folder for the results, name, and options. Leaves NAME-form.npz, NAME-mask.png and NAME-cut.png."""
    if args and args[0] == 'cut':
        return cut(args[1:])
    import torch
    from PIL import Image, ImageOps
    path, out, name = args[:3]
    given = lambda f, d: type(d)(args[args.index(f) + 1]) if f in args else d
    seed, steps, fine = given('--seed', 1), given('--steps', 50), 384 if '--fine' in args else 256
    where = folder()
    if not ready():
        print('figure: the models are not here. python kit.py get image3d says what they are and how large')
        return 2
    device = 'cuda' if torch.cuda.is_available() else 'cpu'
    dtype = torch.float16 if device == 'cuda' else torch.float32
    if device == 'cpu':
        print('figure: no NVIDIA card for PyTorch here; on the processor this takes very long')
    say = lambda s: print(s, flush=True)
    began = time.time()
    im = ImageOps.exif_transpose(Image.open(path))
    if max(im.size) > 2048:
        im.thumbnail((2048, 2048), 1)
    im = im.convert('RGBA')
    alpha = np.asarray(im, np.float32)[..., 3] / 255
    with torch.no_grad():
        if alpha.min() > .5:
            if ready('birefnet'):
                alpha = largest(cut_out(im, os.path.join(where, 'birefnet'), device))
                torch.cuda.empty_cache() if device == 'cuda' else None
                say(f'figure: cut out in {time.time() - began:.0f} s')
            else:
                say('figure: the cut-out model is not here; the background has to be plain')
                a = np.asarray(im, np.float32)[..., :3] / 255
                rim = np.concatenate([a[:4].reshape(-1, 3), a[-4:].reshape(-1, 3), a[:, :4].reshape(-1, 3), a[:, -4:].reshape(-1, 3)])
                alpha = largest((np.linalg.norm(a - np.median(rim, 0), axis=2) > .12).astype(np.float32))
        ys, xs = np.nonzero(alpha > .5)
        if len(ys) < alpha.size * .002:
            print('figure: nothing stands out in this picture')
            return 2
        os.makedirs(out, exist_ok=True)
        stem = os.path.join(out, name)
        Image.fromarray((alpha * 255).astype(np.uint8)).save(stem + '-mask.png')
        rgb = np.asarray(im, np.float32)[..., :3]
        Image.fromarray(np.dstack([rgb, alpha * 255]).astype(np.uint8)).save(stem + '-cut.png')
        y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
        side = int(max(y1 - y0, x1 - x0) * 1.2)
        page = np.full((side, side, 3), 255, np.float32)
        a = alpha[y0:y1, x0:x1, None]
        oy, ox = (side - (y1 - y0)) // 2, (side - (x1 - x0)) // 2
        page[oy:oy + y1 - y0, ox:ox + x1 - x0] = rgb[y0:y1, x0:x1] * a + 255 * (1 - a)
        seen = look(Image.fromarray(page.astype(np.uint8)), os.path.join(where, 'triposg'), device, dtype)
        z = dream(seen, os.path.join(where, 'triposg'), device, dtype, steps, seed=seed, say=say)
        torch.cuda.empty_cache() if device == 'cuda' else None
        say(f'figure: form found after {time.time() - began:.0f} s')
        V, box = solid(z, os.path.join(where, 'triposg'), device, dtype, fine, say)
    np.savez(stem + '-form.npz', grid=V, box=box, seed=seed)
    say(f'figure: {stem}-form.npz, {time.time() - began:.0f} s')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
