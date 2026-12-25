/**
 * Model-facing projection of a `read_video` result: a summary line, then each frame's timestamp and image.
 * @module @hackdevcode/dsh-tool-video/content
 */

import type { AttachmentId, ImageAttachmentRef, ImageMediaType } from '@hackdevcode/dsh-attachment'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ContentBlock } from '@hackdevcode/dsh-llm'
import { formatTimestamp, type VideoSamplingMode } from './frames.ts'

/** Stored encodings of a sampled JPEG after attachment normalization. */
export const FRAME_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const satisfies readonly ImageMediaType[]

/** One timestamped subtitle cue or audio transcript segment aligned to video time. */
export interface TimedTextValue {
  /** Start time in seconds from the start of the video. */
  start: number
  /** End time in seconds from the start of the video. */
  end: number
  /** Spoken or subtitled text. */
  text: string
}

/** Output schema for one timed subtitle or transcript segment. */
export const TIMED_TEXT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    start: { type: 'number', required: true },
    end: { type: 'number', required: true },
    text: { type: 'string', required: true },
  },
} as const

/** One returned frame in the structured result. */
export interface FrameValue {
  /** Seconds from the start of the video. */
  time: number
  attachmentId: string
  mediaType: typeof FRAME_MEDIA_TYPES[number]
  bytes: number
  width: number
  height: number
}

/** The structured outcome declared by the `read_video` output schema. */
export interface VideoReadValue {
  /** Canonical absolute path in the filesystem provider's execution world. */
  path: string
  /** Length in seconds, absent when the file does not record it. */
  duration?: number
  width: number
  height: number
  /** The sampled window. */
  start: number
  end?: number
  /** Whether more frames were selected than returned. */
  thinned: boolean
  /** Sampling mode used (`default` or `ui_change`). */
  mode?: VideoSamplingMode
  frames: FrameValue[]
  /** Extracted subtitle cues intersecting the sampled window, when present. */
  subtitles?: TimedTextValue[]
  /** Transcribed audio segments intersecting the sampled window, when present. */
  transcript?: TimedTextValue[]
  /** What is heard besides words, in lines ready to show. */
  sounds?: string
}

/** Output schema of one returned frame. */
export const FRAME_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    time: { type: 'number', required: true },
    attachmentId: { type: 'string', required: true },
    mediaType: { type: 'string', enum: FRAME_MEDIA_TYPES, required: true },
    bytes: { type: 'integer', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
  },
} as const

/**
 * Format a video read as its model-facing summary line.
 * @param value - the video-read outcome.
 * @returns the envelope placed before the frames.
 */
export function formatVideoReadOutput(value: VideoReadValue): string {
  const length = value.duration === undefined ? 'length not recorded' : `${formatTimestamp(value.duration)} long`
  const first = value.frames[0]
  const last = value.frames.at(-1)
  let span: string
  if (first === undefined || last === undefined) {
    span = 'no frames'
  } else if (value.frames.length === 1) {
    span = `1 frame at ${formatTimestamp(first.time)}`
  } else {
    span = `${value.frames.length} frames from ${formatTimestamp(first.time)} to ${formatTimestamp(last.time)}`
  }
  let window = ''
  if (value.start > 0 || value.end !== undefined) {
    const windowEnd = value.end === undefined ? 'the end' : formatTimestamp(value.end)
    window = `; window ${formatTimestamp(value.start)} to ${windowEnd}`
  }
  const thinned = value.thinned
    ? '\nThe picture changed more often than the frames returned show; read a shorter window with start and end to see every change.'
    : ''
  const sounds = value.sounds === undefined || value.sounds === '' ? '' : `\n${value.sounds}`
  return `<path>${value.path}</path>
<type>video</type>
<content>
video, ${length}, ${value.width}x${value.height} px${window}; ${span}, taken at scene changes and at regular intervals${thinned}${sounds}
</content>`
}

/**
 * Assign each timed text entry to the frame whose span `[frame[i].time, frame[i+1].time)` contains its start.
 * Entries starting before the first frame attach to frame 0; entries starting at or after the last frame attach to the last frame.
 * @param frames - sampled frames in chronological order.
 * @param entries - timed subtitle cues or audio transcript segments.
 * @returns map from zero-based frame index to its aligned timed text entries.
 */
export function alignTimedTextToFrames(
  frames: readonly FrameValue[],
  entries: readonly TimedTextValue[] | undefined,
): Map<number, TimedTextValue[]> {
  const buckets = new Map<number, TimedTextValue[]>()
  if (entries === undefined || entries.length === 0 || frames.length === 0) return buckets
  for (const entry of entries) {
    let target = 0
    for (let i = 0; i < frames.length; i += 1) {
      const current = frames[i]
      const next = frames[i + 1]
      if (current === undefined) break
      if (entry.start >= current.time && (next === undefined || entry.start < next.time)) {
        target = i
        break
      }
      if (i === 0 && entry.start < current.time) {
        target = 0
        break
      }
    }
    let list = buckets.get(target)
    if (list === undefined) {
      list = []
      buckets.set(target, list)
    }
    list.push(entry)
  }
  return buckets
}

/**
 * Project one video read into its summary, then each frame's timestamp, image,
 * and aligned subtitle/transcript lines belonging to that frame's time span.
 * @param value - the video-read outcome.
 * @returns the content blocks of the tool result.
 */
export function videoReadContent(value: VideoReadValue): ContentBlock[] {
  const blocks: ContentBlock[] = [{ type: 'text', text: formatVideoReadOutput(value) }]
  const subsByFrame = alignTimedTextToFrames(value.frames, value.subtitles)
  const audioByFrame = alignTimedTextToFrames(value.frames, value.transcript)
  for (const [index, frame] of value.frames.entries()) {
    blocks.push({ type: 'text', text: `Frame ${index + 1} at ${formatTimestamp(frame.time)}` })
    blocks.push({ type: 'image', attachment: frameRef(frame) })
    const alignedLines: string[] = []
    for (const cue of subsByFrame.get(index) ?? []) {
      alignedLines.push(`Subtitle [${formatTimestamp(cue.start)}–${formatTimestamp(cue.end)}]: ${cue.text}`)
    }
    for (const seg of audioByFrame.get(index) ?? []) {
      alignedLines.push(`Audio [${formatTimestamp(seg.start)}–${formatTimestamp(seg.end)}]: ${seg.text}`)
    }
    if (alignedLines.length > 0) {
      blocks.push({ type: 'text', text: alignedLines.join('\n') })
    }
  }
  return blocks
}

/** The durable attachment reference of one returned frame. */
function frameRef(frame: FrameValue): ImageAttachmentRef {
  return {
    attachmentId: brandString<AttachmentId>(frame.attachmentId),
    mediaType: frame.mediaType, bytes: frame.bytes, width: frame.width, height: frame.height,
  }
}
