/**
 * Model-facing projection of a `read_video` result: a summary line, then each frame's timestamp and image.
 * @module @hackdevcode/dsh-tool-video/content
 */

import type { AttachmentId, ImageAttachmentRef, ImageMediaType } from '@hackdevcode/dsh-attachment'
import { brandString } from '@hackdevcode/dsh-brand'
import type { ContentBlock } from '@hackdevcode/dsh-llm'
import { formatTimestamp } from './frames.ts'

/** Stored encodings of a sampled JPEG after attachment normalization. */
export const FRAME_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const satisfies readonly ImageMediaType[]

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
  frames: FrameValue[]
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
  const span = first === undefined || last === undefined ? 'no frames' : value.frames.length === 1
    ? `1 frame at ${formatTimestamp(first.time)}`
    : `${value.frames.length} frames from ${formatTimestamp(first.time)} to ${formatTimestamp(last.time)}`
  const window = value.start > 0 || value.end !== undefined
    ? `; window ${formatTimestamp(value.start)} to ${value.end === undefined ? 'the end' : formatTimestamp(value.end)}`
    : ''
  const thinned = value.thinned
    ? '\nThe picture changed more often than the frames returned show; read a shorter window with start and end to see every change.'
    : ''
  return `<path>${value.path}</path>
<type>video</type>
<content>
video, ${length}, ${value.width}x${value.height} px${window}; ${span}, taken at scene changes and at regular intervals${thinned}
</content>`
}

/**
 * Project one video read into its summary, then each frame's timestamp before its image.
 * @param value - the video-read outcome.
 * @returns the content blocks of the tool result.
 */
export function videoReadContent(value: VideoReadValue): ContentBlock[] {
  const blocks: ContentBlock[] = [{ type: 'text', text: formatVideoReadOutput(value) }]
  for (const [index, frame] of value.frames.entries()) {
    blocks.push({ type: 'text', text: `Frame ${index + 1} at ${formatTimestamp(frame.time)}` })
    blocks.push({ type: 'image', attachment: frameRef(frame) })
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
