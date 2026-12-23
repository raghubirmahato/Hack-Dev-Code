import { describe, expect, it } from 'vitest'
import { alike, Meaning } from '../src/meaning.ts'
import { KnowledgeStore } from '../src/store.ts'
import { passagesOf } from '../src/text.ts'

const table = await Meaning.load()
const direction = (text: string): Int8Array => table.direction(text) ?? new Int8Array(table.size)
const near = (a: string, b: string): number => alike(direction(a), direction(b))

describe('meaning', () => {
  it.each([
    ['car', 'automobile', 'banana'],
    ['stop a loop early', 'terminate the iteration', 'bake a cake'],
    ['remove repeated items', 'eliminate duplicate entries', 'open the window'],
  ])('puts "%s" nearer to "%s" than to "%s"', (text, same, other) => {
    expect(near(text, same)).toBeGreaterThan(near(text, other) + 0.15)
    expect(near(text, text)).toBeCloseTo(1, 1)
  })

  it('knows no direction for nothing', () => {
    expect(table.direction('')).toBeUndefined()
    expect(table.direction('   ')).toBeUndefined()
  })
})

describe('recall by meaning', () => {
  const sections = [
    { heading: 'Vehicles', locator: 'page 1', text: 'The automobile must be refuelled before a long journey. Its tank holds forty litres.' },
    { heading: 'Kitchen', locator: 'page 2', text: 'The oven is heated for ten minutes. Bread needs a hot stone and some steam.' },
    { heading: 'Garden', locator: 'page 3', text: 'Roses are pruned in March. Cut each stem above an outward facing bud.' },
  ]

  it('finds a passage that shares no word with the question', async () => {
    const store = new KnowledgeStore(':memory:')
    await store.add({ id: 'a', kind: 'text', title: 'House book', location: 'x' }, passagesOf(sections))
    const [first] = await store.recall('car petrol trip', 3)
    expect(first?.heading).toBe('Vehicles')
    expect(first?.shared).toBe(0)
    store.close()
  })

  it('brings back nothing for what has nothing to do with it', async () => {
    const store = new KnowledgeStore(':memory:')
    await store.add({ id: 'a', kind: 'text', title: 'House book', location: 'x' }, passagesOf(sections))
    expect(await store.recall('quantum chromodynamics lagrangian', 3)).toEqual([])
    store.close()
  })
})
