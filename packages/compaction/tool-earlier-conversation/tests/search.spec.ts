import { describe, expect, it } from 'vitest'
import type { SessionEvent } from '@hackdevcode/dsh-session'
import { earlierItems, readItem, searchItems } from '../src/search.ts'

const text = (value: string) => [{ type: 'text', text: value }]
const user = (value: string, kind = 'user') => ({ type: 'user/message', surfaceOp: 'append', data: { content: text(value), source: { kind } } })
const call = (id: string, name: string, args: string) => ({
  type: 'assistant/message', surfaceOp: 'append',
  data: { message: { content: [{ type: 'reasoning', text: 'secret thought' }, { type: 'tool-call', id, name, arguments: args }] } },
})
const result = (callId: string, value: string, surfaceOp: unknown = 'append') => ({ type: 'tool/result', surfaceOp, data: { message: { source: { callId }, content: text(value) } } })
const logOf = (...events: object[]) => events.map((event, seq) => ({ ...event, seq })) as unknown as SessionEvent[]

const long = `${'line of a log\n'.repeat(2_000)}error E4711: disk full on /data\n${'line of a log\n'.repeat(2_000)}`
const log = logOf(
  user('Use port 8443 for the shop.'),
  { type: 'turn/start', data: {} },
  call('a', 'bash', '{"command":"tail app.log"}'),
  result('a', long),
  result('a', 'line of a log\n[... tool result middle pruned ...]', { op: 'replace', startSeq: 3, endSeq: 3 }),
  user('summary with E4711', 'compact-checkpoint'),
  call('b', 'earlier_conversation', '{"query":"E4711"}'),
  result('b', 'an older lookup of E4711'),
  user('The shop is closed on Saturday.'),
)

describe('looking up the earlier conversation', () => {
  const items = earlierItems(log)

  it('holds what was said and done in its first form', () => {
    expect(items.map(({ seq, who }) => `${String(seq)} ${who}`)).toEqual(['0 person', '2 you', '3 tool result', '8 person'])
    expect(JSON.stringify(items)).not.toContain('secret thought')
  })

  it('finds the exact line in a long result, and reads on from there', () => {
    const found = searchItems(items, 'E4711 /DATA')
    expect(found).toContain('1 of 1 items')
    expect(found).toContain('error E4711: disk full on /data')
    expect(found.length).toBeLessThan(900)
    const page = readItem(items, 3, 0)
    expect(page).toContain('[go on with "from": 12000]')
    expect(readItem(items, 3, 24_000)).toContain('E4711')
    expect(readItem(items, 3, 9_999_999)).toContain('ends at character')
  })

  it('reads arguments as they were meant, leaves out programs that look things up, and pages through many items', () => {
    const more = earlierItems(logOf(
      call('p', 'read', JSON.stringify({ file_path: 'C:\\work\\menu.ts', edits: [{ new_string: 'say "hello"\nagain' }], limit: 5 })),
      call('q', 'run_code', '{"code":"await tools.earlier_conversation({query:1})"}'),
      result('q', 'menu printed again'),
      call('r', 'bash', 'not json menu'),
    ))
    expect(more.map(({ seq }) => seq)).toEqual([0, 3])
    expect(searchItems(more, '"C:\\work\\menu.ts"')).toContain('[item 0')
    expect(searchItems(more, '"say "')).toContain('say "hello"\nagain')
    const many = earlierItems(logOf(...Array.from({ length: 11 }, (_, n) => user(`note ${String(n)} on the menu`))))
    expect(searchItems(many, 'menu')).toContain('see the next ones with "skip": 8')
    expect(searchItems(many, 'menu', 8)).toContain('3 of 11 items')
    expect(searchItems(many, 'menu', 11)).toBe('There are only 11 items.')
    const emoji = earlierItems(logOf(user(`a${'\u{1F600}'.repeat(9_000)}`)))
    expect(readItem(emoji, 0, 0).isWellFormed()).toBe(true)
  })

  it('puts items with more and rarer words first, and says what is nowhere', () => {
    expect(searchItems(items, 'shop saturday nowhere-word')).toMatch(/Found nowhere: "nowhere-word"/u)
    expect(searchItems(items, '"closed on"')).toContain('[item 8, person')
    expect(searchItems(items, '"closed on"')).not.toContain('[item 0')
    expect(searchItems(items, 'zebra')).toContain('Nothing that is out of your view holds "zebra"')
    expect(readItem(items, 1, 0)).toContain('There is no item 1')
  })
})
