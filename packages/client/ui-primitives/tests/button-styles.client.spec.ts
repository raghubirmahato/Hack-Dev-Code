/** Shared Button geometry and inset stroke declarations. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = readFileSync(fileURLToPath(new URL('../src/client/Button.module.css', import.meta.url)), 'utf8')

function declarations(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const rule = new RegExp(`\\.${escaped}\\s*\\{([^}]*)\\}`).exec(css)
  if (rule === null) throw new Error(`Button.module.css has no .${selector} rule`)
  return rule[1] ?? ''
}

describe('Button styles', () => {
  it('retains a transparent layout border and paints the DPR-aware stroke inside it', () => {
    const outline = declarations('outline')
    expect(outline).toContain('border: 0.5px solid transparent;')
    expect(outline).toContain('box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px)')
    expect(outline).toContain('var(--dsh-button-outline-color, var(--dsw-alias-border-l3))')
  })

  it('limits the inset stroke to outlined buttons', () => {
    for (const selector of ['button', 'primary', 'ghost:hover:not(:disabled)', 'toolbar']) {
      expect(declarations(selector)).not.toMatch(/box-shadow:[^;]*inset/)
    }
    expect(declarations('outline:hover:not(:disabled)')).not.toContain('box-shadow')
  })

  it('keeps the shared medium and small control heights', () => {
    expect(declarations('md')).toContain('height: 38px;')
    expect(declarations('sm')).toContain('height: 30px;')
  })

  it('draws buttons as pills with a spring press', () => {
    expect(declarations('button')).toContain('border-radius: 999px;')
    expect(declarations('button')).toContain('corner-shape: round;')
    expect(declarations('button')).toContain('var(--ds-ease-spring)')
    expect(declarations('button:active:not(:disabled)')).toContain('transform: scale(0.96);')
  })
})
