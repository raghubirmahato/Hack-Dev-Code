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
