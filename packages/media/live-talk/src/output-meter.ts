/**
 * Windows speaker output level, sampled every 100 ms while Live talk is on, so Live talk can tell speech in the room
 * from music or video the computer is playing.
 */
import { spawn, type ChildProcess } from 'node:child_process'

/** One output level sample. */
interface Sample {
  /** Milliseconds since the epoch. */
  readonly at: number
  /** Peak level from 0 to 1. */
  readonly peak: number
}

/** How long samples are kept. */
const KEEP_MS = 60_000

/**
 * PowerShell that reads the default playback device's peak level through Core Audio and prints it every 100 ms. The
 * meter is opened again after an error, which also follows a change of the default device.
 */
const METER_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace HackDevAudio {
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorCom {}
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
interface IMMDeviceEnumerator { int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint); }
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("D666063F-1587-4E43-81F1-B948E807363F")]
interface IMMDevice { int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface); }
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064")]
interface IAudioMeterInformation { int GetPeakValue(out float peak); }
public static class Meter {
  static IAudioMeterInformation meter;
  public static float Peak() {
    if (meter == null) {
      IMMDeviceEnumerator en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
      IMMDevice dev; Marshal.ThrowExceptionForHR(en.GetDefaultAudioEndpoint(0, 1, out dev));
      Guid iid = typeof(IAudioMeterInformation).GUID; object o;
      Marshal.ThrowExceptionForHR(dev.Activate(ref iid, 23, IntPtr.Zero, out o));
      meter = (IAudioMeterInformation)o;
    }
    float p; Marshal.ThrowExceptionForHR(meter.GetPeakValue(out p)); return p;
  }
  public static void Reset() { meter = null; }
}
}
'@
$n = 0
while ($true) {
  try { $p = [HackDevAudio.Meter]::Peak() } catch { [HackDevAudio.Meter]::Reset(); $p = -1 }
  $n++
  if ($n % 300 -eq 0) { [HackDevAudio.Meter]::Reset() }
  [Console]::Out.WriteLine([string]::Format([Globalization.CultureInfo]::InvariantCulture, '{0:F3}', $p))
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds 100
}
`

/** Starts the meter process; replaceable in tests. */
export type MeterSpawner = () => ChildProcess

/** Spawn the PowerShell meter, hidden. */
function spawnMeter(): ChildProcess {
  const encoded = Buffer.from(METER_SCRIPT, 'utf16le').toString('base64')
  return spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

/** Share of a span that has to be loud for its level to count as sustained. */
const SUSTAINED_SHARE = 0.35

/** Samples the computer's speaker output while at least one user holds it. */
export class OutputMeter {
  private child: ChildProcess | undefined
  private readonly samples: Sample[] = []
  private buffered = ''

  /**
   * @param platform - the operating system; the meter runs only on Windows.
   * @param spawner - starts the meter process.
   * @param now - the clock.
   */
  constructor(
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly spawner: MeterSpawner = spawnMeter,
    private readonly now: () => number = Date.now,
  ) {}

  /** Whether output levels can be read here. */
  get available(): boolean {
    return this.platform === 'win32'
  }

  /** Start sampling; a running meter is kept. */
  start(): void {
    if (!this.available || this.child !== undefined) return
    const child = this.spawner()
    this.child = child
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => { this.read(chunk) })
    // A meter that fails to start or exits leaves Live talk without media detection; it never stops Live talk.
    child.on('error', () => { if (this.child === child) this.child = undefined })
    child.on('exit', () => { if (this.child === child) this.child = undefined })
  }

  /** Stop sampling and forget the samples. */
  stop(): void {
    const child = this.child
    this.child = undefined
    this.samples.length = 0
    this.buffered = ''
    if (child !== undefined && child.exitCode === null) child.kill()
  }

  /**
   * Record meter output lines.
   * @param chunk - text from the meter process.
   */
  read(chunk: string): void {
    this.buffered += chunk
    const lines = this.buffered.split(/\r?\n/u)
    this.buffered = lines.pop() ?? ''
    const at = this.now()
    for (const line of lines) {
      const peak = Number(line.trim())
      if (line.trim() === '' || !Number.isFinite(peak) || peak < 0) continue
      this.samples.push({ at, peak })
    }
    while (this.samples.length > 0 && at - (this.samples[0]?.at ?? at) > KEEP_MS) this.samples.shift()
  }

  /**
   * The loudest output between two moments.
   * @param from - start, in milliseconds since the epoch.
   * @param to - end, in milliseconds since the epoch.
   * @returns the peak from 0 to 1, or undefined when no sample covers the span.
   */
  peak(from: number, to: number): number | undefined {
    let loudest: number | undefined
    for (const sample of this.samples) {
      if (sample.at < from || sample.at > to) continue
      loudest = Math.max(loudest ?? 0, sample.peak)
    }
    return loudest
  }

  /**
   * The level the output kept up between two moments: louder than this for about a third of the time. A notification
   * sound during a sentence leaves it low, while music and video raise it.
   * @param from - start, in milliseconds since the epoch.
   * @param to - end, in milliseconds since the epoch.
   * @returns the level from 0 to 1, or undefined when no sample covers the span.
   */
  sustained(from: number, to: number): number | undefined {
    const levels = this.samples.filter(sample => sample.at >= from && sample.at <= to).map(sample => sample.peak)
    return levels.sort((left, right) => right - left)[Math.floor(levels.length * SUSTAINED_SHARE)]
  }
}
