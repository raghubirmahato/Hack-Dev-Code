"""Sound that was never recorded, yet sounds like it was: effects, places and music from a sentence, at 48 kHz.

    python kit.py hear "leather boots walk slowly on wet stone, close" --out steps.wav --seconds 6
    python kit.py hear "heavy rain on leaves, distant thunder" --wide --out rain.wav --seconds 20
    python kit.py score "tender hindi film ballad, solo bansuri flute, warm strings, slow" --out music.wav --seconds 40 [--words song.txt] [--language hi] [--bpm 72]
    python kit.py hear --jobs sounds.json                                    many at once load the model once: [{"prompt", "out", "seconds", "wide"}, ...]

Effects: MOSS-SoundEffect v2.0 by OpenMOSS (Apache 2.0). Music: ACE-Step 1.5 XL turbo by ACE Studio (MIT). `kit.py get sounds` fetches them once.
Both run in pieces like the painter, in 2 to 4 GB on the graphics card.
"""
import json
import math
import os
import sys
import time

import numpy as np

RATE = 48000
REPOS = {
    0: ('ilintar/moss-soundeffect-gguf', 'b5556f201d6287d8cf1a18452d24f285903b82b8'),
    1: ('empyrealworks/ACE-Step-1.5-XL-GGUF', 'a4a7258bc500d31b7c68805ccff7ea271938bcbd'),
    2: ('ACE-Music/acestep-v15-xl-turbo-diffusers', '200ba991ae448051e14b0183157e35c2d27c9fb0'),
    3: ('OpenMOSS-Team/MOSS-SoundEffect-v2.0', '517659da401f2702565ddafda9379efc7ccfc6ab'),
}
FILES = {   # where it goes: (which repository, its name there, bytes, SHA-256)
    'effects/moss-soundeffect-2.0.extras.gguf': (0, 'moss-soundeffect-2.0.extras.gguf', 2985201184, 'f905b2bb3be6e21908778e3d8ef8b0d06dc419cab1d3bb7613a29dc21d924b64'),
    'effects/moss-soundeffect-2.0.gguf': (0, 'moss-soundeffect-2.0.gguf', 4069678880, '676d3ead6b12e99ecff0a3c29172f0f3571b17834724b19559c4f8572135a8de'),
    'music/Qwen3-Embedding-0.6B-Q6_K.gguf': (1, 'Qwen3-Embedding-0.6B-Q6_K.gguf', 677485120, 'a1170cb040b4c2f6c591c1611fc13714c5561a52b5c686133727269b2457cf12'),
    'music/acestep-v15-xl-turbo-Q6_K.gguf': (1, 'acestep-v15-xl-turbo-Q6_K.gguf', 4098967616, 'ee71205158217ad33167d4b2c9d426876507be663ac4d23f9626d14abd795007'),
    'music/config/condition_encoder/config.json': (2, 'condition_encoder/config.json', 502, '76e9eeba7b3248500cd0f5fb7ecd66129af0c9ea98ffb762bd8879753595233b'),
    'music/config/scheduler/scheduler_config.json': (2, 'scheduler/scheduler_config.json', 484, '173036e3885cdd41b7af2d2918d4bfb316d789b2ebc17f4534b2d3d2aa824fa2'),
    'music/config/text_encoder/config.json': (2, 'text_encoder/config.json', 1354, 'c55e1b1f5e665d7c65661a6c278cbdd31c48a31565fa4218c06cd56078224ddc'),
    'music/config/tokenizer/added_tokens.json': (2, 'tokenizer/added_tokens.json', 707, 'c0284b582e14987fbd3d5a2cb2bd139084371ed9acbae488829a1c900833c680'),
    'music/config/tokenizer/chat_template.jinja': (2, 'tokenizer/chat_template.jinja', 4116, '87a2728cb8dc9fe424d624542f6060ec05a1d285ebbec578bb078900e33396b5'),
    'music/config/tokenizer/merges.txt': (2, 'tokenizer/merges.txt', 1671853, '8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5'),
    'music/config/tokenizer/special_tokens_map.json': (2, 'tokenizer/special_tokens_map.json', 613, '76862e765266b85aa9459767e33cbaf13970f327a0e88d1c65846c2ddd3a1ecd'),
    'music/config/tokenizer/tokenizer.json': (2, 'tokenizer/tokenizer.json', 11423705, 'def76fb086971c7867b829c23a26261e38d9d74e02139253b38aeb9df8b4b50a'),
    'music/config/tokenizer/tokenizer_config.json': (2, 'tokenizer/tokenizer_config.json', 5404, '443bfa629eb16387a12edbf92a76f6a6f10b2af3b53d87ba1550adfcf45f7fa0'),
    'music/config/tokenizer/vocab.json': (2, 'tokenizer/vocab.json', 2776833, 'ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910'),
    'music/config/transformer/config.json': (2, 'transformer/config.json', 1303, '6b6753b2833681bb0ad3363be71cafaa2b0a751146bbeb4e8ae485a407fa5775'),
    'music/config/vae/config.json': (2, 'vae/config.json', 438, '164a21874900efa4813175f812a7816408551b8c5ac38f2deb65347acb2fc3eb'),
    'music/vae-BF16.gguf': (1, 'vae-BF16.gguf', 337420928, '0599862ac5d15cd308e1d2e368373aea6c02e25ebd1737ad4a4562a0901b0ef8'),
    'effects/config/text_encoder/config.json': (3, 'text_encoder/config.json', 726, '1ddb5b89ebc90dcb417a45c213d818577e65976454d29385c8f6140771d95197'),
    'effects/config/tokenizer/merges.txt': (3, 'tokenizer/merges.txt', 1671853, '8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5'),
    'effects/config/tokenizer/tokenizer.json': (3, 'tokenizer/tokenizer.json', 11422654, 'aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4'),
    'effects/config/tokenizer/tokenizer_config.json': (3, 'tokenizer/tokenizer_config.json', 9732, 'd5d09f07b48c3086c508b30d1c9114bd1189145b74e982a265350c923acd8101'),
    'effects/config/tokenizer/vocab.json': (3, 'tokenizer/vocab.json', 2776833, 'ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910'),
}
SIZE = sum(v[2] for v in FILES.values())


def ready():
    import painter
    d = painter.folder()
    return bool(d) and all(os.path.exists(d + 'sound/' + k) and os.path.getsize(d + 'sound/' + k) == v[2] for k, v in FILES.items())


def write(path, x):
    """x: (samples, 2) from -1 to 1; 24 bit."""
    import wave
    x = (np.clip(x, -1, 1) * 8388607).astype('<i4')
    with wave.open(path, 'wb') as f:
        f.setnchannels(x.shape[1])
        f.setsampwidth(3)
        f.setframerate(RATE)
        f.writeframes(x.reshape(-1).view(np.uint8).reshape(-1, 4)[:, :3].tobytes())


def around(x, seed=0, long=.03, amount=.5):
    """What reaches the ears from the sides: the sound itself through thirty milliseconds of fading noise. Added on the left and taken away
    on the right it makes a place wide, disappears on one loudspeaker, and costs nothing; to imagine a second side took as long as the first."""
    n = int(RATE * long)
    f = np.random.default_rng(seed).normal(size=n) * np.exp(-np.arange(n) / (n / 5))
    size = len(x) + n
    F = np.fft.rfft(f, size)
    F /= np.maximum(np.abs(F), 1e-9)   # Every pitch as loud as before, only at another moment.
    F[np.fft.rfftfreq(size, 1 / RATE) < 150] = 0   # Low sound has no side.
    return np.fft.irfft(np.fft.rfft(x, size) * F, size)[:len(x)] * amount


class Recordist:
    def __init__(self, memory=None, ram=None):
        import painter
        self.painter = painter
        self.s = painter.Studio(memory, ram)
        self.torch, self.d = self.s.torch, self.s.d + 'sound/'
        self.say, self.stream = self.s.say, self.s.stream

    def store(self, file, stay):
        return self.stream.Store(self.d + file, max(0.0, stay), near=max(0.0, self.s.ram - 3.2))

    # ------------------------------------------------------------ effects

    def meaning(self, texts):
        """What the words mean to the effects model: (n, 512, 2048)."""
        from accelerate import init_empty_weights
        from transformers import AutoConfig, AutoTokenizer, Qwen3Model
        torch, c = self.torch, self.d + 'effects/config/'
        tok = AutoTokenizer.from_pretrained(c + 'tokenizer')
        with init_empty_weights(include_buffers=False):
            net = Qwen3Model(AutoConfig.from_pretrained(c + 'text_encoder')).to(torch.bfloat16)
        net.store = self.store('effects/moss-soundeffect-2.0.gguf', self.s.card - 1.6)
        self.stream.fit(net, net.store, lambda n: self.painter.qwen('model.' + n))
        out = []
        for t in texts:
            q = tok([t], return_tensors='pt', padding='max_length', truncation=True, max_length=512, padding_side='right')
            n = max(1, int(q.attention_mask.sum()))
            y = net(input_ids=q.input_ids[:, :n].to('cuda')).last_hidden_state   # What follows the words is empty.
            out.append(torch.nn.functional.pad(y * (1.0 if int(q.attention_mask.sum()) else 0.0), (0, 0, 0, 512 - n)))
        net.store.give_way()
        return torch.cat(out).to(torch.bfloat16)

    def effects(self, jobs):
        """jobs: [{'prompt', 'out', 'seconds' (up to 30), 'wide', 'seed', 'steps'}, ...]. Without 'out' the sound is returned."""
        torch, F = self.torch, self.torch.nn.functional
        done = []
        with torch.no_grad():
            say = lambda j: f"{' '.join(j['prompt'].split())} duration: {round(float(j.get('seconds') or 10), 1):.1f}s"
            words = self.meaning([say(j) for j in jobs] + [''])
            self.s.drop()
            st = self.store('effects/moss-soundeffect-2.0.extras.gguf', self.s.card - 1.0)
            keep = {}

            def get(n):
                if n not in keep:
                    keep[n] = st.whole(n)
                return keep[n]
            big = {}

            def lin(n, x):
                if n not in big:
                    big[n] = self.stream.Wide(st, 'moss.dit.' + n + '.weight', 'moss.dit.' + n + '.bias')
                return big[n](x)
            norm = lambda x: F.layer_norm(x.float(), (1536,), eps=1e-6)

            def rms(n, x):
                y = x.float()
                return (y * torch.rsqrt(y.pow(2).mean(-1, keepdim=True) + 1e-6)).to(x) * get('moss.dit.' + n + '.weight')
            turns = torch.outer(torch.arange(1500, device='cuda', dtype=torch.float64), 1 / 10000 ** (torch.arange(0, 128, 2, device='cuda', dtype=torch.float64) / 128))
            cos, sin = turns.cos().float(), turns.sin().float()

            def turn(x):
                a, b = x.float().unflatten(-1, (-1, 2)).unbind(-1)
                c, s = cos[:x.shape[2]], sin[:x.shape[2]]
                return torch.stack((a * c - b * s, a * s + b * c), -1).flatten(-2).to(x)
            heads = lambda x: x.unflatten(2, (12, 128)).transpose(1, 2)

            def look(n, x, y, where=False):
                q, k, v = heads(rms(n + '.norm_q', lin(n + '.q', x))), heads(rms(n + '.norm_k', lin(n + '.k', y))), heads(lin(n + '.v', y))
                if where:
                    q, k = turn(q), turn(k)
                return lin(n + '.o', F.scaled_dot_product_attention(q, k, v).transpose(1, 2).flatten(2))

            def net(z, t, ctx):
                x = F.conv1d(z.to(torch.bfloat16), get('moss.dit.patch.weight'), get('moss.dit.patch.bias')).transpose(1, 2)
                p = t.double() * 10000 ** (-torch.arange(128, device='cuda', dtype=torch.float64) / 128)
                e = lin('t_emb.2', F.silu(lin('t_emb.1', torch.cat([p.cos(), p.sin()])[None].to(torch.bfloat16))))
                m = lin('t_proj', F.silu(e)).unflatten(1, (6, 1536))
                for i in range(30):
                    b = f'blk.{i}.'
                    s1, k1, g1, s2, k2, g2 = (get('moss.dit.' + b + 'mod') + m).chunk(6, 1)
                    y = (norm(x) * (1 + k1) + s1).to(x)
                    x = x + g1 * look(b + 'sa', y, y, True)
                    y = F.layer_norm(x.float(), (1536,), get('moss.dit.' + b + 'norm3.weight').float(), get('moss.dit.' + b + 'norm3.bias').float(), 1e-6).to(x)
                    x = x + look(b + 'ca', y, ctx)
                    y = (norm(x) * (1 + k2) + s2).to(x)
                    x = x + g2 * lin(b + 'ffn.2', F.gelu(lin(b + 'ffn.1', y), approximate='tanh'))
                s, k = (get('moss.dit.mod') + e[:, None]).chunk(2, 1)
                return lin('head', (norm(x) * (1 + k) + s).to(x)).transpose(1, 2)

            def develop(z):
                g = lambda n: st.whole('moss.vae.' + n).float()
                snake = lambda n, x: x + torch.sin(g(n + '.alpha')[:, None] * x).pow(2) / (g(n + '.alpha')[:, None] + 1e-9)
                conv = lambda n, x, **k: F.conv1d(x, g(n + '.weight'), g(n + '.bias'), **k)
                x = conv('dec.in', conv('post_quant', z.float()), padding=3)
                for i, r in enumerate((8, 5, 4, 3, 2), 1):
                    x = F.conv_transpose1d(snake(f'dec.{i}.snake', x), g(f'dec.{i}.up.weight'), g(f'dec.{i}.up.bias'), stride=r, padding=math.ceil(r / 2), output_padding=r % 2)
                    for j, d in enumerate((1, 3, 9)):
                        n = f'dec.{i}.res.{j}.'
                        x = x + conv(n + 'conv2', snake(n + 'snake2', conv(n + 'conv1', snake(n + 'snake1', x), padding=3 * d, dilation=d)))
                return torch.tanh(conv('dec.out', snake('dec.out.snake', x), padding=3))

            def listen(z, step=150, rim=16):
                out = []
                for a in range(0, z.shape[2], step):
                    b = max(0, a - rim)
                    out.append(develop(z[:, :, b:a + step + rim])[0, 0, (a - b) * 960:(a - b + min(step, z.shape[2] - a)) * 960].cpu())
                return torch.cat(out).numpy()
            raw = []
            for i, j in enumerate(jobs):
                a, steps = time.time(), j.get('steps') or 25   # A judge that listens (CLAP) scored 25 like 100.
                sigma = torch.linspace(1, 0, steps + 1)[:-1]
                sigma = 5 * sigma / (1 + 4 * sigma)
                # Always 30 seconds, as it was trained: shorter ones scored 44 instead of 100 percent.
                z = torch.randn(1, 128, 1500, generator=torch.Generator('cpu').manual_seed(j.get('seed') or 0), dtype=torch.float32).to('cuda')
                ctx = lin('txt_emb.2', F.gelu(lin('txt_emb.1', torch.stack([words[i], words[-1]])), approximate='tanh'))
                for q in range(steps):
                    yes, no = net(z.expand(2, -1, -1), sigma[q].to('cuda') * 1000, ctx).float()
                    z = z + (no + 4.0 * (yes - no))[None] * float((sigma[q + 1] if q + 1 < steps else 0) - sigma[q])
                raw.append(z.cpu())
                self.say(f"imagined in {time.time() - a:.0f} s: {j['prompt'][:60]}")
            keep.clear(); big.clear(); st.give_way()   # The network has done its work.
            for j, z in zip(jobs, raw):
                n = int(RATE * min(30.0, float(j.get('seconds') or 10)))
                x = listen(z[:, :, :min(z.shape[2], math.ceil(n / 960) + 40)].to('cuda'))[:n]
                side = around(x, j.get('seed') or 0) if j.get('wide') else x * 0
                x = np.stack([x * .85 + side, x * .85 - side], 1) if j.get('wide') else np.stack([x] * 2, 1)
                self.say(f"{j.get('out') or 'sound'}: {n / RATE:.1f} s")
                if j.get('out'):
                    write(j['out'], x * min(1.0, .95 / max(1e-6, np.abs(x).max())))
                done.append(x)
            st.give_way()
        return done

    # ------------------------------------------------------------ music

    def music(self, jobs):
        """jobs: [{'prompt', 'out', 'seconds' (10 to 240), 'words', 'language', 'bpm', 'key', 'seed'}, ...]. Without words it stays instrumental."""
        from accelerate import init_empty_weights
        from diffusers import AceStepPipeline, AceStepTransformer1DModel, AutoencoderOobleck, FlowMatchEulerDiscreteScheduler
        from diffusers.pipelines.ace_step.modeling_ace_step import AceStepConditionEncoder
        from transformers import AutoConfig, AutoTokenizer, Qwen3Model
        torch, c = self.torch, self.d + 'music/config/'
        load = lambda p: {k: v for k, v in json.load(open(c + p + '/config.json')).items() if not k.startswith('_')}

        def named(before):
            def where(n):
                for a, b in (('proj_in_conv.', 'proj_in.1.'), ('proj_out_conv.', 'proj_out.1.'), ('.to_q.', '.q_proj.'), ('.to_k.', '.k_proj.'), ('.to_v.', '.v_proj.'), ('.to_out.0.', '.o_proj.'), ('.norm_q.', '.q_norm.'), ('.norm_k.', '.k_norm.')):
                    n = n.replace(a, b)
                return (n if n in ('null_condition_emb', 'silence_latent') else before + n), 0, 1
            return where
        done = []
        with torch.no_grad():
            big = self.store('music/acestep-v15-xl-turbo-Q6_K.gguf', self.s.card - 2.2)
            with init_empty_weights(include_buffers=False):
                net = AceStepTransformer1DModel(**load('transformer')).to(torch.bfloat16)
                cond = AceStepConditionEncoder(**load('condition_encoder')).to(torch.bfloat16)
                text = Qwen3Model(AutoConfig.from_pretrained(c + 'text_encoder')).to(torch.bfloat16)
                vae = AutoencoderOobleck(**load('vae'))
            self.stream.fit(net, big, named('decoder.'))
            self.stream.fit(cond, big, named('encoder.'))
            cond.silence_latent = big.whole('silence_latent')[None]
            small = self.store('music/Qwen3-Embedding-0.6B-Q6_K.gguf', 0)
            self.stream.fit(text, small, lambda n: (n if n in small.t else 'model.' + n, 0, 1) if n in small.t or 'model.' + n in small.t else self.painter.qwen('model.' + n))
            frames = self.store('music/vae-BF16.gguf', 0)
            vae.load_state_dict({k: frames.whole(k).float() for k in vae.state_dict() if k in frames.t}, strict=False, assign=True)
            vae.encoder = None
            vae.use_tiling, vae.tile_latent_min_length, vae.tile_latent_overlap = True, 256, 32
            pipe = AceStepPipeline(vae=vae, text_encoder=text, tokenizer=AutoTokenizer.from_pretrained(c + 'tokenizer'), transformer=net, condition_encoder=cond, scheduler=FlowMatchEulerDiscreteScheduler.from_pretrained(c + 'scheduler'))
            pipe.set_progress_bar_config(disable=True)
            raw = []
            for j in jobs:
                a, sec = time.time(), min(240.0, max(10.0, float(j.get('seconds') or 30)))
                x = pipe(prompt=j['prompt'], lyrics=j.get('words') or '[Instrumental]', audio_duration=sec, vocal_language=j.get('language') or ('en' if j.get('words') else 'unknown'), num_inference_steps=j.get('steps') or 8,
                         bpm=j.get('bpm'), keyscale=j.get('key'), generator=torch.Generator('cuda').manual_seed(j.get('seed') or 1), output_type='latent').audios
                x = x if x.shape[1] == 64 else x.transpose(1, 2)
                raw.append(x.float().cpu())
                self.say(f"composed in {time.time() - a:.0f} s: {j['prompt'][:60]}")
            big.give_way()
            for j, x in zip(jobs, raw):
                x = vae.decode(x.to('cuda')).sample[0].cpu().numpy().T   # In full precision: rounding is heard as hiss.
                x = x * .89 / max(1e-6, np.abs(x).max())
                self.say(f"{j.get('out') or j['prompt'][:40]}: {len(x) / RATE:.0f} s of music")
                if j.get('out'):
                    write(j['out'], x)
                done.append(x)
        return done


def main(argv):
    what, plain, opt, i = argv[0], [], {}, 1
    while i < len(argv):
        if argv[i] == '--wide':
            opt['wide'] = True
        elif argv[i].startswith('--') and i + 1 < len(argv):
            opt[argv[i][2:]] = argv[i + 1]
            i += 1
        else:
            plain.append(argv[i])
        i += 1
    jobs = json.load(open(opt['jobs'], encoding='utf-8')) if 'jobs' in opt else [dict(prompt=' '.join(plain), out=opt.get('out', 'sound.wav' if what == 'hear' else 'music.wav'), seconds=float(opt.get('seconds', 10 if what == 'hear' else 30)), wide=opt.get('wide'),
            seed=int(opt.get('seed', 0)), steps=int(opt.get('steps', 0)), bpm=int(opt['bpm']) if 'bpm' in opt else None, key=opt.get('key'), language=opt.get('language'), words=open(opt['words'], encoding='utf-8').read() if 'words' in opt else None)]
    if not all(j.get('prompt') for j in jobs):
        raise SystemExit(__doc__)
    if not ready():
        print(f'recordist: the sound models are not here. python kit.py get sounds says what they are ({SIZE / 1e9:.1f} GB)')
        return 2
    import painter
    painter.packages()
    r = Recordist(float(opt.get('memory', 0)) or None, float(opt.get('ram', 0)) or None)
    (r.effects if what == 'hear' else r.music)(jobs)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
