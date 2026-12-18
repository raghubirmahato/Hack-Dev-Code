---
description: "Package map for media the model reads: video files sampled into timestamped keyframes."
kind: "package-group"
---

# media/ — video and other media

## Summary

Turn media files into content a model can read. Today this is video: `read_video` samples a file into keyframes with timestamps, stored as image attachments, so image-capable models see the frames and text-only models receive them as descriptions through the vision bridge.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

-----

<a id="packages"></a>
## Packages

Each package owns its configuration and limits; the subsystem reference describes how images reach text-only models.

| Package | Role | ctx key |
|---|---|---|
| [tool-video](tool-video/README.md) | `read_video`: keyframes of a video at scene changes plus regular samples, decoded with FFmpeg on this computer | — |
| [tool-audio](tool-audio/README.md) | `read_audio`: offline timestamped speech transcription with FFmpeg and local Whisper ONNX | — |
| [media-cache](media-cache/README.md) | SQLite content-addressed cache for OCR text, image descriptions, and audio transcripts | `ctx.mediaCache` |
| [speech-to-text-whisper](speech-to-text-whisper/README.md) | Local multilingual Whisper ONNX speech recognizer with Silero VAD and language detection | registers on `ctx.speechToText` |
| [speech-to-text-openai](speech-to-text-openai/README.md) | Opt-in OpenAI-compatible cloud `/audio/transcriptions` speech recognizer | registers on `ctx.speechToText` |
| [text-to-speech-kokoro](text-to-speech-kokoro/README.md) | Local Kokoro-82M neural English speech synthesis via sherpa-onnx | registers on `ctx.textToSpeech` |
| [text-to-speech-piper](text-to-speech-piper/README.md) | Local Piper VITS speech synthesis for Hindi and Nepali via sherpa-onnx | registers on `ctx.textToSpeech` |
| [live-talk](live-talk/README.md) | Hands-free two-way Live talk mode with turn steering, spoken replies, and barge-in | `ctx.liveTalk` |

-----

<a id="related-documentation"></a>
## Related documentation

- [LLM streaming](../../docs/subsystems/llm-streaming.md) — how images become text for text-only models, and the `ImageDescriber` contract.
- [Vision bridge](../llm/llm-vision-bridge/README.md) — the describer that turns each frame into a description or OCR text.
- [Platform plan](../../docs/platform-plan.md) — the vision track this group belongs to.

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
