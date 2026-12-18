---
description: "SQLite cache keyed by content hash and pipeline version for OCR text, image descriptions, and audio transcripts."
kind: "package-reference"
---

# @hackdevcode/dsh-media-cache

## Summary

`@hackdevcode/dsh-media-cache` provides the Host `ctx.mediaCache` service backed by Node's built-in `node:sqlite`. Derived outputs from OCR (`ocr_text`), vision-bridge image descriptions (`image_description`), and `read_audio` transcripts (`audio_transcript`) are cached by `(contentHash, kind, pipelineVersion)`, so re-reading the same file across turns or restarts calls the underlying model or recognizer once.

## Configuration

| Key | Type | Default | Description |
|---|---|---|---|
| `dbPath` | `string` | `<home>/cache/media-cache.sqlite` | Path to the SQLite database file (`:memory:` supported for tests). |
| `maxEntries` | `number` | `5000` | Maximum cached rows retained before least-recently-used eviction. |
| `maxBytes` | `number` | `67108864` (64 MiB) | Maximum total UTF-8 bytes of cached JSON payloads before least-recently-used eviction. A single payload larger than this is not cached, and any older value under the same key is removed. |

## Model Experience

Indirectly, through the OCR, image-description and `read_audio` consumers that store their outputs here and reuse them; a cached result is the text the consumer would otherwise have computed again.

#### KV Cache effect

Independent: a cache hit returns the same text as a fresh run, so the tool result, and every prefix before it, is unchanged.

## Known Limitations and Deferred Work

- **Stale entries after a pipeline change** — entries are keyed by content hash, kind and pipeline version; a changed recognizer or prompt that keeps its pipeline version keeps serving the old output until the version is bumped.
- **SQLite file overhead** — `maxBytes` bounds cached JSON payload bytes, not the SQLite file size including indexes, WAL frames and free pages.
- **One host** — the database is a local SQLite file; Hosts on other machines do not share it.
