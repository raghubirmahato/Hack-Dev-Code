# Voice input

The services and events this area of Hack Dev Code adds to the Cordis context, generated from the source by `pnpm run gen-cordis-catalog`. The packages themselves are described in their own READMEs under `packages/`.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxlivetalk--livetalkservice"></a>

### `ctx.liveTalk` — `LiveTalkService`

Tracks Sessions currently in Live talk mode, appends the fixed byte-stable Live talk guidance section to `system-prompt/assemble` only for active Live talk Sessions, owns the desktop overlay contract and Computer Use pause/takeover/stop gate, and broadcasts Live talk turn outcomes.

```ts cordis-catalog
/**
 * Check synchronously whether Live talk is active for `sessionId`.
 * @param sessionId - Session identity.
 * @returns true while Live talk guidance is active for the Session.
 */
hasActiveSession(sessionId: SessionId): boolean

/**
 * Enable or disable Live talk voice-mode guidance for one Session.
 * Starting resets a previous pause/takeover/stop gate; stopping clears overlay annotations while keeping the
 * last control gate observable for Computer Use until the next start or resume.
 * @param request - Session id and desired active flag.
 * @returns updated Session state.
 */
@Remote setActive(request: LiveTalkToggleRequest): LiveTalkSessionState

/**
 * Query whether Live talk is currently enabled for one Session.
 * @param request - Session id to inspect.
 * @returns current active state.
 */
@Remote isActive(request: LiveTalkQueryRequest): LiveTalkSessionState

/**
 * The newest assistant reply with text of an active Live talk Session, so the Client can speak it once the turn
 * ends. Replies are noted as they are appended while Live talk is on; a Session that is not in Live talk answers
 * nothing.
 * @param request - the Session to read.
 * @returns the reply's log position and text, or nothing when no reply has arrived since Live talk started.
 */
@Remote latestReply(request: LiveTalkQueryRequest): LiveTalkReply | null

/**
 * Record a Live talk turn outcome and emit the matching Host event for self-improvement consumers.
 * @param request - failure or multi-step completion details.
 */
@Remote reportTurnOutcome(request: LiveTalkOutcomeRequest): void

/**
 * Safe read-only preflight called on speech onset before the final transcript is available. Reads only cached
 * Live talk state and the latest assistant reply; never performs desktop input or destructive work.
 * @param request - Session id to summarize.
 * @returns bounded read-only context summary.
 */
@Remote prefetch(request: LiveTalkPrefetchRequest): LiveTalkPrefetchResult

/**
 * Replace any supplied overlay annotation lists and optionally the status line or phase for a Session.
 * Omitted lists keep their existing entries; lists, identifiers, and text are bounded.
 * @param request - Session id, annotation lists, and optional status/phase.
 * @returns the updated overlay snapshot.
 */
@Remote setOverlayAnnotations(request: LiveTalkOverlaySetRequest): LiveTalkOverlaySnapshot

/**
 * Clear selected overlay annotation kinds for a Session, or every annotation list when `kinds` is omitted.
 * @param request - Session id and optional kinds to clear.
 * @returns the updated overlay snapshot.
 */
@Remote clearOverlayAnnotations(request: LiveTalkOverlayClearRequest): LiveTalkOverlaySnapshot

/**
 * Flip the pause, takeover, or stop gate for a Session and notify Host control listeners.
 * @param request - Session id, action, and optional source.
 * @returns the updated overlay snapshot including the new control state.
 */
@Remote controlOverlay(request: LiveTalkOverlayControlRequest): LiveTalkOverlaySnapshot

/**
 * Poll the complete overlay state, annotations, status, and control gate for a Session.
 * @param request - Session id to read.
 * @returns the current overlay snapshot.
 */
@Remote overlayState(request: LiveTalkQueryRequest): LiveTalkOverlaySnapshot

/**
 * Read the pause/takeover/stop gate for a Session; Computer Use polls this before dispatching actions.
 * @param request - Session id to inspect.
 * @returns the current observable control gate.
 */
@Remote overlayControl(request: LiveTalkQueryRequest): LiveTalkOverlayControlState
```

Types: [SessionId](core.md)

Source: [`packages/media/live-talk/src/index.ts`](../../packages/media/live-talk/src/index.ts)

<a id="ctxspeechcontroller--speechcontroller"></a>

### `ctx.speechController` — `SpeechController`

Speech calls never activate or submit to an Agent.

```ts cordis-catalog
/**
 * Read provider choices without preparing a recognizer.
 * @returns available providers, resolved default, and recording limits.
 */
@Remote catalog(): SpeechCatalog

/**
 * Follow provider readiness independently of Session and preparation lifetimes.
 * @param signal - Client observation lifetime.
 * @returns initial and subsequent complete readiness snapshots.
 */
@Remote({ mode: 'stream' }) async *follow(signal: AbortSignal): AsyncIterable<SpeechCatalog>

/**
 * Persist the user's recognition preferences.
 * @param patch - changed preference fields.
 * @returns after preferences are saved.
 */
@Remote configure(patch: SpeechSelectionPatch): Promise<void>

/**
 * Start or join one Host-owned preparation task.
 * @param providerId - selected recognizer.
 * @param options - task-local source selection validated by the provider.
 */
@Remote prepare(providerId: SpeechProviderId, options?: SpeechPreparationOptions): void

/**
 * Explicitly cancel resource preparation.
 * @param providerId - selected recognizer.
 * @returns after the preparation task settles.
 */
@Remote cancelPreparation(providerId: SpeechProviderId): Promise<void>

/**
 * Validate and transcribe one recording through the explicit provider selection.
 * @param request - canonical WAV encoded as base64, provider id, language hint, and optional clean-up override.
 * @param signal - Client cancellation or Remote contribution disposal.
 * @returns final transcript without adding a Session event.
 */
@Remote async transcribe(request: TranscriptionRequest, signal: AbortSignal): Promise<Transcript>

/**
 * Transcribe one VAD-segmented speech phrase while recording so partial text appears live in the draft.
 * Defaults clean-up to off for low latency while preserving personal vocabulary and prior-phrase context.
 * @param request - phrase WAV encoded as base64, provider id, language hint, and optional previous context.
 * @param signal - Client cancellation or Remote contribution disposal.
 * @returns phrase transcript without adding a Session event.
 */
@Remote async transcribePhrase(request: PhraseTranscriptionRequest, signal: AbortSignal): Promise<Transcript>
```

Source: [`packages/experimental/api-speech-to-text/src/index.ts`](../../packages/experimental/api-speech-to-text/src/index.ts)

<a id="ctxspeechtotext--speechtotext"></a>

### `ctx.speechToText` — `SpeechToText`

Registry shared by all transcription consumers in one Host composition.

```ts cordis-catalog
/**
 * Register one recognizer; duplicate ids fail without replacing the original.
 * @param provider - recognizer owned by the contributing fiber.
 * @returns idempotent disposer which rejects admission, cancels, and joins accepted work.
 */
register(provider: SpeechProvider): () => Promise<void>

/**
 * Read the current recognizer roster.
 * @returns available provider facts in registration order.
 */
listProviders(): readonly SpeechProviderInfo[]

/**
 * Observe complete readiness snapshots; a slow reader coalesces intermediate progress.
 * @param caller - observer lifetime, independent of any preparation task.
 * @returns an initial snapshot followed by the latest provider states.
 */
async *follow(caller: AbortSignal): AsyncIterable<SpeechSnapshot>

/**
 * Read the current dictation preferences (clean-up toggle and normalized personal vocabulary).
 * @returns detached clean-up flag and deduplicated personal vocabulary list.
 */
dictationPreferences(): SpeechDictationPreferences

/**
 * Read provider readiness and current user preferences together.
 * @returns one detached complete observation.
 */
snapshot(): SpeechSnapshot

/**
 * Persist changed selection fields into this plugin's profile entry. The language must be listed by at least one
 * registered provider; a provider that does not list it receives `auto` when it transcribes.
 * @param patch - explicit provider, `auto`, or language changes.
 * @returns after the profile write and the live update it applies.
 */
async configure(patch: SpeechSelectionPatch): Promise<void>

/**
 * Start or join provider-owned preparation.
 * @param id - exact registered provider identity.
 * @param options - task-local source selection validated by the provider.
 */
prepare(id: SpeechProviderId, options?: SpeechPreparationOptions): void

/**
 * Explicitly cancel provider preparation without tying it to a browser connection.
 * @param id - exact registered provider identity.
 * @returns after the preparation task settles.
 */
async cancelPreparation(id: SpeechProviderId): Promise<void>

/**
 * Apply the saved selection and capture the provider. Missing providers and requested hints no registered provider
 * lists fail explicitly; a saved hint no registered provider lists becomes `auto`. The captured provider receives the
 * hint when it lists it and `auto` otherwise.
 * @param request - complete recording and optional selection.
 * @returns provider-pinned input for transcribe().
 */
resolve(request: SpeechRequest): SpeechSpec

/**
 * Execute exactly the resolved provider; no fallback sends audio elsewhere.
 * @param spec - resolved input; a withdrawn or replaced registration is rejected.
 * @param signal - caller cancellation.
 * @returns final transcript after provider settlement.
 */
async transcribe(spec: SpeechSpec, signal: AbortSignal): Promise<Transcript>
```

Source: [`packages/experimental/speech-to-text/src/index.ts`](../../packages/experimental/speech-to-text/src/index.ts)

<a id="live-talk-events"></a>

### `live-talk/*` events

<a id="live-talkoverlay-control--emit"></a>

#### `live-talk/overlay-control` — emit

Emitted when an overlay control action changes the pause, takeover, or stop gate of a Session.

```ts cordis-catalog
/**
 * Emitted when an overlay control action changes the pause, takeover, or stop gate of a Session.
 * @param event - Session, action, source, and updated control state.
 * @mode emit
 */
'live-talk/overlay-control'(event: LiveTalkOverlayControlEvent): void
```

Source: [`packages/media/live-talk/src/index.ts`](../../packages/media/live-talk/src/index.ts)

<a id="live-talktask-completed--emit"></a>

#### `live-talk/task-completed` — emit

Emitted when a multi-step Live talk task succeeds and qualifies as a playbook candidate.

```ts cordis-catalog
/**
 * Emitted when a multi-step Live talk task succeeds and qualifies as a playbook candidate.
 * @param outcome - the completed task's outcome payload.
 * @mode emit
 */
'live-talk/task-completed'(outcome: LiveTalkOutcomeRequest): void
```

Source: [`packages/media/live-talk/src/index.ts`](../../packages/media/live-talk/src/index.ts)

<a id="live-talkturn-failed--emit"></a>

#### `live-talk/turn-failed` — emit

Emitted when a Live talk turn fails (tool error, user correction, stop, or repeated request).

```ts cordis-catalog
/**
 * Emitted when a Live talk turn fails (tool error, user correction, stop, or repeated request).
 * @param outcome - the failed turn's outcome payload and reason.
 * @mode emit
 */
'live-talk/turn-failed'(outcome: LiveTalkOutcomeRequest): void
```

Source: [`packages/media/live-talk/src/index.ts`](../../packages/media/live-talk/src/index.ts)
<!-- END GENERATED cordis-surface -->
