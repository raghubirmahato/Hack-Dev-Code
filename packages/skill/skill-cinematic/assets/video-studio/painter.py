"""Pictures painted and brought to life by two free models, in as little as 2 GB on the graphics card and 4 GB of memory.

    python kit.py paint "a tea stall at dusk, oil painting" --out tea.png
    python kit.py paint "a real photograph of the same woman, visible pores" --from frames/close-still.png --out real.png
    python kit.py animate real.png "she blinks and turns her head, leaves move" --out real.mp4 [--seconds 2]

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
}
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
        self.card = max(1.9, min(memory or 99.0, card - .3))
        self.ram = ram or max(4.0, free)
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
        net.store = self.stream.Store(self.d + file, self.stay)
        return self.stream.fit(net, net.store, names)

    def sure(self, net, work):
        """Do it; when the card is fuller than it seemed, let go of what stayed for speed and do it again."""
        try:
            return work()
        except self.torch.OutOfMemoryError:
            pass
        self.say('the card is full: going on with less')
        net.store.give_way()
        return work()

    def drop(self):
        self.stream.drop()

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
            net = self.network(lambda: Flux2Transformer2DModel.from_config(Flux2Transformer2DModel.load_config(d + 'flux/transformer')), 'flux/flux-2-klein-4b-Q6_K.gguf', flux)
            inner = net.norm_out.linear

            class Turned(torch.nn.Module):   # The file keeps shift before scale; the network wants scale first.
                def forward(self, x):
                    a, b = inner(x).chunk(2, -1)
                    return torch.cat([b, a], -1)
            net.norm_out.linear = Turned()
            pipe = Flux2KleinPipeline(scheduler=sched, vae=vae, text_encoder=None, tokenizer=tok, transformer=net, is_distilled=True)
            pipe.set_progress_bar_config(disable=True)
            for j, w in zip(jobs, words):
                a = time.time()
                refs = [Image.open(p).convert('RGB') for p in j.get('refs') or []]
                wide, high = (j.get(k) or q for k, q in (('w', 1280), ('h', 720)))
                got = self.sure(net, lambda: pipe(image=refs or None, prompt_embeds=w.to('cuda'), width=wide // 16 * 16, height=high // 16 * 16, num_inference_steps=j.get('steps') or 4,
                           guidance_scale=1.0, generator=torch.Generator('cuda').manual_seed(j.get('seed') or 1)).images[0])
                got = got if got.size == (wide, high) else got.resize((wide, high), Image.LANCZOS)
                got.save(j['out'])
                self.say(f"{j['out']} painted in {time.time() - a:.0f} s")
            del pipe, net, vae
            self.drop()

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
        v.enable_tiling(tile_sample_min_height=192, tile_sample_min_width=192, tile_sample_stride_height=160, tile_sample_stride_width=160)
        return v.eval()

    def animate(self, jobs):
        """jobs: [{'image', 'prompt', 'out', 'seconds', 'w', 'h', 'steps', 'seed'}, ...]; 24 frames a second."""
        torch, d, studio = self.torch, self.d, self
        import numpy as np
        from PIL import Image
        import diffusers.pipelines.wan.pipeline_wan_i2v as plumbing
        from accelerate import init_empty_weights
        from diffusers import AutoencoderKLWan, UniPCMultistepScheduler, WanImageToVideoPipeline, WanTransformer3DModel
        from transformers import AutoConfig, AutoTokenizer, UMT5EncoderModel
        plumbing.ftfy = types.SimpleNamespace(fix_text=lambda s: s)
        tok, sched = AutoTokenizer.from_pretrained(d + 'wan/tokenizer'), UniPCMultistepScheduler.from_pretrained(d + 'wan/scheduler')

        class Visitor(torch.nn.Module):
            device, dtype = torch.device('cuda'), torch.bfloat16

            def __init__(self):
                super().__init__()
                with init_empty_weights(include_buffers=False):
                    self.config = AutoencoderKLWan.from_config(AutoencoderKLWan.load_config(d + 'wan/vae')).config

            def visit(self, what, x, **k):
                if what == 'decode':   # The mover has done its work.
                    net.store.give_way()
                studio.drop()
                v = studio.developer('decoder' if what == 'decode' else 'encoder')
                out = getattr(v, what)(x.to(torch.bfloat16), **k)
                del v
                studio.drop()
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
            net = self.network(lambda: WanTransformer3DModel.from_config(WanTransformer3DModel.load_config(d + 'wan/transformer')), 'wan/Wan2.2-TI2V-5B-Q4_K_M.gguf', wan)
            pipe = WanImageToVideoPipeline(tokenizer=tok, text_encoder=None, vae=Visitor(), scheduler=sched, transformer=net, expand_timesteps=True)
            pipe.set_progress_bar_config(disable=True)
            for j, (yes, no) in zip(jobs, words):
                a, steps = time.time(), j.get('steps') or 20
                wide, high = (j.get(k) or q for k, q in (('w', 832), ('h', 480)))
                w, h = wide // 32 * 32, high // 32 * 32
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
                z = self.sure(net, lambda: pipe(image=first, prompt_embeds=yes.to('cuda'), negative_prompt_embeds=no.to('cuda'), width=w, height=h, num_frames=count, num_inference_steps=steps,
                         guidance_scale=j.get('hold') or 5.0, generator=torch.Generator('cuda').manual_seed(j.get('seed') or 1), output_type='pt', callback_on_step_end=tick).frames[0])
                p = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{w}x{h}', '-r', '24', '-i', '-', '-vf', f'scale={wide}:{high}:flags=lanczos,setsar=1',
                                      '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', j['out']], stdin=subprocess.PIPE)
                for f in z:   # A frame at a time: a whole clip in full precision would double the memory.
                    p.stdin.write((f.float().clamp(0, 1) * 255).round().byte().permute(1, 2, 0).cpu().numpy().astype(np.uint8).tobytes())
                p.stdin.close()
                if p.wait():
                    raise SystemExit('painter: FFmpeg could not write ' + j['out'])
                del z
                self.drop()
                self.say(f"{j['out']} made in {(time.time() - a) / 60:.1f} minutes")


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
    elif what == 'animate' and len(plain) > 1:
        jobs = [dict(image=plain[0], prompt=plain[1], out=given('--out', 'animated.mp4'), w=w, h=h, seconds=float(given('--seconds', 2)), seed=int(given('--seed', 1)), steps=int(given('--steps', 20)), bad=given('--not'))]
    else:
        print(__doc__)
        return 2
    lost = [p for j in jobs for p in [*(j.get('refs') or []), *([j['image']] if 'image' in j else [])] if not os.path.exists(p)]
    if lost:
        print('painter: there is no picture', ', '.join(lost))
        return 2
    d = folder() + 'python'
    sys.path[:0] = [HERE] + ([d] if os.path.isdir(d) else [os.environ['STUDIO_PAINTER_PYTHON']] if os.environ.get('STUDIO_PAINTER_PYTHON') else [])
    import logging
    import warnings
    warnings.filterwarnings('ignore')
    logging.disable(logging.WARNING)
    studio = Studio(*(float(given(f)) if given(f) else None for f in ('--memory', '--ram')))
    (studio.paint if what == 'paint' else studio.animate)(jobs)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
