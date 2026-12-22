---
description: "Local transcription (`read_audio`) and narration (`create_speech`) tools using FFmpeg, Silero VAD, and Whisper tiny ONNX via sherpa-onnx-node."
kind: "package-reference"
---

# @hackdevcode/dsh-tool-audio

## Summary

`@hackdevcode/dsh-tool-audio` registers the model-facing `read_audio` tool. It decodes local audio files with FFmpeg to 16 kHz mono PCM, segments speech with voice-activity detection in bounded chunks (so long recordings stay inside Whisper's 30-second window), and transcribes each chunk locally via `sherpa-onnx-node`, returning timestamped `[start, end, text]` segments.

It also registers `create_speech` while a `textToSpeech` service is mounted: it speaks text line by line with a local voice (English, Hindi or Nepali), saves one WAV file, and returns when each line starts and ends, for captions and cuts.

## Configuration

| Key | Type | Default | Description |
|---|---|---|---|
| `ffmpegPath` | `string` | `'ffmpeg'` | The `ffmpeg` executable on `PATH` or an absolute path. |
| `timeoutSeconds` | `number` | `300` | Maximum seconds one FFmpeg decoding pass may take. |
| `chunkSeconds` | `number` | `25` | Maximum duration in seconds per speech chunk sent to Whisper (`1`–`29`). |
| `language` | `string` | `''` | Optional default ISO language hint; empty lets Whisper auto-detect. |
| `modelDir` | `string` | `<home>/models/whisper-tiny` | Directory storing verified Whisper and Silero VAD ONNX files. |

## Models and Licences

Model weights are **not bundled** in the repository. On first use, `ensureAudioModels` downloads each pinned file to `modelDir` and verifies its exact SHA-256 digest before moving it into place:

| File | Upstream Source | Licence | Pinned SHA-256 |
|---|---|---|---|
| `tiny-encoder.int8.onnx` | OpenAI Whisper tiny (`csukuangfj/sherpa-onnx-whisper-tiny`, commit `65176e2deb88badc814a94058666cadccc29b61c`) | MIT (Whisper weights) / Apache-2.0 (`sherpa-onnx`) | `d24fb083ae3b1041fc24e97971d60e280c9342201fbb67b0ab428a8b4a51a434` |
| `tiny-decoder.int8.onnx` | OpenAI Whisper tiny (`csukuangfj/sherpa-onnx-whisper-tiny`, commit `65176e2deb88badc814a94058666cadccc29b61c`) | MIT (Whisper weights) / Apache-2.0 (`sherpa-onnx`) | `d2fece8dd42771f1df975c6c0445770d0c292bf7547c2cae04a6c0cc57540925` |
| `tiny-tokens.txt` | OpenAI Whisper tiny (`csukuangfj/sherpa-onnx-whisper-tiny`, commit `65176e2deb88badc814a94058666cadccc29b61c`) | MIT / Apache-2.0 | `b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126` |
| `silero_vad.onnx` | Silero VAD (`csukuangfj/vad`, commit `fba88cd2e921609e7675c3aaf51e0b9b295da4bc`) | MIT | `a35ebf52fd3ce5f1469b2a36158dba761bc47b973ea3382b3186ca15b1f5af28` |

## Model Experience

### read_audio schema and transcripts

#### What the model sees

The model calls `read_audio` (see the [generated schema](../../../docs/tool-catalog.md#hackdevcodedsh-tool-audio)) with `file_path` and optional `start`, `end`, and `language`, and receives a timestamped transcript (`[MM:SS.t - MM:SS.t] ...`) plus structured `segments`. Failures return typed `AudioError` codes (`AUDIO_DECODER_UNAVAILABLE`, `AUDIO_NOT_LOCAL`, `AUDIO_UNREADABLE`, `AUDIO_WINDOW_INVALID`, `AUDIO_TIMED_OUT`, `AUDIO_MODEL_DOWNLOAD_FAILED`, `AUDIO_MODEL_CHECKSUM_MISMATCH`, `AUDIO_RECOGNIZER_UNAVAILABLE`).

#### Token effect

One schema while the tool is mounted, plus a transcript proportional to the length of speech in the requested window.

#### KV Cache effect

The schema is fixed, and transcripts arrive as ordinary tool results appended to history, so earlier prefixes stay cached.

### create_speech schema and line times

#### What the model sees

The model calls `create_speech` (see the [generated schema](../../../docs/tool-catalog.md#hackdevcodedsh-tool-audio)) with `text`, `file_path` and optional `language` and `voice`:

##### Line times

```markdown
Saved <seconds> s of speech (<voice>) to <path>
<start>-<end> <line>
```

#### Token effect

One schema of about 230 tokens while a speech service is mounted, plus one short line per spoken line.

#### KV Cache effect

The schema is fixed while the service stays mounted; results are appended to history.

## Known Limitations and Deferred Work

- `read_audio` decodes Whisper inside the Host process with `sherpa-onnx-node` 1.13.8, which drops characters whose bytes span two tokens, so Hindi, Nepali and other non-Latin speech comes back incomplete. Voice input does not have this problem: its Whisper worker runs sherpa-onnx 2.0.4 in its own process.
- Requires FFmpeg on `PATH` (or configured via `ffmpegPath`) for decoding non-WAV formats and resampling to 16 kHz mono.
- First-use transcription requires network access once to download the verified Whisper tiny ONNX weights unless pre-populated in `modelDir`.
