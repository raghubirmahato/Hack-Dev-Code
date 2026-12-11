import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { alignTimedTextToFrames, videoReadContent, type FrameValue } from '../src/content.ts'
import { VideoError } from '../src/error.ts'
import {
  extractSubtitles, formatTimestamp, parseSrtSubtitles, probeVideo, runProgram, sampleFrames, selectExpression,
  thinFrames, UI_CHANGE_SCENE_THRESHOLD, type Decoder, type RunProgram,
} from '../src/frames.ts'
import { hasFfmpeg, makeThreeSceneClip } from './clip.ts'

function tempDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'tool-video-frames-'))
  onTestFinished(() => { rmSync(directory, { recursive: true, force: true }) })
  return directory
}

const decoder = (run: RunProgram): Decoder => ({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', timeoutMs: 1000, run })

describe('formatTimestamp', () => {
  it('writes minutes and tenths, and hours from one hour', () => {
    expect(formatTimestamp(0)).toBe('0:00.0')
    expect(formatTimestamp(3.04)).toBe('0:03.0')
    expect(formatTimestamp(83.45)).toBe('1:23.5')
    expect(formatTimestamp(59.96)).toBe('1:00.0')
    expect(formatTimestamp(3723.4)).toBe('1:02:03.4')
  })
})

describe('selectExpression', () => {
  it('spends about half the budget on regular samples and spaces scene changes only enough to bound them', () => {
    expect(selectExpression(120, 12)).toBe('isnan(prev_selected_t)+gt(scene\\,0.3)*gte(t-prev_selected_t\\,1.25)+gte(t-prev_selected_t\\,20)')
  })

  it('keeps a floor on both gaps for short clips, and samples every five seconds when the length is unknown', () => {
    expect(selectExpression(1, 12)).toBe('isnan(prev_selected_t)+gt(scene\\,0.3)*gte(t-prev_selected_t\\,0.1)+gte(t-prev_selected_t\\,0.5)')
    expect(selectExpression(undefined, 12)).toBe('isnan(prev_selected_t)+gt(scene\\,0.3)*gte(t-prev_selected_t\\,0.5)+gte(t-prev_selected_t\\,5)')
  })

  it('uses a lower scene threshold in ui_change mode for screen recordings', () => {
    expect(selectExpression(60, 12, 'ui_change')).toContain(`gt(scene\\,${UI_CHANGE_SCENE_THRESHOLD})`)
  })
})

describe('parseSrtSubtitles', () => {
  it('parses timestamps and strips inline markup', () => {
    const cues = parseSrtSubtitles([
      '1',
      '00:00:00,500 --> 00:00:02,250',
      '<i>Hello</i> world',
      '',
      '2',
      '00:01:03,000 --> 00:01:05,500',
      'Line one',
      'Line two',
    ].join('\n'))
    expect(cues).toEqual([
      { start: 0.5, end: 2.25, text: 'Hello world' },
      { start: 63, end: 65.5, text: 'Line one Line two' },
    ])
  })

  it('handles UTF-8 BOM, CRLF, whitespace blank lines, dot/short ms, HTML/ASS tags, and cue ordering', () => {
    const srt = [
      '\uFEFF2',
      '00:00:04.5 --> 00:00:06.25 X1:0 Y1:0',
      '{\\an8}<font color="#fff">Second<br/>line</font>',
      '   \t  ',
      '00:00:01,050 --> 00:00:03,000',
      '<b>First</b> cue',
      'continued',
    ].join('\r\n')
    expect(parseSrtSubtitles(srt)).toEqual([
      { start: 1.05, end: 3, text: 'First cue continued' },
      { start: 4.5, end: 6.25, text: 'Second line' },
    ])
  })
})

describe('extractSubtitles and frame timestamp alignment', () => {
  it('filters extracted SRT cues strictly to the requested window and returns empty on unsupported codecs', async () => {
    const directory = tempDirectory()
    const run: RunProgram = (_file, args) => {
      const outPath = args.at(-1) as string
      writeFileSync(outPath, [
        '1',
        '00:00:00,000 --> 00:00:02,000',
        'Ends right at window start',
        '',
        '2',
        '00:00:01,500 --> 00:00:03,000',
        'Overlaps window start',
        '',
        '3',
        '00:00:05,000 --> 00:00:06,000',
        'Starts right at window end',
      ].join('\n'))
      return Promise.resolve({ stdout: '', stderr: '' })
    }
    const cues = await extractSubtitles('/v/a.mkv', { start: 2, end: 5 }, decoder(run), directory)
    expect(cues).toEqual([{ start: 1.5, end: 3, text: 'Overlaps window start' }])

    const bitmapFail: RunProgram = () => Promise.reject(new Error('Subtitle encoding currently only possible from text to text'))
    expect(await extractSubtitles('/v/bitmap.mkv', { start: 0 }, decoder(bitmapFail), directory)).toEqual([])
  })

  it('aligns subtitles and transcript entries to frame spans including pre-first and post-last entries', () => {
    const mkFrame = (time: number): FrameValue => ({
      time, attachmentId: `sha256:${'a'.repeat(64)}`, mediaType: 'image/jpeg', bytes: 10, width: 320, height: 240,
    })
    const frames = [mkFrame(2), mkFrame(5), mkFrame(8)]
    const entries = [
      { start: 1.2, end: 2.4, text: 'before first' },
      { start: 2.0, end: 3.0, text: 'on first' },
      { start: 4.9, end: 5.5, text: 'before second' },
      { start: 5.0, end: 6.0, text: 'on second' },
      { start: 9.5, end: 10.5, text: 'after last' },
    ]
    const aligned = alignTimedTextToFrames(frames, entries)
    expect(aligned.get(0)?.map(e => e.text)).toEqual(['before first', 'on first', 'before second'])
    expect(aligned.get(1)?.map(e => e.text)).toEqual(['on second'])
    expect(aligned.get(2)?.map(e => e.text)).toEqual(['after last'])

    const rendered = videoReadContent({
      path: '/v/clip.mkv', width: 320, height: 240, start: 2, thinned: false, frames,
      subtitles: [{ start: 5.0, end: 6.0, text: 'sub-at-5' }],
      transcript: [{ start: 8.2, end: 9.0, text: 'speech-at-8' }],
    })
    const texts = rendered.filter(b => b.type === 'text').map(b => b.text)
    expect(texts).toContain('Subtitle [0:05.0–0:06.0]: sub-at-5')
    expect(texts).toContain('Audio [0:08.2–0:09.0]: speech-at-8')
  })
})

describe('thinFrames', () => {
  const at = (...times: number[]) => times.map(timeSeconds => ({ timeSeconds }))

  it('drops the frame closest to its predecessor until the budget fits, never the first', () => {
    expect(thinFrames(at(0, 1, 1.2, 5, 9, 9.1), 4).map(frame => frame.timeSeconds)).toEqual([0, 1, 5, 9])
    expect(thinFrames(at(0, 0.1, 0.2), 1).map(frame => frame.timeSeconds)).toEqual([0])
  })

  it('returns frames within the budget unchanged', () => {
    expect(thinFrames(at(0, 4), 4)).toEqual(at(0, 4))
  })
})

describe('probeVideo', () => {
  it('reads the length and size, falling back to the stream duration', async () => {
    const seen: string[][] = []
    const run: RunProgram = (_file, args) => {
      seen.push([...args])
      return Promise.resolve({ stdout: JSON.stringify({ streams: [{ width: 1920, height: 1080, duration: '61.5' }], format: {} }), stderr: '' })
    }
    expect(await probeVideo('/v/a.mp4', 'a.mp4', decoder(run))).toEqual({ width: 1920, height: 1080, durationSeconds: 61.5 })
    expect(seen[0]?.at(-1)).toBe('/v/a.mp4')
  })

  it('detects audio and subtitle streams regardless of stream order', async () => {
    const run: RunProgram = () => Promise.resolve({
      stdout: JSON.stringify({
        streams: [
          { codec_type: 'audio', duration: '12.0' },
          { codec_type: 'video', width: 1280, height: 720, duration: '12.0' },
          { codec_type: 'subtitle' },
        ],
        format: { duration: '12.0' },
      }),
      stderr: '',
    })
    expect(await probeVideo('/v/demo.mkv', 'demo.mkv', decoder(run))).toEqual({
      width: 1280, height: 720, durationSeconds: 12, hasAudio: true, hasSubtitles: true,
    })
  })

  it('leaves the length out when the container does not record it', async () => {
    const run: RunProgram = () => Promise.resolve({ stdout: JSON.stringify({ streams: [{ width: 640, height: 360 }], format: { duration: 'N/A' } }), stderr: '' })
    expect(await probeVideo('/v/a.webm', 'a.webm', decoder(run))).toEqual({ width: 640, height: 360 })
  })

  it('classifies a missing FFmpeg, a file without video, and a decoding failure', async () => {
    const missing: RunProgram = () => Promise.reject(Object.assign(new Error('spawn ffprobe ENOENT'), { code: 'ENOENT' }))
    await expect(probeVideo('/a', 'a.mp4', decoder(missing), undefined, 'linux')).rejects.toMatchObject({
      code: 'VIDEO_DECODER_UNAVAILABLE', message: 'cannot read "a.mp4": ffprobe (FFmpeg) is not installed; ask the user to install it (for example `sudo apt install ffmpeg`)',
    })
    await expect(probeVideo('/a', 'a.mp4', decoder(missing), undefined, 'win32')).rejects.toThrow('winget install Gyan.FFmpeg')
    const audioOnly: RunProgram = () => Promise.resolve({ stdout: JSON.stringify({ streams: [], format: { duration: '3' } }), stderr: '' })
    await expect(probeVideo('/a', 'a.mp3', decoder(audioOnly))).rejects.toMatchObject({ code: 'VIDEO_UNREADABLE', message: 'cannot read "a.mp3": the file has no video stream' })
    const broken: RunProgram = () => Promise.reject(Object.assign(new Error('Command failed'), { code: 1, stderr: 'noise\n/a: Invalid data found when processing input\n' }))
    await expect(probeVideo('/a', 'a.mp4', decoder(broken))).rejects.toMatchObject({
      code: 'VIDEO_UNREADABLE', message: 'cannot read "a.mp4": the file could not be decoded as video (noise /a: Invalid data found when processing input)',
    })
    const slow: RunProgram = () => Promise.reject(Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGTERM' }))
    await expect(probeVideo('/a', 'a.mp4', decoder(slow))).rejects.toBeInstanceOf(VideoError)
    await expect(probeVideo('/a', 'a.mp4', decoder(slow))).rejects.toMatchObject({ code: 'VIDEO_TIMED_OUT' })
  })
})

describe('sampleFrames', () => {
  it('seeks to the window, pairs each logged timestamp with its file, and adds the window start', async () => {
    const directory = tempDirectory()
    let args: readonly string[] = []
    const run: RunProgram = (_file, given) => {
      args = given
      for (const index of [1, 2]) writeFileSync(join(directory, `frame-0000${index}.jpg`), Buffer.from([index]))
      return Promise.resolve({ stdout: '', stderr: [
        '[Parsed_showinfo_1 @ 0] n:   0 pts:      0 pts_time:0 duration: 1',
        '[Parsed_showinfo_1 @ 0] n:   1 pts:  30720 pts_time:2.5 duration: 1',
      ].join('\n') })
    }
    const result = await sampleFrames('/v/a.mp4', 'a.mp4', { start: 10, end: 20 }, { width: 320, height: 240, durationSeconds: 60 }, 6, decoder(run), directory)
    expect(result.sampled).toBe(2)
    expect(result.frames.map(frame => [frame.timeSeconds, [...frame.data]])).toEqual([[10, [1]], [12.5, [2]]])
    expect(args.slice(0, 9)).toEqual(['-hide_banner', '-nostdin', '-nostats', '-ss', '10', '-t', '10', '-i', '/v/a.mp4'])
    expect(args).toContain('-map')
    expect(args[args.indexOf('-map') + 1]).toBe('0:v:0')
    expect(args).not.toContain('-an')
    expect(args).not.toContain('-sn')
    expect(args).toContain('50')

    let uiArgs: readonly string[] = []
    const uiRun: RunProgram = (_file, given) => {
      uiArgs = given
      writeFileSync(join(directory, 'frame-00001.jpg'), Buffer.from([1]))
      return Promise.resolve({ stdout: '', stderr: '[Parsed_showinfo_1 @ 0] n: 0 pts: 0 pts_time:0 duration: 1' })
    }
    await sampleFrames('/v/screen.mp4', 'screen.mp4', { start: 0 }, { width: 1280, height: 720, durationSeconds: 30 }, 6, decoder(uiRun), directory, undefined, 'linux', 'ui_change')
    const vf = uiArgs[uiArgs.indexOf('-vf') + 1] ?? ''
    expect(vf).toContain(`gt(scene\\,${UI_CHANGE_SCENE_THRESHOLD})`)
  })

  it.runIf(hasFfmpeg)('finds the scene changes of a real clip', { timeout: 60_000 }, async () => {
    const directory = tempDirectory()
    const clip = makeThreeSceneClip(directory)
    const real: Decoder = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', timeoutMs: 30_000, run: runProgram }
    const probe = await probeVideo(clip, 'scenes.mp4', real)
    expect(probe).toEqual({ width: 320, height: 240, durationSeconds: 10 })
    const work = join(directory, 'work')
    mkdirSync(work)
    const whole = await sampleFrames(clip, 'scenes.mp4', { start: 0 }, probe, 12, real, work)
    expect(whole.frames.map(frame => frame.timeSeconds)).toEqual([0, 1.7, 3, 4.7, 6, 7.7, 9.4])
    expect(whole.frames.every(frame => frame.data[0] === 0xff && frame.data[1] === 0xd8)).toBe(true)
    rmSync(work, { recursive: true }); mkdirSync(work)
    const tail = await sampleFrames(clip, 'scenes.mp4', { start: 4, end: 9 }, probe, 2, real, work)
    expect(tail.frames.map(frame => frame.timeSeconds)).toEqual([4, 6])
  })
})
