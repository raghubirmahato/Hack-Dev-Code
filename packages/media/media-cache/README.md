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
