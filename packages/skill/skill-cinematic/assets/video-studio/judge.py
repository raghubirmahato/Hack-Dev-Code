"""Eyes for the painter: a small vision model on this computer that answers questions about a picture.

    python kit.py look picture.png "How many boats are there?" ["Is anybody holding an umbrella?" ...]
    python kit.py look --jobs look.json --out facts.json      [{"image": "a.png", "check": {"oars": 2, "Is somebody standing in the water?": "no"}}, ...]: how sure it is that each is so

Qwen3-VL-4B by Alibaba (Apache 2.0). It runs in pieces like the painter.
"""
import json
import os
import re
import sys
import time


def text_name(n):
    import painter
    if n == 'lm_head.weight':
        return 'output.weight', 0, 1
    return painter.qwen(n.replace('model.language_model.', 'model.'))


def eye_name(n):
    for a, b in (('patch_embed.proj.', 'v.patch_embd.'), ('pos_embed.', 'v.position_embd.'), ('blocks.', 'v.blk.'), ('.norm1.', '.ln1.'), ('.norm2.', '.ln2.'), ('.attn.qkv.', '.attn_qkv.'), ('.attn.proj.', '.attn_out.'),
                 ('.mlp.linear_fc1.', '.ffn_up.'), ('.mlp.linear_fc2.', '.ffn_down.'), ('merger.norm.', 'v.post_ln.') if n.startswith('merger') else ('', ''), ('merger.linear_fc1.', 'mm.0.') if n.startswith('merger') else ('', ''),
                 ('merger.linear_fc2.', 'mm.2.') if n.startswith('merger') else ('', '')):
        if a:
            n = n.replace(a, b)
    for i, layer in enumerate((5, 11, 17)):
        n = n.replace(f'deepstack_merger_list.{i}.', f'v.deepstack.{layer}.')
    return n.replace('.linear_fc', '.fc')


class Eye:
    def __init__(self, studio=None, memory=None):
        import painter
        self.s = studio or painter.Studio(memory)
        self.torch, self.d = self.s.torch, self.s.d + 'eye/'
        torch, stream = self.torch, self.s.stream
        from accelerate import init_empty_weights
        from transformers import AutoConfig, AutoTokenizer, Qwen3VLForConditionalGeneration
        self.read = AutoTokenizer.from_pretrained(self.d)
        with init_empty_weights(include_buffers=False):
            net = Qwen3VLForConditionalGeneration(AutoConfig.from_pretrained(self.d)).to(torch.bfloat16)
        eyes = stream.Store(self.d + 'mmproj-Qwen3VL-4B-Instruct-F16.gguf')
        for n, p in list(net.model.visual.named_parameters()):
            k = eye_name(n)
            t = torch.stack([eyes.whole(k), eyes.whole(k + '.1')], 2) if n == 'patch_embed.proj.weight' else eyes.whole(k)
            up, _, leaf = n.rpartition('.')
            assert t.shape == p.shape, (n, t.shape, p.shape)
            setattr(net.model.visual.get_submodule(up), leaf, torch.nn.Parameter(t, requires_grad=False))
        store = stream.Store(self.d + 'Qwen3VL-4B-Instruct-Q4_K_M.gguf', max(0.0, self.s.card - 2.5), near=max(0.0, self.s.ram - 3.2))
        visual, net.model.visual = net.model.visual, torch.nn.Identity()
        where = lambda n: ('token_embd.weight', 0, 1) if n == 'lm_head.weight' and 'output.weight' not in store.t else text_name(n)
        stream.fit(net, store, where)
        for m in visual.modules():
            for k, b in list(m.named_buffers(recurse=False)):
                m._buffers[k] = b.to('cuda')
        net.model.visual, net.store = visual, store
        self.net = net.eval()

    def ready(self, picture, question):
        from PIL import Image
        import numpy as np
        torch = self.torch
        im = picture if not isinstance(picture, str) else Image.open(picture).convert('RGB')
        k = min(1.0, (1024 * 1024 / (im.width * im.height)) ** .5)
        w, h = (max(2, round(v * k / 32)) * 2 for v in im.size)   # In patches of 16; four of them make one word.
        p = torch.from_numpy(np.array(im.resize((w * 16, h * 16), Image.BICUBIC))).to('cuda').permute(2, 0, 1).float() / 127.5 - 1
        p = p[None].expand(2, -1, -1, -1).reshape(2, 3, h // 2, 2, 16, w // 2, 2, 16).permute(2, 5, 3, 6, 1, 0, 4, 7).reshape(h * w, -1).to(torch.bfloat16)
        said = f'<|im_start|>user\n<|vision_start|>{"<|image_pad|>" * (h * w // 4)}<|vision_end|>{question}<|im_end|>\n<|im_start|>assistant\n'
        ids = self.read(said, return_tensors='pt').input_ids.to('cuda')
        x = dict(input_ids=ids, attention_mask=torch.ones_like(ids), pixel_values=p, image_grid_thw=torch.tensor([[1, h, w]], device='cuda'), mm_token_type_ids=(ids == self.read.convert_tokens_to_ids('<|image_pad|>')).int())
        return x

    def ask(self, picture, question, most=60):
        """One answer in words."""
        torch = self.torch
        x = self.ready(picture, question)
        ids = x['input_ids']
        with torch.no_grad():
            y = self.net.generate(**x, max_new_tokens=most, do_sample=False, temperature=None, top_p=None, top_k=None)
        return self.read.decode(y[0, ids.shape[1]:], skip_special_tokens=True).strip()

    def sure(self, picture, question, answers=('Yes', 'No')):
        """How sure it is of each answer, from 0 to 1; answers: single words or numbers."""
        torch = self.torch
        with torch.no_grad():
            y = self.net(**self.ready(picture, question), logits_to_keep=1).logits[0, -1].float().softmax(-1)
        p = [float(sum(y[self.read.encode(w)[0]] for w in {a, a.lower()})) for a in answers]
        return [v / max(1e-9, sum(p)) for v in p]


    def facts(self, picture, questions):
        """How sure it is of the first answer to each (question, answers)."""
        return [p[0] for p in self.weigh(picture, questions)]

    def weigh(self, picture, questions):
        """How sure it is of every answer to each (question, answers). It looks at the picture once and keeps what it saw, so more questions cost little."""
        torch, end = self.torch, self.read.convert_tokens_to_ids('<|vision_end|>')
        x, out = self.ready(picture, ''), []
        n = int((x['input_ids'][0] == end).nonzero()[-1]) + 1
        with torch.no_grad():
            seen = self.net(**{k: v[:, :n] if k in ('input_ids', 'attention_mask', 'mm_token_type_ids') else v for k, v in x.items()}, use_cache=True, logits_to_keep=1).past_key_values
            at = n + int(self.net.model.rope_deltas.reshape(-1)[0])
            ids = [self.read(f'{q}<|im_end|>\n<|im_start|>assistant\n').input_ids for q, _ in questions]
            ends, m = [sum(map(len, ids[:k + 1])) for k in range(len(ids))], sum(map(len, ids))
            # All questions in one go, each sees the picture and itself but no other question: one memory of the picture serves them all.
            may = torch.zeros(m, n + m, dtype=torch.bool, device='cuda')
            may[:, :n] = True
            for r, b in zip(ids, ends):
                may[b - len(r):b, n + b - len(r):n + b] = torch.ones(len(r), len(r), dtype=torch.bool, device='cuda').tril()
            hide = torch.zeros(1, 1, m, n + m, dtype=torch.bfloat16, device='cuda').masked_fill(~may, torch.finfo(torch.bfloat16).min)
            y = self.net(input_ids=torch.tensor([sum(ids, [])], device='cuda'), past_key_values=seen, attention_mask=hide, use_cache=True,
                         position_ids=torch.cat([at + torch.arange(len(r), device='cuda') for r in ids]).expand(3, 1, m), logits_to_keep=torch.tensor(ends, device='cuda') - 1).logits[0]
            for z, (_, answers) in zip(y.float().softmax(-1), questions):
                p = [float(sum(z[self.read.encode(w)[0]] for w in {v, v.lower()})) for v in answers]
                out.append([v / max(1e-9, sum(p)) for v in p])
        return out


def known(what, names):
    """A question without names: {"Kiran": "the man"}."""
    for name in sorted(names or {}, key=len, reverse=True):
        what = re.sub(rf'\b{re.escape(name)}\b', names[name], what)
    return what


def question(what, right):
    """'oars', 2 -> a question it answers reliably, and the answers to weigh. Counting works; "find the mistake" does not: it praises everything."""
    if what.rstrip().endswith('?'):
        return what.strip() + ' Answer Yes or No.', ('Yes', 'No') if str(right).lower() in ('yes', 'true') else ('No', 'Yes')
    right = int(right)
    return f'How many {what} are visible in this picture? Answer with one number.', (str(right), *(str(n) for n in range(10) if n != right))


def main(argv):
    import painter
    if not painter.ready():
        print('judge: the models are not here: python kit.py get painter')
        return 2
    painter.packages()
    jobs = json.load(open(argv[argv.index('--jobs') + 1], encoding='utf-8')) if '--jobs' in argv else None
    if not jobs and len(argv) < 2:
        print(__doc__)
        return 2
    e = Eye()
    if not jobs:
        # One look answers all counting and yes-or-no questions; an answer in words takes half a minute each.
        pictures = [a for a in argv if os.path.isfile(a)]
        asked = [a for a in argv if a not in pictures]
        short = {}
        for q in asked:
            if re.match(r'(is|are|does|do|has|have|can|was|were|did|will)\b', q.strip(), re.I):
                short[q] = q.strip() + ' Answer Yes or No.', ('Yes', 'No')
            elif re.match(r'how many\b', q.strip(), re.I):
                short[q] = q.strip() + ' Answer with one number.', tuple('0123456789')
        for p in pictures:
            print(p, flush=True)
            for (q, (_, answers)), sure in zip(short.items(), e.weigh(p, list(short.values())) if short else []):
                best = max(range(len(answers)), key=sure.__getitem__)
                print(f'  {q} {answers[best]} ({sure[best]:.0%} sure)', flush=True)
            for q in asked:
                if q not in short:
                    print(f'  {q} {e.ask(p, q + " Answer in one short sentence.", 40)}', flush=True)
        return 0
    told = []
    for j in jobs:   # {"image": path, "check": {"oars": 2, "Is somebody standing in the water?": "no"}}
        told.append({what: round(v, 3) for what, v in zip(j['check'], e.facts(j['image'], [question(known(what, j.get('names')), right) for what, right in j['check'].items()]))})
        print('judge:', os.path.basename(j['image']), ', '.join(f'{k} {j["check"][k]}: {v:.0%}' for k, v in told[-1].items()), flush=True)
    json.dump(told, open(argv[argv.index('--out') + 1], 'w', encoding='utf-8'))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
