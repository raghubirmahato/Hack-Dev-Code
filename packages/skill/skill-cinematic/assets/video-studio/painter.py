"""Pictures painted and brought to life by two free models, in as little as 2 GB on the graphics card and 4 GB of memory.

    python kit.py paint "a tea stall at dusk, oil painting" --out tea.png
    python kit.py paint "a real photograph of the same woman, visible pores" --from frames/close-still.png --out real.png
    python kit.py animate real.png "she blinks and turns her head, leaves move" --out real.mp4 [--quick] [--seconds 2] [--size 3840x2160]
    python kit.py enlarge film.mp4 --out film-4k.mp4                     any picture or film, to 3840x2160 or --size

The painter is FLUX.2-klein-4B by Black Forest Labs, the mover Wan2.2-TI2V-5B by Wan-AI, both Apache 2.0; `kit.py get painter` fetches them once.
With --from it keeps camera, pose, people and place of a 3D frame and repaints them: scenes stay under control and faces stay the same.
More memory makes it faster and never changes the picture. --memory 2 limits the card, --ram 4 the computer.
"""
import json
import os
import re
import subprocess
import sys
import time
import types

HERE = os.path.dirname(os.path.abspath(__file__))
REPOS = {
    0: ('QuantStack/Wan2.2-TI2V-5B-GGUF', '57437632ddd08bdcbd1508c866aa22e126ed51d2'),
    1: ('Wan-AI/Wan2.2-TI2V-5B-Diffusers', 'b8fff7315c768468a5333511427288870b2e9635'),
    2: ('black-forest-labs/FLUX.2-klein-4B', 'e7b7dc27f91deacad38e78976d1f2b499d76a294'),
    3: ('city96/umt5-xxl-encoder-gguf', 'b535255bee98c2b0a59ea7c0ae2dcd0c6657b3b7'),
    4: ('unsloth/FLUX.2-klein-4B-GGUF', 'a09d5bb51ac4000ccd9643d10e9db3ed14200508'),
    5: ('unsloth/Qwen3-4B-GGUF', '22c9fc8a8c7700b76a1789366280a6a5a1ad1120'),
    6: ('hum-ma/Wan2.2-TI2V-5B-Turbo-GGUF', '9873ba175b4b204a81f4a43c9644e6c385ee4459'),
    7: ('Comfy-Org/Real-ESRGAN', '5fd49b7b278836f48af63ecd314d0f98ab336105'),
    8: ('YiYiXu/taew2_2-diffusers', '2b4de064728e915926a856b26a668147525d0ffb'),
    9: ('Qwen/Qwen3-VL-4B-Instruct-GGUF', '1cd86afb9a95c410a6038ab3b40d8b578c892266'),
    10: ('Qwen/Qwen3-VL-4B-Instruct', 'ebb281ec70b05090aa6165b016eac8ec08e71b17'),
}
FILES = {   # where it goes: (which repository, bytes, SHA-256)
    'flux/LICENSE.md': (2, 9584, 'ca02bc51900ab07789d1b70283329e7137f5af98f5161c23a1c81fc38a4af1fe'),
    'flux/flux-2-klein-4b-Q6_K.gguf': (4, 3409125952, 'ef08c2867754b9c628d4440871739895a7dc7d57a66d4ed5b708246aca657c7f'),
    'flux/scheduler/scheduler_config.json': (2, 486, '067afb012cef64553a763447d1efd93daeffcc0123ca7e25b09f8de20b90762e'),
    'flux/text_encoder/config.json': (2, 1536, '214b4c29a0d975e9fddf9994a5673f22cb2c4c5750352f9227c2c3251ebeab40'),
    'flux/tokenizer/added_tokens.json': (2, 707, 'c0284b582e14987fbd3d5a2cb2bd139084371ed9acbae488829a1c900833c680'),
    'flux/tokenizer/chat_template.jinja': (2, 4168, 'a55ee1b1660128b7098723e0abcd92caa0788061051c62d51cbe87d9cf1974d8'),
    'flux/tokenizer/merges.txt': (2, 1671853, '8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5'),
    'flux/tokenizer/special_tokens_map.json': (2, 613, '76862e765266b85aa9459767e33cbaf13970f327a0e88d1c65846c2ddd3a1ecd'),
    'flux/tokenizer/tokenizer.json': (2, 11422654, 'aeb13307a71acd8fe81861d94ad54ab689df773318809eed3cbe794b4492dae4'),
    'flux/tokenizer/tokenizer_config.json': (2, 5404, '443bfa629eb16387a12edbf92a76f6a6f10b2af3b53d87ba1550adfcf45f7fa0'),
    'flux/tokenizer/vocab.json': (2, 2776833, 'ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910'),
    'flux/transformer/config.json': (2, 541, '09733c74a3da6d17dd0a0472a091a8950c7c6935889c32c16cc800ede05029de'),
    'flux/vae/config.json': (2, 821, '0d6dfb69ae95a5e2ac9836284bbb63d8b38ce67b25ba2dff380752b2a10ab948'),
    'flux/vae/diffusion_pytorch_model.safetensors': (2, 168120878, 'ca70d2202afe6415bdbcb8793ba8cd99fd159cfe6192381504d6c4d3036e0f04'),
    'reader/Qwen3-4B-Q4_K_M.gguf': (5, 2497281312, 'f6f851777709861056efcdad3af01da38b31223a3ba26e61a4f8bf3a2195813a'),
    'wan/VAE/Wan2.2_VAE.safetensors': (0, 1409400960, 'e40321bd36b9709991dae2530eb4ac303dd168276980d3e9bc4b6e2b75fed156'),
    'wan/Wan2.2-TI2V-5B-Q4_K_M.gguf': (0, 3433116000, '95b19697b7f98e65b0a543640e9ca7b4dfec32e2a6e3731e8e10708be52655e2'),
    'wan/scheduler/scheduler_config.json': (1, 820, '571a3eed68bcd943a61b9fea8efa9e141472216ada59f928c8b5128ce24b32e0'),
    'wan/text_encoder/config.json': (1, 855, 'a2bcb24699f6c009a2427432bdd483ef8b2b42a712abc9503759cdc77d171f07'),
    'wan/tokenizer/special_tokens_map.json': (1, 7079, '456b58fd240a06c743a7c2cf8008bec501240d68ebd1fc4018ea569505fea270'),
    'wan/tokenizer/spiece.model': (1, 4548313, 'e3909a67b780650b35cf529ac782ad2b6b26e6d1f849d3fbb6a872905f452458'),
    'wan/tokenizer/tokenizer.json': (1, 16837459, '20a46ac256746594ed7e1e3ef733b83fbc5a6f0922aa7480eda961743de080ef'),
    'wan/tokenizer/tokenizer_config.json': (1, 61758, '1d8d2a216bf8e70ac15b7ddcea566c4dd0433c024b39a58ca5e4c66bd78defbd'),
    'wan/transformer/config.json': (1, 495, 'dc00d9866e72cf77db6b531aaa33be4dc7148fef9338442bd0ae9181f7075e9b'),
    'wan/umt5-xxl-encoder-Q4_K_M.gguf': (3, 3655145312, '17cf97a5bbbc60a646d6105b832b6f657ce904a8a1ad970e4b59df0c67584a40'),
    'wan/vae/config.json': (1, 1701, 'd996c340fe9a7df5d7371f76a7d8d6956f6c98256080074d8434fa5eeac11360'),
    'fast/Wan22_TI2V_5B_Turbo_lora_rank_64_fp16.safetensors': (6, 332348584, '0ace5244e3d1256f884662c261b017249796cf5b95f05d5ed93cc02a478967b8'),
    'fast/RealESRGAN_x4plus.safetensors': (7, 66857836, '37f9a931c215f040aa6d50f711f2cb115f713c46df1d0d6469a8bd7bfe9a60bb'),
    'fast/taew2_2.safetensors': (8, 45686592, 'a2104c680fc345cf4c7f486144b55e36663d93158654278fc86c318f7e84f356'),
    'fast/taew2_2.json': (8, 409, 'c17540d314555951dcbbcd7f0c14d66e08635b5c77509c7809988e26a3ea3827'),
    'eye/Qwen3VL-4B-Instruct-Q4_K_M.gguf': (9, 2497281664, '66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a'),
    'eye/chat_template.json': (10, 5502, '6f8a6a55027e3da5160105556cda5dd69f6423f1c32645f6730d32de7773d0c4'),
    'eye/config.json': (10, 1505, 'edac7703329133edfc53e46ac0081835144c99d7eebf28b71c732694d435224d'),
    'eye/generation_config.json': (10, 269, '8469742d1fce0de951c8909b26a2c0c0d8490837ce476efb114da9e0cefc4d44'),
    'eye/merges.txt': (10, 1671839, '599bab54075088774b1733fde865d5bd747cbcc7a547c5bc12610e874e26f5e3'),
    'eye/mmproj-Qwen3VL-4B-Instruct-F16.gguf': (9, 836180256, '256f3a43bd4205ffef48d6b92715e1e70b5b0e9aef06522584967513a9985331'),
    'eye/tokenizer.json': (10, 7032403, 'a5d85b6dcc535e6b93115a9ef287e6132fdbf30270da6218194ba742261173c7'),
    'eye/tokenizer_config.json': (10, 10868, 'c2da771801886ad9ae98181793ffd3dfb7f1af30f6f7c6a4e15d7dbba52e2399'),
    'eye/vocab.json': (10, 2776833, 'ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910'),
}
INSIDE = {'fast/taew2_2.safetensors': 'diffusion_pytorch_model.safetensors', 'fast/taew2_2.json': 'config.json'}   # Where a file has another name at its source.
SIZE = sum(v[1] for v in FILES.values())
NEEDS = ('diffusers==0.43.0', 'gguf==0.19.0')
BAD = 'blurry, distorted face, extra fingers, deformed hands, warping, flicker, jitter, text, watermark, low quality, still picture'


def folder():
    """Where the models are."""
    import library
    for d in (os.environ.get('STUDIO_PAINTER'), os.path.join(library.ROOT, 'painter'), os.path.join(os.path.dirname(library.ROOT), 'painter')):
        if d and os.path.isdir(d):
            return d.replace(os.sep, '/') + '/'
    return None


def ready():
    d = folder()
    return bool(d) and all(os.path.exists(d + k) and os.path.getsize(d + k) == v[1] for k, v in FILES.items())


# ---------------------------------------------------------------- names in the files, and in the networks

def qwen(n):
    n = n.replace('model.layers.', 'blk.').replace('model.embed_tokens', 'token_embd').replace('self_attn.q_proj', 'attn_q').replace('self_attn.k_proj', 'attn_k').replace('self_attn.v_proj', 'attn_v').replace('self_attn.o_proj', 'attn_output').replace('self_attn.q_norm', 'attn_q_norm').replace('self_attn.k_norm', 'attn_k_norm')
    n = n.replace('post_attention_layernorm', 'ffn_norm').replace('input_layernorm', 'attn_norm').replace('mlp.gate_proj', 'ffn_gate').replace('mlp.up_proj', 'ffn_up').replace('mlp.down_proj', 'ffn_down').replace('model.norm', 'output_norm')
    return n, 0, 1


def flux(n):
    s = [('x_embedder', 'img_in'), ('context_embedder', 'txt_in'), ('time_guidance_embed.timestep_embedder.linear_1', 'time_in.in_layer'), ('time_guidance_embed.timestep_embedder.linear_2', 'time_in.out_layer'), ('modulation_img.linear', 'modulation_img.lin'), ('modulation_txt.linear', 'modulation_txt.lin'), ('single_stream_modulation.linear', 'single_stream_modulation.lin'), ('proj_out', 'final_layer.linear'), ('norm_out.linear', 'final_layer.adaLN_modulation.1')]
    if n.startswith('single_transformer_blocks'):
        for a, b in (('single_transformer_blocks', 'single_blocks'), ('attn.to_qkv_mlp_proj', 'linear1'), ('attn.to_out', 'linear2'), ('attn.norm_q.weight', 'norm.query_norm.scale'), ('attn.norm_k.weight', 'norm.key_norm.scale')): n = n.replace(a, b)
        return n, 0, 1
    if n.startswith('transformer_blocks'):
        n = n.replace('transformer_blocks', 'double_blocks')
        for i, (a, b) in enumerate((('attn.to_q', 'attn.add_q_proj'), ('attn.to_k', 'attn.add_k_proj'), ('attn.to_v', 'attn.add_v_proj'))):
            if a + '.' in n: return n.replace(a, 'img_attn.qkv'), i, 3
            if b + '.' in n: return n.replace(b, 'txt_attn.qkv'), i, 3
        for a, b in (('attn.norm_added_q.weight', 'txt_attn.norm.query_norm.scale'), ('attn.norm_added_k.weight', 'txt_attn.norm.key_norm.scale'), ('attn.norm_q.weight', 'img_attn.norm.query_norm.scale'), ('attn.norm_k.weight', 'img_attn.norm.key_norm.scale'), ('attn.to_out.0', 'img_attn.proj'), ('attn.to_add_out', 'txt_attn.proj'), ('ff_context.linear_in', 'txt_mlp.0'), ('ff_context.linear_out', 'txt_mlp.2'), ('ff.linear_in', 'img_mlp.0'), ('ff.linear_out', 'img_mlp.2')): n = n.replace(a, b)
        return n, 0, 1
    for a, b in s: n = n.replace(a, b)
    return n, 0, 1


def turn(n, pairs):
    for a, b in pairs: n = n.replace(a, b)
    return n, 0, 1


def umt5(n): return turn(n, [('shared.weight', 'token_embd.weight'), ('encoder.embed_tokens.weight', 'token_embd.weight'), ('encoder.final_layer_norm', 'enc.output_norm'), ('encoder.block.', 'enc.blk.'), ('layer.0.SelfAttention.relative_attention_bias', 'attn_rel_b'), ('layer.0.SelfAttention.', 'attn_'), ('layer.0.layer_norm', 'attn_norm'), ('layer.1.DenseReluDense.wi_0', 'ffn_gate'), ('layer.1.DenseReluDense.wi_1', 'ffn_up'), ('layer.1.DenseReluDense.wo', 'ffn_down'), ('layer.1.layer_norm', 'ffn_norm')])


def wan(n):
    if n == 'scale_shift_table': return 'head.modulation', 0, 1
    return turn(n, [('condition_embedder.time_embedder.linear_1', 'time_embedding.0'), ('condition_embedder.time_embedder.linear_2', 'time_embedding.2'), ('condition_embedder.time_proj', 'time_projection.1'), ('condition_embedder.text_embedder.linear_1', 'text_embedding.0'), ('condition_embedder.text_embedder.linear_2', 'text_embedding.2'), ('proj_out', 'head.head'), ('scale_shift_table', 'modulation'), ('attn1.', 'self_attn.'), ('attn2.', 'cross_attn.'), ('to_out.0', 'o'), ('to_q', 'q'), ('to_k', 'k'), ('to_v', 'v'), ('norm2', 'norm3'), ('ffn.net.0.proj', 'ffn.0'), ('ffn.net.2', 'ffn.2')])


def frame_names(k):
    if k.startswith('conv1.'): return 'quant_' + k.replace('conv1', 'conv')
    if k.startswith('conv2.'): return 'post_quant_' + k.replace('conv2', 'conv')
    for a, b in (('residual.0.', 'norm1.'), ('residual.2.', 'conv1.'), ('residual.3.', 'norm2.'), ('residual.6.', 'conv2.'), ('shortcut.', 'conv_shortcut.')): k = k.replace(a, b)
    k = re.sub(r'^(encoder|decoder)\.conv1\.(weight|bias)$', r'\1.conv_in.\2', k).replace('head.0.', 'norm_out.').replace('head.2.', 'conv_out.')
    k = k.replace('middle.0.', 'mid_block.resnets.0.').replace('middle.1.', 'mid_block.attentions.0.').replace('middle.2.', 'mid_block.resnets.1.')
    for side, block, more in (('downsamples', 'down_blocks', 'downsampler'), ('upsamples', 'up_blocks', 'upsampler')):
        k = re.sub(rf'\.{side}\.(\d)\.{side}\.\d\.(resample|time_conv)\.', rf'.{block}.\1.{more}.\2.', k)
        k = re.sub(rf'\.{side}\.(\d)\.{side}\.(\d)\.', rf'.{block}.\1.resnets.\2.', k)
    return k


# ---------------------------------------------------------------- working

class Studio:
    """The models, each on the card only while it works."""

    def __init__(self, memory=None, ram=None):
        import torch
        import stream
        self.t0, self.torch, self.stream, self.d = time.time(), torch, stream, folder()
        if not torch.cuda.is_available():
            raise SystemExit('painter: this needs an NVIDIA graphics card')
        card, free = stream.room()
        self.card = max(1.9, min(memory or 4.0, card - .3))
        self.ram = ram or min(6.0, max(4.0, free))
        total = torch.cuda.get_device_properties(0).total_memory / 1e9
        torch.cuda.set_per_process_memory_fraction(min(1.0, (self.card - .22) / total))   # The driver itself takes about .2 GB.
        self.stay = max(0.0, self.card - 2.6)
        self.say(f'working in {self.card:.1f} GB on the card')

    def say(self, *a):
        print(f'painter: {time.time() - self.t0:5.0f}s', *a, flush=True)

    def network(self, make, file, names, before=None):
        from accelerate import init_empty_weights
        with init_empty_weights(include_buffers=False):
            net = make().to(self.torch.bfloat16)
        if before:
            before(net)
        net.store = self.stream.Store(self.d + file, self.stay, near=max(0.0, self.ram - 3.2))
        return self.stream.fit(net, net.store, names)

    def sure(self, net, work):
        """Do it; when the card is fuller than it seemed, let go of what stayed for speed and do it again."""
        try:
            return work()
        except RuntimeError as error:   # The driver has its own kind of this error when the whole computer is short of memory.
            if 'out of memory' not in str(error):
                raise
        self.say('the card is full: going on with less')
        net.store.give_way()
        return work()

    def drop(self):
        self.stream.drop()

    def enlarger(self):
        """Four times larger with new fine detail (Real-ESRGAN by Xintao Wang, BSD licence): give frames, get frames of any size."""
        torch, F = self.torch, self.torch.nn.functional
        import numpy as np
        from safetensors.torch import load_file
        w = {k: (v.to('cuda', torch.float16).to(memory_format=torch.channels_last) if v.ndim == 4 else v.to('cuda', torch.float16)) for k, v in load_file(self.d + 'fast/RealESRGAN_x4plus.safetensors').items()}
        soft = lambda x: F.leaky_relu(x, .2)
        layer = lambda n, x: F.conv2d(x, w[n + '.weight'], w[n + '.bias'], padding=1)

        def big(x):
            first = f = layer('conv_first', x)
            for b in range(23):
                start = f
                for r in (1, 2, 3):
                    q = [f]
                    for k in range(1, 5):
                        q.append(soft(layer(f'body.{b}.rdb{r}.conv{k}', torch.cat(q, 1))))
                    f = f + .2 * layer(f'body.{b}.rdb{r}.conv5', torch.cat(q, 1))
                f = start + .2 * f
            f = first + layer('conv_body', f)
            for k in ('conv_up1', 'conv_up2'):
                f = soft(layer(k, F.interpolate(f, scale_factor=2)))
            return layer('conv_last', soft(layer('conv_hr', f)))

        def enlarge(frame, wide, high, new=.8, grain=.006, seed=0):
            """frame: (3, h, w) from 0 to 1, on the card. new: how much of the found detail; the rest keeps the skin from looking carved."""
            h, w_ = frame.shape[1:]
            k = max(wide / w_, high / h)
            x = frame[None].to('cuda', torch.float32)
            small = min(1.0, k / 4)   # What four times enlarging would make too large is made smaller first.
            y = x if small > .98 else F.interpolate(x, scale_factor=small, mode='bicubic', antialias=True, align_corners=False)
            y = y.to(torch.float16).to(memory_format=torch.channels_last)
            H, W, step, rim = *y.shape[2:], 288, 16
            out = torch.empty(1, 3, H * 4, W * 4, dtype=torch.float16, device='cuda')
            for a in range(0, H, step):
                for b in range(0, W, step):
                    a0, b0 = max(0, a - rim), max(0, b - rim)
                    try:
                        part = big(y[:, :, a0:a + step + rim, b0:b + step + rim])
                    except RuntimeError:   # Another program took the room for a moment: tidy up and do this piece again.
                        part = None
                    if part is None:
                        self.drop()
                        time.sleep(2)
                        part = big(y[:, :, a0:a + step + rim, b0:b + step + rim])
                    a1, b1 = min(H, a + step), min(W, b + step)
                    out[:, :, a * 4:a1 * 4, b * 4:b1 * 4] = part[:, :, (a - a0) * 4:(a1 - a0) * 4, (b - b0) * 4:(b1 - b0) * 4]
            size = (round(h * k), round(w_ * k))
            fine = F.interpolate(out.float(), size=size, mode='bicubic', antialias=True, align_corners=False)
            plain = F.interpolate(x, size=size, mode='bicubic', align_corners=False)
            got = fine * new + plain * (1 - new)
            t, l = (size[0] - high) // 2, (size[1] - wide) // 2
            got = got[0, :, t:t + high, l:l + wide]
            g = torch.Generator('cuda').manual_seed(seed)
            got = got + torch.randn(1, *got.shape[1:], device='cuda', generator=g) * grain
            return (got.clamp(0, 1) * 255).round().byte().permute(1, 2, 0).cpu().numpy()
        enlarge.numbers = lambda im: torch.from_numpy(np.array(im.convert('RGB'))).to('cuda').permute(2, 0, 1).float() / 255
        return enlarge

    def crisp(self):
        """The enlarger for films: it sees the whole frame, keeps every line where it is and is many times faster
        (realesr-general-x4v3 by Xintao Wang, BSD 3-Clause licence; its two forms averaged, so that it cleans less)."""
        torch, F = self.torch, self.torch.nn.functional
        import numpy as np
        with np.load(os.path.join(HERE, 'crisp.npz')) as f:
            w = {k: torch.from_numpy(f[k]).to('cuda') for k in f.files}
        w = {k: v.contiguous(memory_format=torch.channels_last) if v.ndim == 4 else v for k, v in w.items()}
        last = max(int(k.split('.')[1]) for k in w)

        def big(x):
            f = x = x.contiguous(memory_format=torch.channels_last)
            for i in range(0, last, 2):
                f = F.prelu(F.conv2d(f, w[f'body.{i}.weight'], w[f'body.{i}.bias'], padding=1), w[f'body.{i + 1}.weight'])
            return F.pixel_shuffle(F.conv2d(f, w[f'body.{last}.weight'], w[f'body.{last}.bias'], padding=1), 4) + F.interpolate(x, scale_factor=4)

        def enlarge(frame, wide, high, new=.8, grain=.006, seed=0):
            """As the other enlarger. In strips: a whole frame four times larger would need a gigabyte."""
            h, w_ = frame.shape[1:]
            k = max(wide / w_, high / h)
            x = frame[None].to('cuda', torch.float32)
            size, rim, step = (round(h * k), round(w_ * k)), 40, max(64, h // 2 + 1)   # 40: as far as it looks around.
            got = F.interpolate(x, size=size, mode='bicubic', align_corners=False) * (1 - new)
            for a in range(0, h, step):
                a0, b0 = max(0, a - rim), min(h, a + step + rim)
                part = big(x[:, :, a0:b0].to(torch.float16))
                # Enlarged with its rim, so that the strips meet without a seam: the place of each new row is worked out in the whole frame.
                t, b = round(a * k), min(size[0], round((a + step) * k))
                y = ((torch.arange(t, b, device='cuda') + .5) / size[0] * h - a0) / (b0 - a0) * 2 - 1
                z = ((torch.arange(size[1], device='cuda') + .5) / size[1]) * 2 - 1
                if k < 4:
                    part = F.avg_pool2d(part, 2) if k <= 2 else part
                grid = torch.stack(torch.meshgrid(y, z, indexing='ij')[::-1], -1)[None]
                got[:, :, t:b] += F.grid_sample(part.float(), grid.float(), mode='bicubic', padding_mode='border', align_corners=False) * new
            t, l = (size[0] - high) // 2, (size[1] - wide) // 2
            got = got[0, :, t:t + high, l:l + wide]
            g = torch.Generator('cuda').manual_seed(seed)
            got = got + torch.randn(1, *got.shape[1:], device='cuda', generator=g) * grain
            return (got.clamp(0, 1) * 255).round().byte().permute(1, 2, 0).cpu().numpy()
        return enlarge

    def film(self, path, wide, high):
        """A film file that takes frames one by one."""
        end = ['-c:v', 'libx264', '-preset', 'medium', '-crf', '14'] if wide * high < 4_000_000 else ['-c:v', 'hevc_nvenc', '-preset', 'p6', '-rc', 'vbr', '-cq', '18', '-b:v', '0', '-tag:v', 'hvc1']
        return subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{wide}x{high}', '-r', '24', '-i', '-', *end, '-pix_fmt', 'yuv420p', path], stdin=subprocess.PIPE)

    def enlarge(self, jobs):
        """jobs: [{'image' (a picture or a film), 'out', 'w', 'h'}, ...]."""
        from PIL import Image
        torch = self.torch
        with torch.no_grad():
            still, moving = None, None
            for j in jobs:
                a, wide, high, n = time.time(), j.get('w') or 3840, j.get('h') or 2160, 1
                if j['image'].lower().endswith(('.png', '.jpg', '.jpeg', '.webp')):
                    still = still or self.enlarger()
                    Image.fromarray(still(still.numbers(Image.open(j['image'])), wide, high)).save(j['out'])
                else:
                    size = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', j['image']], capture_output=True, text=True).stdout.strip().split(',')
                    w, h, n, moving = int(size[0]), int(size[1]), 0, moving or self.crisp()
                    film = self.film(j['out'] + '.part.mp4', wide, high)
                    read = subprocess.Popen(['ffmpeg', '-v', 'error', '-i', j['image'], '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-r', '24', '-'], stdout=subprocess.PIPE)
                    while len(raw := read.stdout.read(w * h * 3)) == w * h * 3:
                        frame = torch.frombuffer(bytearray(raw), dtype=torch.uint8).to('cuda').view(h, w, 3).permute(2, 0, 1).float() / 255
                        film.stdin.write(moving(frame, wide, high, seed=n).tobytes())
                        n += 1
                    film.stdin.close()
                    if film.wait():
                        raise SystemExit('painter: FFmpeg could not write ' + j['out'])
                    os.replace(j['out'] + '.part.mp4', j['out'])
                self.say(f"{j['out']}: {n} at {wide}x{high} in {time.time() - a:.0f} s")
        self.drop()

    def paint(self, jobs):
        """jobs: [{'prompt', 'out', 'refs': [pictures], 'w', 'h', 'seed', 'steps'}, ...]."""
        torch, d = self.torch, self.d
        from PIL import Image
        from diffusers import AutoencoderKLFlux2, FlowMatchEulerDiscreteScheduler, Flux2KleinPipeline, Flux2Transformer2DModel
        from transformers import AutoConfig, AutoTokenizer, Qwen3ForCausalLM
        tok, sched = AutoTokenizer.from_pretrained(d + 'flux/tokenizer'), FlowMatchEulerDiscreteScheduler.from_pretrained(d + 'flux/scheduler')
        c = AutoConfig.from_pretrained(d + 'flux/text_encoder')
        c.num_hidden_layers, c.layer_types = 27, c.layer_types[:27]   # What comes after is not used.

        def short(net):
            net.lm_head = torch.nn.Identity()
        with torch.no_grad():
            reader = self.network(lambda: Qwen3ForCausalLM(c), 'reader/Qwen3-4B-Q4_K_M.gguf', qwen, short)
            reader.model.norm = torch.nn.Identity()
            pipe = Flux2KleinPipeline(scheduler=sched, vae=None, text_encoder=reader, tokenizer=tok, transformer=None, is_distilled=True)
            words = [pipe.encode_prompt(prompt=j['prompt'], device='cuda', num_images_per_prompt=1)[0].cpu() for j in jobs]
            del reader, pipe
            self.drop()
            vae = AutoencoderKLFlux2.from_pretrained(d + 'flux/vae', torch_dtype=torch.bfloat16).to('cuda')
            vae.enable_tiling()
            most = max(min(2.2, (j.get('w') or 1280) * (j.get('h') or 720) / 1e6) + .3 * max(0, len(j.get('refs') or []) - 1) for j in jobs)
            self.stay = min(self.stay, max(0.0, self.card - 2.6 - 1.2 * max(0.0, most - 1)))   # Large pictures need the room themselves.
            net = self.network(lambda: Flux2Transformer2DModel.from_config(Flux2Transformer2DModel.load_config(d + 'flux/transformer')), 'flux/flux-2-klein-4b-Q6_K.gguf', flux)
            inner = net.norm_out.linear

            class Turned(torch.nn.Module):   # The file keeps shift before scale; the network wants scale first.
                def forward(self, x):
                    a, b = inner(x).chunk(2, -1)
                    return torch.cat([b, a], -1)
            net.norm_out.linear = Turned()
            pipe = Flux2KleinPipeline(scheduler=sched, vae=vae, text_encoder=None, tokenizer=tok, transformer=net, is_distilled=True)
            pipe.set_progress_bar_config(disable=True)
            large = []
            for j, w in zip(jobs, words):
                a = time.time()
                refs = [Image.open(p).convert('RGB') for p in j.get('refs') or []]
                wide, high = (j.get(k) or q for k, q in (('w', 1280), ('h', 720)))
                full, less = (wide, high), min(1.0, (2_200_000 / (wide * high)) ** .5)   # Painted as large as the model can, then enlarged.
                wide, high = round(wide * less), round(high * less)
                got = self.sure(net, lambda: pipe(image=refs or None, prompt_embeds=w.to('cuda'), width=wide // 16 * 16, height=high // 16 * 16, num_inference_steps=j.get('steps') or 4,
                           guidance_scale=1.0, generator=torch.Generator('cuda').manual_seed(j.get('seed') or 1)).images[0])
                got = got if got.size == (wide, high) else got.resize((wide, high), Image.LANCZOS)
                got.save(j['out'])
                if j.get('trim'):
                    im = Image.open(j['out'])
                    a_, b_ = ((v - t) // 2 for v, t in zip(im.size, j['trim']))
                    im.crop((a_, b_, a_ + j['trim'][0], b_ + j['trim'][1])).save(j['out'])
                self.say(f"{j['out']} painted in {time.time() - a:.0f} s")
                if less < 1:
                    large.append(dict(image=j['out'], out=j['out'], w=full[0], h=full[1]))
            del pipe, net, vae
            self.drop()
        if large:
            self.enlarge(large)

    def developer(self, part):
        """The network between frames and numbers: only the half that is needed; its larger layers wait outside while memory is short."""
        torch = self.torch
        from accelerate import init_empty_weights
        from diffusers import AutoencoderKLWan
        from safetensors import safe_open
        with init_empty_weights(include_buffers=False):
            v = AutoencoderKLWan.from_config(AutoencoderKLWan.load_config(self.d + 'wan/vae'))
        want, waiting, path = dict(v.named_parameters()), {}, self.d + 'wan/VAE/Wan2.2_VAE.safetensors'
        file = safe_open(path, 'pt')
        for k in file.keys():
            n = frame_names(k)
            shape = want.pop(n).shape
            if n.startswith('encoder' if part == 'decoder' else 'decoder'):
                continue
            up, _, leaf = n.rpartition('.')
            if self.card >= 3.2 or shape.numel() <= 300_000:
                t = file.get_tensor(k).to('cuda', torch.bfloat16)
                assert t.shape == shape, n
            else:
                t = torch.empty(0, dtype=torch.bfloat16, device='cuda')
                waiting.setdefault(up, []).append((leaf, k, file.get_tensor(k) if self.ram >= 6 else None))
            setattr(v.get_submodule(up), leaf, torch.nn.Parameter(t, requires_grad=False))
        assert not want, list(want)[:4]
        setattr(v, 'encoder' if part == 'decoder' else 'decoder', None)
        for up, rows in waiting.items():
            m = v.get_submodule(up)

            def come(m, _, rows=rows):
                for leaf, k, kept in rows:
                    getattr(m, leaf).data = (file.get_tensor(k) if kept is None else kept).to('cuda', torch.bfloat16)

            def go(m, _, out, rows=rows):
                for leaf, _, _ in rows:
                    getattr(m, leaf).data = torch.empty(0, dtype=torch.bfloat16, device='cuda')
            m.register_forward_pre_hook(come)
            m.register_forward_hook(go)
        for m in v.modules():
            if type(m).__name__ == 'WanUpsample':   # Copying pixels needs no full precision.
                m.forward = types.MethodType(torch.nn.Upsample.forward, m)
        side = 256 if self.card >= 3.7 else 192
        v.enable_tiling(tile_sample_min_height=side, tile_sample_min_width=side, tile_sample_stride_height=side - 32, tile_sample_stride_width=side - 32)
        return v.eval()

    def sketcher(self):
        """A tiny network that turns the mover's numbers into frames, many times faster (TAEHV by Ollin Boer Bohan, MIT licence)."""
        torch, F = self.torch, self.torch.nn.functional
        from safetensors.torch import load_file
        w = {k[8:]: v.to('cuda', torch.float16) for k, v in load_file(self.d + 'fast/taew2_2.safetensors').items() if k.startswith('decoder.')}
        conv = lambda n, x: F.conv2d(x, w[n + '.weight'], w.get(n + '.bias'), padding=w[n + '.weight'].shape[-1] // 2)

        def frames(z):
            """z: (48, t, h, w) as the mover leaves them; yields frames (3, 16 h, 16 w) from 0 to 1."""
            past, skip = {}, [3]

            def go(x, b):
                if b == 3:
                    x = F.pixel_shuffle(conv('conv_out', F.relu(x)), 2)[0]
                    if skip[0]:
                        skip[0] -= 1
                    else:
                        yield x.float().clamp(0, 1)
                    return
                for i in range(3):
                    n = f'blocks.{b}.mem_blocks.{i}.conv'
                    old = past.get(n, x * 0)
                    past[n] = x
                    x = F.relu(conv(n + '3', F.relu(conv(n + '2', F.relu(conv(n + '1', torch.cat([x, old], 1)))))) + x)
                x = conv(f'blocks.{b}.time_grow', F.interpolate(x, scale_factor=2))
                for part in x.chunk(x.shape[1] // w[f'blocks.{b}.conv_out.weight'].shape[1], 1):
                    yield from go(conv(f'blocks.{b}.conv_out', part), b + 1)
            for t in range(z.shape[1]):
                yield from go(F.relu(conv('conv_in', torch.tanh(z[None, :, t].to(torch.float16) / 3) * 3)), 0)
        return frames

    def finest(self, frames, side):
        """Where the good developer is needed: the difference to the tiny one follows the fine detail (0.95 of 1 on real clips).
        Returns the corners of the squares to do well, in the mover's numbers (16 pixels each); fog and sky are left out."""
        torch, F = self.torch, self.torch.nn.functional
        n, _, H, W = frames.shape
        most = 0
        for part in torch.arange(0, n, 4).chunk(4):   # What is fine at any time stays in for the whole clip: nothing may change over on screen.
            g = torch.cat([frames[int(i)][None].to('cuda', torch.float32).mean(1, keepdim=True) for i in part])
            edge = (4 * g[:, :, 1:-1, 1:-1] - g[:, :, :-2, 1:-1] - g[:, :, 2:, 1:-1] - g[:, :, 1:-1, :-2] - g[:, :, 1:-1, 2:]).abs() * 255
            most = torch.maximum(F.avg_pool2d(F.pad(edge, (1, 1, 1, 1)), 64, 32).mean(0)[0], torch.as_tensor(most, device='cuda'))
        need = most.cpu()   # One number for every 32 pixels, seen 64 wide.
        rows, cols, s = *need.shape, side // 32 - 1
        value, corners = (need - 5.0).clamp(min=0), []
        total = float(value.sum())
        while total and float(value.sum()) > .15 * total:
            got = F.avg_pool2d(value[None, None], (min(s, rows), min(s, cols)), 1)[0, 0]
            a, b = divmod(int(got.argmax()), got.shape[1])
            corners.append((min(a * 2, H // 16 - side // 16), min(b * 2, W // 16 - side // 16)))
            value[a:a + s, b:b + s] = 0
        return corners

    def develop(self, z):
        """z: (1, 48, t, h, w) as the mover leaves them. Everything by the tiny developer, then every place with fine detail by the good one."""
        torch = self.torch
        z = z.float()
        frames = torch.stack([f.to('cpu', torch.float16) for f in self.sketcher()(z[0])])
        self.drop()
        v = self.developer('decoder')
        side = v.tile_sample_min_height
        v.disable_tiling()
        c = v.config
        z = z * torch.tensor(c.latents_std, device='cuda').view(1, -1, 1, 1, 1) + torch.tensor(c.latents_mean, device='cuda').view(1, -1, 1, 1, 1)
        corners, wide, rim = self.finest(frames, side), side // 16, 24
        up = ((torch.arange(side) + .5) / rim).clamp(max=1)
        for a, b in corners:
            got = v.decode(z[:, :, :, a:a + wide, b:b + wide].to(torch.bfloat16), return_dict=False)[0][0].transpose(0, 1).float() / 2 + .5
            down, over = (torch.minimum(up if at > 0 else torch.ones(side), up.flip(0) if at + wide < end else torch.ones(side)) for at, end in ((a, z.shape[3]), (b, z.shape[4])))
            soft = (down[:, None] * over[None]).to('cuda')
            place = frames[:, :, a * 16:a * 16 + side, b * 16:b * 16 + side]
            for i in range(0, len(got), 16):
                place[i:i + 16] = torch.lerp(place[i:i + 16].to('cuda', torch.float32), got[i:i + 16].clamp(0, 1), soft).to('cpu', torch.float16)
            del got
        self.say(f'{len(corners)} places with fine detail developed')
        del v
        self.drop()
        return frames

    def animate(self, jobs):
        """jobs: [{'image', 'prompt', 'out', 'seconds', 'w', 'h', 'steps', 'seed'}, ...]; 24 frames a second."""
        torch, d, studio = self.torch, self.d, self
        import numpy as np
        from PIL import Image
        import diffusers.pipelines.wan.pipeline_wan_i2v as plumbing
        from accelerate import init_empty_weights
        from diffusers import AutoencoderKLWan, FlowMatchEulerDiscreteScheduler, UniPCMultistepScheduler, WanImageToVideoPipeline, WanTransformer3DModel
        from transformers import AutoConfig, AutoTokenizer, UMT5EncoderModel
        plumbing.ftfy = types.SimpleNamespace(fix_text=lambda s: s)
        tok = AutoTokenizer.from_pretrained(d + 'wan/tokenizer')
        quick = not any(j.get('steps') and j['steps'] > 8 for j in jobs)   # Trained to need four steps and no second look.

        class Quick(FlowMatchEulerDiscreteScheduler):   # The steps it was trained with, and fresh noise after each: other steps leave marks on skin.
            def set_timesteps(self, n=None, device=None, **k):
                t = torch.linspace(1, 0, n + 1)
                self.sigmas = (5 * t / (1 + 4 * t)).to(device)
                self.timesteps, self.num_inference_steps, self._step_index, self._begin_index = self.sigmas[:-1] * 1000, n, None, None
        sched = Quick(shift=5.0, stochastic_sampling=True) if quick else UniPCMultistepScheduler.from_pretrained(d + 'wan/scheduler')

        class Visitor(torch.nn.Module):
            device, dtype = torch.device('cuda'), torch.bfloat16

            def __init__(self):
                super().__init__()
                with init_empty_weights(include_buffers=False):
                    self.config = AutoencoderKLWan.from_config(AutoencoderKLWan.load_config(d + 'wan/vae')).config

            def visit(self, what, x, **k):
                studio.stream.aside(net, 'cpu')   # Room for the frames; the mover's own layers wait outside anyway.
                studio.drop()
                v = studio.developer('decoder' if what == 'decode' else 'encoder')
                try:
                    out = getattr(v, what)(x.to(torch.bfloat16), **k)
                except torch.OutOfMemoryError:
                    out = None
                if out is None:   # Only this step again, not the movement.
                    studio.say('the card is full: going on with smaller pieces')
                    net.store.give_way()
                    v.enable_tiling(tile_sample_min_height=192, tile_sample_min_width=192, tile_sample_stride_height=160, tile_sample_stride_width=160)
                    out = getattr(v, what)(x.to(torch.bfloat16), **k)
                del v
                studio.drop()
                studio.stream.aside(net, 'cuda')
                return out

            def encode(self, x, **k):
                return self.visit('encode', x, **k)

            def decode(self, z, **k):
                return self.visit('decode', z, **k)
        with torch.no_grad():
            reader = self.network(lambda: UMT5EncoderModel(AutoConfig.from_pretrained(d + 'wan/text_encoder')), 'wan/umt5-xxl-encoder-Q4_K_M.gguf', umt5)
            pipe = WanImageToVideoPipeline(tokenizer=tok, text_encoder=reader, vae=None, scheduler=sched, transformer=None, expand_timesteps=True)
            words = [[x.cpu() for x in pipe.encode_prompt(j['prompt'], j.get('bad') or BAD, True, max_sequence_length=256, device='cuda', dtype=torch.bfloat16)] for j in jobs]
            del reader, pipe
            self.drop()
            longest = max(min(5.0, j.get('seconds') or 2) for j in jobs)
            self.stay = min(self.stay, max(0.0, self.card - 2.1 - 9e-5 * 880 * (6 * longest + 1)))   # A long clip needs the room itself; finding out by failing costs half a minute.
            net = self.network(lambda: WanTransformer3DModel.from_config(WanTransformer3DModel.load_config(d + 'wan/transformer')), 'wan/Wan2.2-TI2V-5B-Q4_K_M.gguf', wan)
            self.stream.thrift(net)
            if quick:
                self.stream.learn(net, d + 'fast/Wan22_TI2V_5B_Turbo_lora_rank_64_fp16.safetensors')
            pipe = WanImageToVideoPipeline(tokenizer=tok, text_encoder=None, vae=Visitor(), scheduler=sched, transformer=net, expand_timesteps=True)
            pipe.set_progress_bar_config(disable=True)
            for j, (yes, no) in zip(jobs, words):
                a, steps = time.time(), j.get('steps') or (4 if quick else 20)
                wide, high = (j.get(k) or q for k, q in (('w', 1280), ('h', 704)))
                w, h = wide // 32 * 32, high // 32 * 32
                if not .9 < w * h / (1280 * 704) < 1.05:   # The size it was made for; smaller leaves marks, and more comes from the enlarger.
                    k = (1280 * 720 / (wide * high)) ** .5
                    w, h = round(wide * k / 32) * 32, int(high * k // 32) * 32
                count = int(min(5.0, max(.5, j.get('seconds') or 2)) * 24) // 4 * 4 + 1
                first = Image.open(j['image']).convert('RGB')
                k = max(w / first.width, h / first.height)
                first = first.resize((round(first.width * k), round(first.height * k)), Image.LANCZOS)
                x, y = (first.width - w) // 2, (first.height - h) // 2
                first = first.crop((x, y, x + w, y + h))

                def tick(_, i, t, more, a=a, steps=steps):
                    if i == 1:
                        self.say(f'about {(time.time() - a) / 2 * steps / 60:.1f} minutes for {count} frames of {w}x{h}, and one more to develop them')
                    return more
                z = self.sure(net, lambda: torch.manual_seed(j.get('seed') or 1) and pipe(image=first, prompt_embeds=yes.to('cuda'), negative_prompt_embeds=no.to('cuda'), width=w, height=h, num_frames=count, num_inference_steps=steps,
                         guidance_scale=j.get('hold') or (1.0 if quick else 5.0), generator=torch.Generator('cuda').manual_seed(j.get('seed') or 1), output_type='latent', callback_on_step_end=tick).frames)
                net.store.give_way()
                if j.get('quick'):
                    z = self.sketcher()(z[0].float())
                else:
                    self.stream.aside(net, 'cpu')
                    self.drop()
                    z = self.develop(z)
                if wide * high > w * h * 1.3:
                    self.stream.aside(net, 'cpu')   # Room for the enlarger.
                    self.drop()
                more = self.crisp() if wide * high > w * h * 1.3 else None
                p = self.film(j['out'] + '.part.mp4', wide, high) if more or wide * high < w * h * .8 else self.film(j['out'] + '.part.mp4', w, h)
                if wide * high < w * h * .8:
                    z = (torch.nn.functional.interpolate(f[None].float(), size=(high, wide), mode='bicubic', antialias=True)[0] for f in z)
                for i, f in enumerate(z):   # A frame at a time: a whole clip in full precision would double the memory.
                    p.stdin.write(more(f.float().clamp(0, 1), wide, high, seed=i).tobytes() if more else (f.float().clamp(0, 1) * 255).round().byte().permute(1, 2, 0).cpu().numpy().astype(np.uint8).tobytes())
                p.stdin.close()
                if more:
                    more = None
                if p.wait():
                    raise SystemExit('painter: FFmpeg could not write ' + j['out'])
                os.replace(j['out'] + '.part.mp4', j['out'])   # Whoever finds the name finds a whole film.
                self.stream.aside(net, 'cuda')
                del z
                self.drop()
                self.say(f"{j['out']} made in {(time.time() - a) / 60:.1f} minutes")


def packages():
    """Make the small packages that came with the models importable, and the libraries quiet."""
    d = folder() + 'python'
    sys.path[:0] = [HERE] + ([d] if os.path.isdir(d) else [os.environ['STUDIO_PAINTER_PYTHON']] if os.environ.get('STUDIO_PAINTER_PYTHON') else [])
    import logging
    import warnings
    warnings.filterwarnings('ignore')
    logging.disable(logging.WARNING)


def main(args):
    what, args = args[0], args[1:]
    flags = ('--out', '--from', '--size', '--seed', '--steps', '--seconds', '--memory', '--ram', '--jobs', '--not')
    given = lambda f, other=None: args[args.index(f) + 1] if f in args and args.index(f) + 1 < len(args) else other
    plain = [a for i, a in enumerate(args) if not a.startswith('--') and (i == 0 or args[i - 1] not in flags)]
    refs = [args[i + 1] for i, a in enumerate(args[:-1]) if a == '--from']
    if not ready():
        print(f'painter: the models are not here. python kit.py get painter says what they are ({SIZE / 1e9:.1f} GB)')
        return 2
    w, h = map(int, given('--size', 'x').lower().split('x')) if given('--size') else (None, None)
    if given('--jobs'):
        jobs = json.load(open(given('--jobs'), encoding='utf8'))
    elif what == 'paint' and plain:
        jobs = [dict(prompt=plain[0], out=given('--out', 'painted.png'), refs=refs, w=w, h=h, seed=int(given('--seed', 1)), steps=int(given('--steps', 4)))]
    elif what == 'enlarge' and plain:
        jobs = [dict(image=plain[0], out=given('--out', '4k-' + os.path.basename(plain[0])), w=w, h=h)]
    elif what == 'animate' and len(plain) > 1:
        jobs = [dict(image=plain[0], prompt=plain[1], out=given('--out', 'animated.mp4'), w=w, h=h, seconds=float(given('--seconds', 2)), seed=int(given('--seed', 1)), steps=int(given('--steps', 0)), quick='--quick' in args, bad=given('--not'))]
    else:
        print(__doc__)
        return 2
    coming = {j.get('out') for j in jobs}   # A picture may follow one that is painted just before it.
    lost = [p for j in jobs for p in [*(j.get('refs') or []), *([j['image']] if 'image' in j else [])] if p not in coming and not os.path.exists(p)]
    if lost:
        print('painter: there is no picture', ', '.join(lost))
        return 2
    packages()
    studio = Studio(*(float(given(f)) if given(f) else None for f in ('--memory', '--ram')))
    getattr(studio, what)(jobs)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
