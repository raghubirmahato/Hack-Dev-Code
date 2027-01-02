---
description: "Local offline Piper (VITS) int8 Hindi and Nepali text-to-speech provider through sherpa-onnx-node."
kind: "package-reference"
---

# @hackdevcode/dsh-text-to-speech-piper

## Summary

`@hackdevcode/dsh-text-to-speech-piper` registers a local offline `piper-local` provider on `ctx.textToSpeech` using quantized int8 Piper VITS models through `sherpa-onnx-node`. It supports Hindi (`hi_IN`: priyamvada, rohan, pratham), Nepali (`ne_NP`: google) and a small English voice (`en_US`: kristin) that speaks until the large one is downloaded, downloads each voice archive lazily on first use with pinned SHA-256 verification, and streams 22.05 kHz mono `pcm-s16le` audio.

## Configuration

| Key | Type | Default | Description |
|---|---|---|---|
| `providerId` | `string` | `'piper-local'` | Provider id registered on `ctx.textToSpeech`. |
| `dataRoot` | `string` | `<home>/text-to-speech/piper` | Cache directory storing verified extracted Piper voice directories. |
| `threads` | `number` | `2` | CPU threads for ONNX Runtime (`1`–`16`). |
| `speed` | `number` | `1.0` | Speaking speed multiplier (`0.5`–`2.0`). |

## Models and Licences

Model weights are **not bundled** in the repository. On first synthesis for a voice, `ensurePiperVoice` downloads that voice's archive from `k2-fsa/sherpa-onnx` release `tts-models` and verifies its exact SHA-256 digest before extracting. Each voice's upstream `rhasspy/piper-voices` `MODEL_CARD` dataset licence is recorded below (Piper runtime code is MIT):

| Voice ID | Language | Archive | Upstream Dataset Licence (`MODEL_CARD`) | Pinned SHA-256 |
|---|---|---|---|---|
| `hi_IN-priyamvada-medium` | Hindi (`hi`) | `vits-piper-hi_IN-priyamvada-medium-int8.tar.bz2` | CC-BY-NC-SA-4.0 (AI4Bharat IndicNLP corpus) | `2997c7bbc211e524af83dfdffe7712942f10bd76c079a526af2e09d1f36a92f2` |
| `hi_IN-rohan-medium` | Hindi (`hi`) | `vits-piper-hi_IN-rohan-medium-int8.tar.bz2` | IITM IndicTTS Dataset Licence | `b306822fe16516d3c882e070a7205d781524bd9e8f2d121c3da3e504afe20e05` |
| `hi_IN-pratham-medium` | Hindi (`hi`) | `vits-piper-hi_IN-pratham-medium-int8.tar.bz2` | CC-BY-NC-SA-4.0 (AI4Bharat IndicNLP corpus) | `20f568c56207c13b9a0d9478aec8b7d1449122e618aeebc7211f6abc942b58b7` |
| `ne_NP-google-medium` | Nepali (`ne`) | `vits-piper-ne_NP-google-medium-int8.tar.bz2` | CC-BY-SA-4.0 (Google OpenSLR-54 Nepali) | `ca1a5a1d6ec542198709b7b30b30e42a7695eea210344675bf7d99e1fc41e7b5` |
| `en_US-kristin-medium` | English (`en`) | `vits-piper-en_US-kristin-medium-int8.tar.bz2` | Public domain (LibriVox) | `16289d7ee8e6b2311a0a0af6531a55f498f82499644a1bb6fddb991fe6fa950c` |

## Model Experience

None, as local synthesis returns transient audio for Read Aloud and live talk without modifying model context.

#### KV Cache effect

Independent: synthesis sends no model request and leaves every request prefix unchanged.

## Known Limitations and Deferred Work

- **Dataset licence terms** — voices are downloaded on demand by the user and never bundled; downstream commercial redistribution of weights must respect each upstream `MODEL_CARD` dataset licence (`CC-BY-NC-SA-4.0`, `CC-BY-SA-4.0`, or IITM IndicTTS).
- **First use needs the network** — each voice archive is downloaded and SHA-256 verified on its first synthesis; offline use before that fails with `service-unavailable`. The download belongs to the provider: a reply that is cut off does not stop it, and an interrupted one goes on where it ended. Live talk speaks with the system voice meanwhile.
- **CPU only** — inference runs on ONNX Runtime CPU threads (`threads`), with no GPU path.
