/** Test clips generated with FFmpeg, and whether FFmpeg is installed. */
import { execFileSync, spawnSync } from 'node:child_process'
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
