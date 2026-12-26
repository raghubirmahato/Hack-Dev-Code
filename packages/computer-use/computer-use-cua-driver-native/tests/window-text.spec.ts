import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { WINDOWS_PRELUDE, windowsBackend } from '../src/displays.ts'

/** The test opens a window, so on a computer somebody is working at it runs only when a live run was asked for. */
const LIVE = process.platform === 'win32' && (process.env['CI'] !== undefined || process.env['HACKDEV_LIVE_DESKTOP'] === '1')

/** A Windows Forms window with a text of 10,000 characters and a list of 1000 rows scrolled to its end, shown without focus. */
async function testWindow(): Promise<{ child: ChildProcess; handle: number }> {
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms',
    "Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition 'public class Quiet : System.Windows.Forms.Form { protected override bool ShowWithoutActivation { get { return true; } } }'",
    '$form = New-Object Quiet; $form.Text = "HackDev long texts"; $form.Width = 700; $form.Height = 500; $form.ShowInTaskbar = $false',
    "$text = New-Object System.Windows.Forms.RichTextBox; $text.Dock = 'Top'; $text.Height = 150",
    "$text.Text = ('a' * 5000) + 'MIDDLE' + ('b' * 5000) + 'THE END'",
    "$lines = New-Object System.Windows.Forms.TextBox; $lines.Multiline = $true; $lines.Dock = 'Bottom'; $lines.Height = 90",
    '$lines.Text = "first version`r`ntest only`r`n`r`n`r`n`r`nlast`r`n"',
    "$list = New-Object System.Windows.Forms.ListView; $list.Dock = 'Fill'; $list.View = 'Details'; $null = $list.Columns.Add('Name', 300)",
    "for ($i = 0; $i -lt 1000; $i++) { $null = $list.Items.Add('Item ' + $i.ToString('0000')) }",
    '$form.Controls.Add($list); $form.Controls.Add($text); $form.Controls.Add($lines)',
    '$form.Add_Shown({ $list.EnsureVisible(999); [Console]::Out.WriteLine("HANDLE " + $form.Handle.ToInt64()) })',
    '[System.Windows.Forms.Application]::Run($form)',
  ].join('\n')
  const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true })
  const handle = await new Promise<number>((resolve, reject) => {
    let out = ''
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      out += chunk
      const shown = /HANDLE (\d+)/u.exec(out)
      if (shown !== null) resolve(Number(shown[1]))
    })
    child.on('error', reject)
    child.on('exit', () => { reject(new Error('the test window closed before it was shown')) })
  })
  return { child, handle }
}

describe('Windows texts and lists longer than a read', () => {
  it('fetches enough of a document for its end to show', () => {
    expect(WINDOWS_PRELUDE).not.toContain('GetText(2000));')
    expect(WINDOWS_PRELUDE).toContain('all.GetText(TextLimit + 1)')
  })

  it('shows the line breaks of a text, and searches it without them', () => {
    expect(WINDOWS_PRELUDE).toContain('Quote(several ? Lined(text) : value, several ? 2000 : 200)')
    expect(WINDOWS_PRELUDE).toContain('bool several = type == "Edit" || type == "Document";')
    expect(WINDOWS_PRELUDE).toMatch(/ v = Clean\(IsWhole\(e\)/u)
  })

  it('returns a part of the text with what is around it, never half a character', async () => {
    const text = `${'a'.repeat(40)}\r\n${'b'.repeat(17)}\u{1F600}${'c'.repeat(100)}`
    const scripts: string[] = []
    const backend = windowsBackend(async (script) => {
      scripts.push(script)
      const [, start = '0', end = '0'] = /TextOf\(7, 3, (\d+), (\d+)\)/u.exec(script) ?? []
      return `Document "Text editor"\n${String(text.length)}\n${Buffer.from(text.slice(Number(start), Number(end)), 'utf16le').toString('base64')}`
    })
    expect(await backend.elementText?.(7, 3, 40, 20, 10)).toEqual({
      line: 'Document "Text editor"', from: 40, to: 59, total: text.length,
      before: 'a'.repeat(10), text: `\r\n${'b'.repeat(17)}`, after: `\u{1F600}${'c'.repeat(9)}`,
    })
    expect(scripts[0]).toContain('TextOf(7, 3, 30, 70)')
    const longer = windowsBackend(async () => `Document\n-1\n${Buffer.from('abc', 'utf16le').toString('base64')}`)
    expect(await longer.elementText?.(7, 3, 0, 2, 1)).toMatchObject({ text: 'ab', after: 'c', total: undefined })
  })

  it.runIf(LIVE)('reads the end of a long document, any part of it, and the rows in view of a long list', async () => {
    // Own windows that stay behind everything and never take the focus, in a process of their own as a program has it.
    const { child, handle } = await testWindow()
    try {
      const backend = windowsBackend()
      try {
        const read = await backend.readText(handle)
        expect(read).toContain('THE END')
        expect(read).not.toContain('MIDDLE')
        expect(read).toContain('= "first version \u21B5 test only \u21B5x4 last \u21B5"')
        const document = Number(/\[(\d+)\] (?:Document|Edit)\b[^\n]*THE END/u.exec(read)?.[1])
        const part = await backend.elementText?.(handle, document, 4900, 300, 100)
        expect(part?.text).toContain('MIDDLE')
        expect(part?.text).toHaveLength(300)
        expect([part?.from, part?.to, part?.before.length, part?.after.length]).toEqual([4900, 5200, 100, 100])
        // The list stands at its end.
        expect(read).toContain('ListItem "Item 0999"')
        expect(read).toContain('... entries of a long list that are out of view were not read')
        expect(await backend.findElements?.(handle, { name: 'Item 0700' })).toMatch(/^=\[\d+\] ListItem "Item 0700"/u)
      } finally {
        backend.close()
      }
    } finally {
      child.kill()
    }
  }, 90_000)
})
