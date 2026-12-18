# Media cache

The services and events this area of Hack Dev Code adds to the Cordis context, generated from the source by `pnpm run gen-cordis-catalog`. The packages themselves are described in their own READMEs under `packages/`.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxmediacache--mediacache"></a>

### `ctx.mediaCache` — `MediaCache`

Persistent SQLite cache for derived media outputs (OCR text, image descriptions, and audio transcripts), keyed by `(contentHash, kind, pipelineVersion)`.

```ts cordis-catalog
/**
 * Read one cached value by content hash, kind, and pipeline version.
 * @param contentHash - content digest (for example `sha256:...`).
 * @param kind - entry kind (`ocr_text`, `image_description`, `audio_transcript`).
 * @param pipelineVersion - version string identifying the model/prompt/settings pipeline.
 * @returns deserialized value, or `undefined` on a cache miss.
 */
async get<T>(contentHash: string, kind: MediaCacheKind, pipelineVersion: string): Promise<T | undefined>

/**
 * Store one derived media output and enforce the configured LRU row and byte limits.
 * An output whose JSON payload exceeds `maxBytes` is not cached; an older value under
 * the same key is removed so callers do not observe stale output.
 * @param contentHash - content digest.
 * @param kind - entry kind.
 * @param pipelineVersion - pipeline version string.
 * @param value - JSON-serializable result to cache (`undefined` is ignored).
 */
async set(contentHash: string, kind: MediaCacheKind, pipelineVersion: string, value: unknown): Promise<void>

/**
 * Look up `(contentHash, kind, pipelineVersion)` and compute + cache it on a miss,
 * coalescing concurrent in-flight misses for the same key.
 * @param contentHash - content digest.
 * @param kind - entry kind.
 * @param pipelineVersion - pipeline version string.
 * @param compute - producer called only on cache miss.
 * @returns cached or freshly computed value.
 */
async getOrCompute<T>( contentHash: string, kind: MediaCacheKind, pipelineVersion: string, compute: () => Promise<T>, ): Promise<T>

/**
 * Hash `filePath` and look up or compute its cached media output.
 * @param filePath - local path whose SHA-256 content hash keys the cache.
 * @param kind - entry kind (`ocr_text`, `image_description`, `audio_transcript`).
 * @param pipelineVersion - pipeline version string.
 * @param compute - producer called only on cache miss.
 * @returns cached or freshly computed value.
 */
async getOrComputeFile<T>( filePath: string, kind: MediaCacheKind, pipelineVersion: string, compute: () => Promise<T>, ): Promise<T>

/**
 * Delete every row in the media cache.
 * @returns resolves once cleared.
 */
async clear(): Promise<void>

/** Close the underlying SQLite connection, if open. */
close(): void
```

Source: [`packages/media/media-cache/src/index.ts`](../../packages/media/media-cache/src/index.ts)
<!-- END GENERATED cordis-surface -->
