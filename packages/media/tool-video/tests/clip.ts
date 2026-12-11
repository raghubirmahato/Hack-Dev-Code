/** Test clips generated with FFmpeg, and whether FFmpeg is installed. */
import { execFileSync, spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Whether `ffmpeg` and `ffprobe` run on this machine; tests that decode real video skip without them. */
export const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0
  && spawnSync('ffprobe', ['-version'], { windowsHide: true }).status === 0

/**
 * Write a 10-second 320x240 MP4 of three solid scenes: red to 3 s, blue to 6 s, green to 10 s.
 * @param directory - where the clip is written.
 * @returns the clip's path.
 */
export function makeThreeSceneClip(directory: string): string {
  const path = join(directory, 'scenes.mp4')
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=red:s=320x240:d=3:r=10',
    '-f', 'lavfi', '-i', 'color=blue:s=320x240:d=3:r=10',
    '-f', 'lavfi', '-i', 'color=green:s=320x240:d=4:r=10',
    '-filter_complex', '[0][1][2]concat=n=3:v=1:a=0', '-pix_fmt', 'yuv420p', path,
  ], { windowsHide: true })
  return path
}

/**
 * Write a 4-second 320x240 MKV with two video scenes, a 440 Hz tone audio track,
 * and an embedded SubRip (`.srt`) subtitle track.
 * @param directory - where the clip is written.
 * @returns the clip's path.
 */
export function makeToneAndSubtitleClip(directory: string): string {
  const srtPath = join(directory, 'captions.srt')
  writeFileSync(srtPath, [
    '1',
    '00:00:00,200 --> 00:00:01,500',
    'Opening screen dialog',
    '',
    '2',
    '00:00:02,200 --> 00:00:03,800',
    'Button clicked confirmation',
    '',
  ].join('\n'))
  const outPath = join(directory, 'tone-subs.mkv')
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=navy:s=320x240:d=2:r=10',
    '-f', 'lavfi', '-i', 'color=teal:s=320x240:d=2:r=10',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=4',
    '-i', srtPath,
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
    '-map', '[v]',
    '-map', '2:a:0',
    '-map', '3:s:0',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'pcm_s16le',
    '-c:s', 'srt',
    outPath,
  ], { windowsHide: true })
  return outPath
}

/**
 * Write a 4-second 320x240 MP4 with video + AAC audio tone, and NO subtitle stream.
 * @param directory - where the clip is written.
 * @returns the clip's path.
 */
export function makeAudioOnlyClip(directory: string): string {
  const outPath = join(directory, 'audio-only.mp4')
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=maroon:s=320x240:d=2:r=10',
    '-f', 'lavfi', '-i', 'color=olive:s=320x240:d=2:r=10',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=4',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
    '-map', '[v]',
    '-map', '2:a:0',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    outPath,
  ], { windowsHide: true })
  return outPath
}

/**
 * Write a 4-second 320x240 MP4 with video + embedded `mov_text` subtitles, and NO audio stream.
 * @param directory - where the clip is written.
 * @returns the clip's path.
 */
export function makeSubtitleOnlyClip(directory: string): string {
  const srtPath = join(directory, 'sub-only.srt')
  writeFileSync(srtPath, [
    '1',
    '00:00:00,300 --> 00:00:01,600',
    'First silent slide',
    '',
    '2',
    '00:00:02,400 --> 00:00:03,700',
    'Second silent slide',
    '',
  ].join('\n'))
  const outPath = join(directory, 'sub-only.mp4')
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=purple:s=320x240:d=2:r=10',
    '-f', 'lavfi', '-i', 'color=orange:s=320x240:d=2:r=10',
    '-i', srtPath,
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
    '-map', '[v]',
    '-map', '2:s:0',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:s', 'mov_text',
    outPath,
  ], { windowsHide: true })
  return outPath
}

/**
 * Write a 4-second 640x480 MP4 simulating a subtle UI dialog appearing at t=2.0s (~12.5% screen area):
 * below the default 0.30 scene threshold, above the 0.05 `ui_change` threshold.
 * @param directory - where the clip is written.
 * @returns the clip's path.
 */
export function makeSubtleUiChangeClip(directory: string): string {
  const outPath = join(directory, 'ui-change.mp4')
  execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'color=white:s=640x480:d=4:r=10',
    '-vf', "drawbox=x=200:y=160:w=240:h=160:color=black@1.0:t=fill:enable='gte(t,2)'",
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    outPath,
  ], { windowsHide: true })
  return outPath
}
