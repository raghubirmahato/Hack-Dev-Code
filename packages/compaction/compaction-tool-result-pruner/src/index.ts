/**
 * Replay-safe, model-free tool-result pruning service.
 *
 * @module @hackdevcode/dsh-compaction-tool-result-pruner
 */

import { Context, Service } from '@hackdevcode/cordis'
import z from '@hackdevcode/schemastery'
import { freezeMessage } from '@hackdevcode/dsh-llm'
import type { ContentBlock } from '@hackdevcode/dsh-llm'
import type { Session, SessionEvent, SessionSeq, ToolResultMessage } from '@hackdevcode/dsh-session'
// Type-only: the `compaction/*` SessionEventMap merges (the shadow-price event).
import type {} from '@hackdevcode/dsh-compaction'
// Type-only: the `ctx.tokenMeter` Context merge for the declared injection.
import type {} from '@hackdevcode/dsh-token-meter'
import { codePointLength, DEFAULTS, PRUNE_MARKER, resolveConfig } from './config.ts'
import type {
  PrunedEntry,
  PruneResult,
  ResolvedConfig,
  ToolResultPruneConfig,
} from './types.ts'

export { codePointLength, DEFAULTS, PRUNE_MARKER, resolveConfig } from './config.ts'
export type {
  PrunedEntry,
  PruneResult,
  ResolvedConfig,
  ToolResultPruneConfig,
} from './types.ts'

declare module '@hackdevcode/cordis' {
  interface Context {
    toolResultPruner: ToolResultPruner
  }
}

/** One over-budget tool result on the current surface with its prepared replacement. */
interface PruneCandidate {
  readonly seq: SessionSeq
  readonly event: SessionEvent<'tool/result'>
  readonly original: ToolResultMessage
  readonly message: ToolResultMessage
}

/** Deterministic head/middle/tail pruning for current tool-result surface nodes. */
export class ToolResultPruner extends Service {
  // The token meter prices each shadowed node for its logged shadow-price
  // event, so pruning genuinely requires the pricing capability.
  static inject = ['tokenMeter']

  static Config: z<ToolResultPruneConfig> = z.object({
    thresholdChars: z.number().step(1).min(1).default(DEFAULTS.thresholdChars),
    headChars: z.number().step(1).min(0).default(DEFAULTS.headChars),
    tailChars: z.number().step(1).min(0).default(DEFAULTS.tailChars),
  })

  /** Resolved and immutable character budgets. */
  readonly config: ResolvedConfig

  constructor(ctx: Context, config: ToolResultPruneConfig = {}) {
    super(ctx, 'toolResultPruner')
    this.config = resolveConfig(config)
  }

  /**
   * Measure text content in Unicode code points; non-text blocks cost zero.
   * @param blocks - tool-result content to measure.
   * @returns total Unicode code points across text blocks.
   */
  measureContent(blocks: readonly ContentBlock[]): number {
    let chars = 0
    for (const block of blocks) {
      if (block.type === 'text') chars += codePointLength(block.text)
    }
    return chars
  }

  /**
   * Replace an over-budget text middle while retaining rich-block order.
   * Text slicing is by Unicode code point, not UTF-16 code unit, so a retained
   * boundary cannot split a surrogate pair. Grapheme clusters may still split.
   * @param blocks - original tool-result content.
   * @param limits - the three budgets for this call in place of the configured ones; validated like the plugin configuration.
   * @returns pruned content, or `null` when the text is within budget.
   * @throws when `limits` is not a valid configuration.
   */
  pruneContent(
    blocks: readonly ContentBlock[],
    limits?: { thresholdChars: number; headChars: number; tailChars: number },
  ): ContentBlock[] | null {
    const config = limits === undefined ? this.config : resolveConfig(limits)
    const totalChars = this.measureContent(blocks)
    if (totalChars <= config.thresholdChars) return null

    const removedStart = config.headChars
    const removedEnd = totalChars - config.tailChars
    const pruned: ContentBlock[] = []
    let consumed = 0
    let markerInserted = false

    for (const block of blocks) {
      if (block.type !== 'text') {
        pruned.push(block)
        continue
      }

      const points = Array.from(block.text)
      const blockStart = consumed
      const blockEnd = blockStart + points.length
      const headEnd = Math.min(points.length, Math.max(0, removedStart - blockStart))
      const tailStart = Math.min(points.length, Math.max(0, removedEnd - blockStart))
      const intersectsRemoved = blockStart < removedEnd && blockEnd > removedStart
      const marker = intersectsRemoved && !markerInserted ? PRUNE_MARKER : ''
      if (marker.length > 0) markerInserted = true
      const text = points.slice(0, headEnd).join('')
        + marker
        + points.slice(tailStart).join('')
      if (text.length > 0) pruned.push({ ...block, text })
      consumed = blockEnd
    }

    /* v8 ignore next -- totalChars > threshold and valid budgets guarantee a removed text span. */
    if (!markerInserted) throw new Error('tool-result prune: failed to locate the removed text span')
    const charsAfter = this.measureContent(pruned)
    /* v8 ignore next -- config validation fixes the emitted head + marker + tail budget. */
    if (charsAfter > config.thresholdChars || charsAfter >= totalChars) {
      throw new Error('tool-result prune: replacement must be smaller and within threshold')
    }
    return pruned
  }

  /**
   * Estimate what {@link pruneSession} would free now, without changing the session.
   * @param session - session whose current surface is priced.
   * @param keepTokens - newest part of the conversation, in heuristic tokens, that a pass with the same value leaves alone.
   * @returns heuristic tokens the pass would remove from the next request; 0 when nothing is over budget.
   */
  estimateSavings(session: Session, keepTokens: number = 0): number {
    const meter = this.ctx.tokenMeter
    return this.pruneCandidates(session, keepTokens).reduce((total, { original, message }) =>
      total + meter.estimateMessage(original) - meter.estimateMessage(message), 0)
  }

  /**
   * Prune every over-budget tool result from one stable current-surface snapshot.
   * Each replacement preserves the complete event data except for `content`,
   * cites the shadowed node so replay can recover the replacement input, and is
   * immediately preceded by a `compaction/prune` shadow-price event pricing the
   * shadowed node through the injected token meter, so pure consumers can
   * subtract it without per-node state.
   * @param session - session whose current surface is rewritten.
   * @param keepTokens - newest part of the conversation, in heuristic tokens, whose results stay whole: the model is
   * still working with them and would only have to fetch them again. Any value above zero also keeps the results that
   * arrived after the model's last message, which it has not seen yet.
   * @returns landed replacements and aggregate Unicode-code-point savings.
   * @throws when the session rejects a replacement; replacements committed
   * earlier in the pass remain durable.
   */
  pruneSession(session: Session, keepTokens: number = 0): PruneResult {
    const pruned: PrunedEntry[] = []
    let charsRemoved = 0
    for (const { seq, event, original, message } of this.pruneCandidates(session, keepTokens)) {
      const charsBefore = this.measureContent(original.content)
      const charsAfter = this.measureContent(message.content)
      // Shadow-price protocol: the metering event and its replacement are
      // appended synchronously adjacent, so pure consumers subtract the
      // shadowed node's heuristic price without retaining per-node state.
      session.append('compaction/prune', {
        shadowedRange: { start: seq, end: seq },
        shadowedSeqs: [seq],
        shadowedTokenCount: this.ctx.tokenMeter.estimateMessage(original),
      })
      const replacement = session.append('tool/result', {
        ...event.data,
        message,
      }, {
        surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
        sourceEventSeqs: [seq],
      })
      pruned.push({
        originalSeq: seq,
        replacementSeq: replacement.seq,
        callId: event.data.message.source.callId,
        charsBefore,
        charsAfter,
      })
      charsRemoved += charsBefore - charsAfter
    }
    return { pruned, charsRemoved }
  }

  /** The surface without its newest part of the given size and without what the model has not seen yet. */
  private olderNodes(session: Session, keepTokens: number): readonly SessionSeq[] {
    const { nodes } = session.surface
    if (keepTokens <= 0) return nodes
    let end = nodes.length, left = keepTokens
    for (const node of this.ctx.tokenMeter.measure(session).nodes.toReversed()) {
      if (left <= 0) break
      left -= node.heuristicTokens
      end -= 1
    }
    // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
    const answered = nodes.findLastIndex(seq => session.eventAt(seq)?.type === 'assistant/message')
    return nodes.slice(0, Math.min(end, answered + 1))
  }

  /** Snapshot the over-budget tool results of the current surface, in surface order. */
  private pruneCandidates(session: Session, keepTokens: number): PruneCandidate[] {
    const candidates: PruneCandidate[] = []
    for (const seq of this.olderNodes(session, keepTokens)) {
      // oxlint-disable-next-line typescript/no-deprecated -- Existing Session history read; migration deferred.
      const event = session.eventAt(seq)
      /* v8 ignore next -- surface seqs are validated contiguous log references. */
      if (event?.type !== 'tool/result') continue
      const original = session.deriveEventMessage(event) as ToolResultMessage
      const content = this.pruneContent(original.content)
      if (content === null) continue
      candidates.push({ seq, event, original, message: freezeMessage<ToolResultMessage>({ ...original, content }) })
    }
    return candidates
  }
}

export default ToolResultPruner
