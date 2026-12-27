---
description: "Local offline Kokoro-82M (Apache-2.0) text-to-speech provider through sherpa-onnx-node."
kind: "package-reference"
---

# @hackdevcode/dsh-text-to-speech-kokoro

## Summary

`@hackdevcode/dsh-text-to-speech-kokoro` registers a local offline `kokoro-local` provider on `ctx.textToSpeech` using Kokoro-82M v0.19 ONNX through `sherpa-onnx-node`. It works without any DeepSeek account or cloud API key and streams 24 kHz mono signed 16-bit PCM (`pcm-s16le`) audio for Read Aloud.

## Configuration

| Key | Type | Default | Description |
|---|---|---|---|
| `providerId` | `string` | `'kokoro-local'` | Provider id registered on `ctx.textToSpeech`. |
| `dataRoot` | `string` | `<home>/text-to-speech/kokoro` | Directory storing the verified extracted Kokoro ONNX files. |
| `threads` | `number` | `2` | CPU threads for ONNX Runtime (`1`–`16`). |
| `speed` | `number` | `1.0` | Speaking speed multiplier (`0.5`–`2.0`). |

## Model and Licence

Model weights are **not bundled**. On first synthesis, `ensureKokoroModel` downloads the archive to `dataRoot` and verifies its exact SHA-256 digest before extracting:

| Archive | Upstream Source | Licence | Pinned SHA-256 |
|---|---|---|---|
| `kokoro-en-v0_19.tar.bz2` | `k2-fsa/sherpa-onnx` release `tts-models` (Kokoro-82M v0.19) | Apache-2.0 | `912804855a04745fa77a30be545b3f9a5d15c4d66db00b88cbcd4921df605ac7` |

## Model Experience

None, as local synthesis returns transient audio for Read Aloud without modifying model context.

#### KV Cache effect

Independent: synthesis sends no model request and leaves every request prefix unchanged.

## Known Limitations and Deferred Work

- **English only** — the pinned `kokoro-en-v0_19` archive has English voices (speaker ids 0–10); other languages need another model.
- **First use needs the network** — the archive is downloaded and checked on first synthesis; until then, or offline before it, Read Aloud fails with the download error. The download belongs to the provider: a reply that is cut off does not stop it, and an interrupted one goes on where it ended. Live talk speaks with the system voice meanwhile.
- **CPU only** — synthesis runs on ONNX Runtime threads (`threads`), with no GPU path.
