---
description: "The read_video tool: keyframes of a video file with timestamps, optional subtitles and transcribed audio, readable by image and text-only models."
kind: "package-reference"
---

# @hackdevcode/dsh-tool-video

## Summary

This package gives the model `read_video`. The tool samples a video into keyframes at picture changes plus a regular interval, returning each with its timestamp. It also extracts embedded subtitles and, for audio tracks, transcribes speech through the local `read_audio` pipeline, aligning both to frames. Image-capable models see the frames; text-only models receive each frame as text through the registered image describer. Decoding runs FFmpeg locally. The base bundle and Web `standard`, `ptc` and `cordis` presets mount it.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

`read_video` needs FFmpeg (`ffmpeg` and `ffprobe`) on the search path: `winget install Gyan.FFmpeg` on Windows, `sudo apt install ffmpeg` on Debian and Kali, `brew install ffmpeg` on macOS. Without it every call fails with `VIDEO_DECODER_UNAVAILABLE` and the model is told to ask for the install. To point at another FFmpeg, set the paths in the profile patch:

```yaml
- id: tool-video
  config:
    ffmpegPath: C:/Tools/ffmpeg/bin/ffmpeg.exe
    ffprobePath: C:/Tools/ffmpeg/bin/ffprobe.exe
```

| Option | Default | Meaning |
|---|---|---|
| `ffmpegPath`, `ffprobePath` | `ffmpeg`, `ffprobe` | The FFmpeg programs, on the search path or absolute. |
| `maxFrames` | `12` | Most frames one call returns (at most 32); the deployment's images-per-message limit applies too. |
| `timeoutSeconds` | `300` | Most seconds one probe or decoding pass may take. |

The model passes `file_path`, and optionally `start` and `end` in seconds, `max_frames`, `mode` (`default` or `ui_change`, the low-threshold mode for screen recordings), `include_audio` and `include_subtitles`. A call on a text-only route works while an image describer is registered (`@hackdevcode/dsh-llm-vision-bridge`, mounted by the base bundle); without one it fails with `MODEL_CANNOT_USE_IMAGES`. Embedded subtitles are extracted when present and `include_subtitles` is not `false`. When the video has audio and `include_audio` is not `false`, speech is transcribed locally with the same Whisper tiny pipeline as `read_audio` and cached by content hash, window and pipeline version when `ctx.mediaCache` is mounted; an audio transcription failure is logged as a warning and skipped rather than failing the video read.

| Failure code | When |
|---|---|
| `MODEL_CANNOT_USE_IMAGES` | The route accepts text only and nothing describes images for it. |
| `VIDEO_DECODER_UNAVAILABLE` | FFmpeg is not installed or not found. |
| `VIDEO_NOT_LOCAL` | The file is in another execution world, such as an SSH workspace. |
| `VIDEO_UNREADABLE` | No video stream, or decoding failed; the last FFmpeg lines are quoted. |
| `VIDEO_WINDOW_INVALID` | `start` is at or past the end of the video. |
| `VIDEO_TIMED_OUT` | Decoding took longer than `timeoutSeconds`; the model is told to read a shorter window. |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The tool registers inside `ctx.inject(['attachments'], …)`, so it exists only while an attachment store is mounted. A call resolves the path through `ctx.fs` in the Session's directory, requires the backend's process path to be the same file on this computer (`processPathFromHostPath`), and reads one byte through the backend to confirm the read is allowed before FFmpeg opens the file.

`ffprobe` reports the size, length, subtitle streams and whether an audio stream exists. One `ffmpeg` pass then selects frames with `select='isnan(prev_selected_t)+gt(scene,0.3)*gte(t-prev_selected_t,G)+gte(t-prev_selected_t,I)'` (`0.05` for the scene threshold in `ui_change` mode): the first frame, every scene change at least `G` after the last selected frame, and a sample whenever `I` passes without one. `I` is twice the window divided by the budget, so regular samples spend about half of it. `G` is the window divided by eight times the budget, at least 0.1 s. It is small on purpose: FFmpeg flags a change on one frame only, so a wide gap would lose it for good. `showinfo` logs each selected frame's timestamp; input seeking (`-ss`, `-t`) restarts timestamps at zero, so the window start is added back. Frames are scaled to fit 1280x1280 and written as JPEG to a private temporary directory, removed after the call. Selection is capped at eight candidates per budgeted frame. Thinning then drops the frame closest to its predecessor until the budget fits, so the frames stay spread over the window, and the result says when it thinned. Embedded subtitle streams are extracted as timed cues with FFmpeg; the audio track is transcribed locally to timed segments through `read_audio` (respecting the requested window) and cached in `ctx.mediaCache` when available. Each frame's service block carries the subtitle and audio lines whose start falls in that frame's span (`[frame[i].time, frame[i+1].time)`); entries before the first frame attach to frame 0 and entries at or after the last attach to the last frame. Frames are committed with `attachments.saveImages` before the result is returned, so the image blocks reference durable objects.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Vision bridge](../../llm/llm-vision-bridge/README.md) — describes each frame for text-only models, with a local OCR fallback.
- [dsh-llm](../../llm/llm/README.md) — `projectImagesForTextModel`, `registerImageDescriber` and `describesImages`.
- [tool-fs](../../fs/tool-fs/README.md) — `read_image`, the single-image counterpart.

-----

<a id="model-experience"></a>
## Model Experience

### Video read

#### What the model sees

A `read_video` schema (`file_path`, `start`, `end`, `max_frames`, `mode`, `include_audio`, `include_subtitles`) and, per call, a summary followed by each frame's timestamp, image and any aligned subtitle and audio lines. On a text-only route each image arrives as the describer's text instead.

##### Video read result

```markdown
<path>/home/user/recording.mp4</path>
<type>video</type>
<content>
video, 1:04.2 long, 1920x1080 px; 12 frames from 0:00.0 to 1:01.5, taken at scene changes and at regular intervals
</content>
Frame 1 at 0:00.0
[image]
Subtitle [0:00.0–0:02.1]: Welcome to the demo.
Audio [0:00.0–0:02.4]: Welcome to the demo.
Frame 2 at 0:04.8
[image]
```

#### Token effect

One image per frame, at most `maxFrames` (12 by default) and at most 1280x1280 each, plus the extracted subtitle cues and audio transcript text for the window. On a text-only route each frame costs one vision-model description (or local OCR) and arrives as a few hundred tokens of text.

#### KV Cache effect

Append-only: the result joins history like any tool result. Frames are content-addressed attachments, and descriptions are kept per attachment, so later requests repeat the same frames and text.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Audio transcription is local and best-effort** — it uses the same in-process Whisper tiny model as `read_audio`, so first use may download verified model weights and non-Latin scripts inherit `read_audio`'s decoding limits; transcription errors are logged and skipped, and `include_audio: false` turns it off.
- **Embedded subtitles only** — subtitles are read from streams already in the file; there is no speech-to-subtitle generation for the cue list (the audio transcript covers speech separately).
- **Local files only** — a file in an SSH workspace fails with `VIDEO_NOT_LOCAL`; copy it to this computer first.
- **FFmpeg is not bundled** — the user installs it; there is no in-browser decoding fallback yet.
- **One pass over the window** — scene detection decodes the whole window, so a long video takes a while; `start` and `end` narrow it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
