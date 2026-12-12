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

## Model Experience

Indirectly, through the OCR, image-description and `read_audio` consumers that store their outputs here and reuse them; a cached result is the text the consumer would otherwise have computed again.

#### KV Cache effect

Independent: a cache hit returns the same text as a fresh run, so the tool result, and every prefix before it, is unchanged.

## Known Limitations and Deferred Work

- **Stale entries after a pipeline change** — entries are keyed by content hash, kind and pipeline version; a changed recognizer or prompt that keeps its pipeline version keeps serving the old output until the version is bumped.
- **Eviction counts rows, not bytes** — `maxEntries` bounds the number of cached outputs, so a few very long transcripts can make the file larger than the row count suggests.
- **One host** — the database is a local SQLite file; Hosts on other machines do not share it.
