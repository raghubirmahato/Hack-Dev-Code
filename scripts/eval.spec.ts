import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TASK_SETS } from './eval.ts'
import { readLedgerMetrics, runTask, sumUsage, type RunOptions } from './eval/runner.ts'
import { renderSummary, summarize } from './eval/scorecard.ts'
import { prepareSubmission } from './eval/swesweep.ts'
import { codingBasic } from './eval/tasks/coding-basic.ts'
import { codingHard } from './eval/tasks/coding-hard.ts'
import { localModel } from './eval/tasks/local-model.ts'
import type { EvalResult } from './eval/types.ts'

/** A reference solution for each `coding-basic` task, proving every task can pass. */
const SOLUTIONS: Record<string, Record<string, string>> = {
  'fix-add': { 'add.js': 'function add(a, b) {\n  return a + b\n}\nmodule.exports = { add }\n' },
  'pagination-off-by-one': {
    'paginate.js': 'function paginate(items, page, size) {\n  const start = (page - 1) * size\n  return items.slice(start, start + size)\n}\nfunction pageCount(count, size) {\n  return Math.ceil(count / size)\n}\nmodule.exports = { paginate, pageCount }\n',
  },
  'implement-slugify': {
    'slugify.js': "function slugify(title) {\n  return title.normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')\n}\nmodule.exports = { slugify }\n",
  },
  'rename-across-files': {
    'lib/money.js': 'function dollarsToCents(amount) {\n  return Math.round(amount * 100)\n}\nmodule.exports = { dollarsToCents }\n',
    'lib/cart.js': "const { dollarsToCents } = require('./money.js')\n\nfunction total(prices) {\n  return prices.reduce((sum, price) => sum + dollarsToCents(price), 0)\n}\nmodule.exports = { total }\n",
    'index.js': "const { total } = require('./lib/cart.js')\nconst { dollarsToCents } = require('./lib/money.js')\nconsole.log(total([1.1, 2.2]), dollarsToCents(0.5))\n",
  },
  'cli-flag': {
    'greet.js': "const args = process.argv.slice(2)\nconst shout = args.includes('--shout')\nconst name = args.find(arg => arg !== '--shout') ?? 'world'\nconst text = `Hello, ${name}!`\nconsole.log(shout ? text.toUpperCase() : text)\n",
  },
}

/** Reference solutions for every `coding-hard` task. */
const HARD_SOLUTIONS: Record<string, Record<string, string>> = {
  'multi-file-currency-refactor': {
    'lib/money.js': [
      'function money(cents, currency) {',
      "  if (!Number.isInteger(cents)) throw new TypeError('cents must be an integer')",
      "  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) throw new TypeError('invalid currency')",
      '  return { cents, currency }',
      '}',
      'function add(a, b) {',
      '  if (a.currency !== b.currency) throw new Error(`currency mismatch: ${a.currency} vs ${b.currency}`)',
      '  return money(a.cents + b.cents, a.currency)',
      '}',
      'function format(m) {',
      '  return `${m.currency} ${(m.cents / 100).toFixed(2)}`',
      '}',
      'module.exports = { money, add, format }',
      '',
    ].join('\n'),
    'lib/ledger.js': [
      "const { money, add } = require('./money.js')",
      'function sumEntries(entries, currency) {',
      '  return entries.reduce((acc, item) => add(acc, item.amount), money(0, currency))',
      '}',
      'module.exports = { sumEntries }',
      '',
    ].join('\n'),
    'lib/invoice.js': [
      "const { sumEntries } = require('./ledger.js')",
      "const { format } = require('./money.js')",
      'function renderInvoice(entries, currency) {',
      '  return `Total: ${format(sumEntries(entries, currency))}`',
      '}',
      'module.exports = { renderInvoice }',
      '',
    ].join('\n'),
  },
  'cross-module-cache-invalidation': {
    'lib/store.js': [
      'class RecordStore {',
      '  constructor() {',
      '    this.rows = new Map()',
      '    this.listeners = new Set()',
      '  }',
      '  onChange(fn) {',
      '    this.listeners.add(fn)',
      '    return () => this.listeners.delete(fn)',
      '  }',
      '  set(id, record) {',
      '    this.rows.set(id, structuredClone(record))',
      '    for (const fn of this.listeners) fn(id)',
      '  }',
      '  get(id) {',
      '    const row = this.rows.get(id)',
      '    return row === undefined ? undefined : structuredClone(row)',
      '  }',
      '  delete(id) {',
      '    const removed = this.rows.delete(id)',
      '    if (removed) for (const fn of this.listeners) fn(id)',
      '    return removed',
      '  }',
      '}',
      'module.exports = { RecordStore }',
      '',
    ].join('\n'),
    'lib/cache.js': [
      'class TaggedCache {',
      '  constructor(store) {',
      '    this.store = store',
      '    this.entries = new Map()',
      '    store.onChange(id => this.entries.delete(id))',
      '  }',
      '  read(id) {',
      '    if (this.entries.has(id)) return structuredClone(this.entries.get(id))',
      '    const row = this.store.get(id)',
      '    if (row !== undefined) this.entries.set(id, structuredClone(row))',
      '    return row === undefined ? undefined : structuredClone(row)',
      '  }',
      '}',
      'module.exports = { TaggedCache }',
      '',
    ].join('\n'),
  },
  'failing-scheduler-suite': {
    'lib/graph.js': [
      'function hasCycle(nodes) {',
      '  const depsById = new Map(nodes.map(n => [n.id, n.deps || []]))',
      '  const state = new Map()',
      '  const visit = (id) => {',
      '    const cur = state.get(id) || 0',
      '    if (cur === 1) return true',
      '    if (cur === 2) return false',
      '    state.set(id, 1)',
      '    for (const dep of depsById.get(id) || []) if (visit(dep)) return true',
      '    state.set(id, 2)',
      '    return false',
      '  }',
      '  for (const n of nodes) if (visit(n.id)) return true',
      '  return false',
      '}',
      'module.exports = { hasCycle }',
      '',
    ].join('\n'),
    'lib/scheduler.js': [
      "const { hasCycle } = require('./graph.js')",
      'function planOrder(tasks, cancelled = new Set()) {',
      "  if (hasCycle(tasks)) throw new Error('dependency cycle detected')",
      '  const skipped = new Set(cancelled)',
      '  let changed = true',
      '  while (changed) {',
      '    changed = false',
      '    for (const t of tasks) {',
      '      if (skipped.has(t.id)) continue',
      '      if ((t.deps || []).some(d => skipped.has(d))) { skipped.add(t.id); changed = true }',
      '    }',
      '  }',
      '  const active = tasks.filter(t => !skipped.has(t.id))',
      '  const done = new Set()',
      '  const order = []',
      '  while (order.length < active.length) {',
      '    const ready = active.filter(t => !done.has(t.id) && (t.deps || []).every(d => done.has(d)))',
      '    ready.sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0) || a.id.localeCompare(b.id))',
      '    const next = ready[0]',
      '    done.add(next.id)',
      '    order.push(next.id)',
      '  }',
      '  return order',
      '}',
      'module.exports = { planOrder }',
      '',
    ].join('\n'),
  },
  'mini-template-feature-with-tests': {
    'lib/escape.js': [
      'function escapeHtml(value) {',
      "  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\"/g, '&quot;').replace(/'/g, '&#39;')",
      '}',
      'module.exports = { escapeHtml }',
      '',
    ].join('\n'),
    'lib/template.js': [
      "const { escapeHtml } = require('./escape.js')",
      'function render(template, data) {',
      '  let out = template.replace(/\\{\\{#each\\s+(\\w+)\\}\\}([\\s\\S]*?)\\{\\{\\/each\\}\\}/g, (_, key, body) => {',
      '    const list = Array.isArray(data[key]) ? data[key] : []',
      "    return list.map(item => render(body, typeof item === 'object' && item !== null ? { ...data, ...item, this: item } : { ...data, this: item })).join('')",
      '  })',
      '  out = out.replace(/\\{\\{#if\\s+(\\w+)\\}\\}([\\s\\S]*?)(?:\\{\\{else\\}\\}([\\s\\S]*?))?\\{\\{\\/if\\}\\}/g, (_, key, t, f = \'\') => {',
      '    return render(data[key] ? t : f, data)',
      '  })',
      '  out = out.replace(/\\{\\{\\{\\s*([\\w.]+)\\s*\\}\\}\\}/g, (_, key) => String(data[key] ?? \'\'))',
      '  out = out.replace(/\\{\\{\\s*([\\w.]+)\\s*\\}\\}/g, (_, key) => escapeHtml(data[key] ?? \'\'))',
      '  return out',
      '}',
      'module.exports = { render }',
      '',
    ].join('\n'),
    'template.spec.js': [
      "const assert = require('node:assert')",
      "const { render } = require('./lib/template.js')",
      "assert.strictEqual(render('Hi {{name}}', { name: 'Ada' }), 'Hi Ada')",
      "assert.strictEqual(render('{{#if ok}}Y{{else}}N{{/if}}', { ok: true }), 'Y')",
      "assert.strictEqual(render('{{#each xs}}{{this}},{{/each}}', { xs: [1, 2] }), '1,2,')",
      '',
    ].join('\n'),
  },
  'event-bus-async-ordering': {
    'lib/matcher.js': [
      'function matchesPattern(pattern, topic) {',
      "  const p = pattern.split('.')",
      "  const t = topic.split('.')",
      '  let i = 0',
      '  while (i < p.length) {',
      "    if (p[i] === '**') return i < t.length",
      '    if (i >= t.length) return false',
      "    if (p[i] !== '*' && p[i] !== t[i]) return false",
      '    i += 1',
      '  }',
      '  return i === t.length',
      '}',
      'module.exports = { matchesPattern }',
      '',
    ].join('\n'),
    'lib/bus.js': [
      "const { matchesPattern } = require('./matcher.js')",
      'class EventBus {',
      '  constructor() {',
      '    this.subs = []',
      '  }',
      '  on(pattern, fn) {',
      '    const sub = { pattern, fn }',
      '    this.subs.push(sub)',
      '    return () => {',
      '      const idx = this.subs.indexOf(sub)',
      '      if (idx >= 0) this.subs.splice(idx, 1)',
      '    }',
      '  }',
      '  once(pattern, fn) {',
      '    const off = this.on(pattern, async (payload, topic) => {',
      '      off()',
      '      await fn(payload, topic)',
      '    })',
      '    return off',
      '  }',
      '  async emit(topic, payload) {',
      '    for (const sub of [...this.subs]) {',
      '      if (matchesPattern(sub.pattern, topic)) await sub.fn(payload, topic)',
      '    }',
      '  }',
      '}',
      'module.exports = { EventBus }',
      '',
    ].join('\n'),
  },
  'config-merger-refactor': {
    'lib/env.js': [
      'function coerce(v) {',
      "  if (v === 'true') return true",
      "  if (v === 'false') return false",
      '  if (/^-?\\d+(?:\\.\\d+)?$/.test(v)) return Number(v)',
      '  return v',
      '}',
      'function parseEnv(env, prefix) {',
      '  const out = {}',
      '  for (const [k, v] of Object.entries(env)) {',
      '    if (!k.startsWith(prefix)) continue',
      "    const parts = k.slice(prefix.length).toLowerCase().split('__')",
      '    let cur = out',
      '    for (let i = 0; i < parts.length - 1; i++) {',
      '      cur[parts[i]] = cur[parts[i]] || {}',
      '      cur = cur[parts[i]]',
      '    }',
      '    cur[parts[parts.length - 1]] = coerce(String(v))',
      '  }',
      '  return out',
      '}',
      'module.exports = { parseEnv }',
      '',
    ].join('\n'),
    'lib/merge.js': [
      "const isObj = v => typeof v === 'object' && v !== null && !Array.isArray(v)",
      'function deepMerge(target, source) {',
      '  const out = {}',
      '  for (const [k, v] of Object.entries(target)) out[k] = Array.isArray(v) ? structuredClone(v) : isObj(v) ? deepMerge({}, v) : v',
      '  for (const [k, v] of Object.entries(source)) {',
      '    if (Array.isArray(v)) out[k] = structuredClone(v)',
      '    else if (isObj(v) && isObj(out[k])) out[k] = deepMerge(out[k], v)',
      '    else if (isObj(v)) out[k] = deepMerge({}, v)',
      '    else out[k] = v',
      '  }',
      '  return out',
      '}',
      'module.exports = { deepMerge }',
      '',
    ].join('\n'),
    'lib/config.js': [
      "const { parseEnv } = require('./env.js')",
      "const { deepMerge } = require('./merge.js')",
      'function freezeDeep(obj) {',
      "  if (typeof obj !== 'object' || obj === null) return obj",
      '  for (const v of Object.values(obj)) freezeDeep(v)',
      '  return Object.freeze(obj)',
      '}',
      'function loadConfig(defaults, overrides, env = {}) {',
      "  return freezeDeep(deepMerge(deepMerge(defaults, overrides), parseEnv(env, 'APP_')))",
      '}',
      'module.exports = { loadConfig }',
      '',
    ].join('\n'),
  },
  'rate-limiter-sliding-window': {
    'lib/limiter.js': [
      'class SlidingWindowLimiter {',
      '  constructor({ limit, windowMs, now = Date.now }) {',
      '    this.limit = limit',
      '    this.windowMs = windowMs',
      '    this.now = now',
      '    this.buckets = new Map()',
      '  }',
      '  check(key) {',
      '    const t = this.now()',
      '    const cutoff = t - this.windowMs',
      '    const hits = (this.buckets.get(key) || []).filter(ts => ts > cutoff)',
      '    if (hits.length >= this.limit) {',
      '      this.buckets.set(key, hits)',
      '      return { allowed: false, remaining: 0, retryAfterMs: hits[0] + this.windowMs - t }',
      '    }',
      '    hits.push(t)',
      '    this.buckets.set(key, hits)',
      '    return { allowed: true, remaining: this.limit - hits.length, retryAfterMs: 0 }',
      '  }',
      '}',
      'module.exports = { SlidingWindowLimiter }',
      '',
    ].join('\n'),
    'lib/middleware.js': [
      'function createRateLimitMiddleware(limiter) {',
      '  return (req, res, next) => {',
      "    const result = limiter.check(req.ip || 'anonymous')",
      '    if (result.allowed) return next()',
      "    res.setHeader('Retry-After', Math.max(1, Math.ceil(result.retryAfterMs / 1000)))",
      "    res.status(429).json({ error: 'Too many requests' })",
      '  }',
      '}',
      'module.exports = { createRateLimitMiddleware }',
      '',
    ].join('\n'),
  },
  'query-parser-and-filter': {
    'lib/parser.js': [
      'function parseQuery(text) {',
      '  const clauses = []',
      '  const re = /(-?)(\\w+)(>=|<=|>|<|:)(?:"([^"]*)"|(\\S+))|(\\S+)/g',
      '  for (const m of text.matchAll(re)) {',
      '    if (m[6] !== undefined) clauses.push({ kind: \'text\', value: m[6].toLowerCase() })',
      '    else clauses.push({ kind: \'field\', negate: m[1] === \'-\', field: m[2], op: m[3], value: m[4] ?? m[5] })',
      '  }',
      '  return clauses',
      '}',
      'module.exports = { parseQuery }',
      '',
    ].join('\n'),
    'lib/filter.js': [
      "const { parseQuery } = require('./parser.js')",
      'function matchClause(item, c) {',
      "  if (c.kind === 'text') return String(item.title || '').toLowerCase().includes(c.value)",
      '  const actual = item[c.field]',
      '  let hit = false',
      "  if (c.op === ':') hit = String(actual).toLowerCase() === String(c.value).toLowerCase()",
      "  else if (c.op === '>') hit = Number(actual) > Number(c.value)",
      "  else if (c.op === '>=') hit = Number(actual) >= Number(c.value)",
      "  else if (c.op === '<') hit = Number(actual) < Number(c.value)",
      "  else if (c.op === '<=') hit = Number(actual) <= Number(c.value)",
      '  return c.negate ? !hit : hit',
      '}',
      'function filterItems(items, query) {',
      '  const clauses = parseQuery(query)',
      '  return items.filter(item => clauses.every(c => matchClause(item, c)))',
      '}',
      'module.exports = { filterItems }',
      '',
    ].join('\n'),
  },
}

/** Reference solutions for every `local-model` task. */
const LOCAL_SOLUTIONS: Record<string, Record<string, string>> = {
  'clamp-number': { 'clamp.js': 'function clamp(value, min, max) {\n  return Math.min(max, Math.max(min, value))\n}\nmodule.exports = { clamp }\n' },
  'reverse-words': { 'words.js': "function reverseWords(sentence) {\n  return sentence.trim().split(/\\s+/).filter(Boolean).reverse().join(' ')\n}\nmodule.exports = { reverseWords }\n" },
  'count-vowels': { 'vowels.js': "function countVowels(text) {\n  return [...text.toLowerCase()].filter(ch => 'aeiou'.includes(ch)).length\n}\nmodule.exports = { countVowels }\n" },
  'unique-sorted': { 'unique.js': 'function uniqueSorted(nums) {\n  return [...new Set(nums)].sort((a, b) => a - b)\n}\nmodule.exports = { uniqueSorted }\n' },
  'parse-kv': { 'kv.js': "function parseKeyValue(line) {\n  const idx = line.indexOf('=')\n  if (idx === -1) return null\n  return { key: line.slice(0, idx).trim(), value: line.slice(idx + 1).trim() }\n}\nmodule.exports = { parseKeyValue }\n" },
}

/** A stand-in for the CLI: writes the files in FAKE_FILES into its working directory and prints `--json` events. */
const FAKE_CLI = `
const { mkdirSync, writeFileSync } = require('node:fs')
const { dirname, join } = require('node:path')
for (const [path, content] of Object.entries(JSON.parse(process.env.FAKE_FILES || '{}'))) {
  const target = join(process.cwd(), ...path.split('/'))
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content)
}
if (process.env.FAKE_LEDGER) {
  const ledgerTarget = join(process.env.HACKDEVCODE_HOME, 'usage', 'llm-usage.json')
  mkdirSync(dirname(ledgerTarget), { recursive: true })
  writeFileSync(ledgerTarget, process.env.FAKE_LEDGER)
}
const line = event => process.stdout.write(JSON.stringify(event) + '\\n')
line({ type: 'session', sessionId: 'fake', cwd: process.cwd() })
line({ type: 'status', phase: 'step_end', turn: 1, step: 1, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 60 } })
line({ type: 'status', phase: 'step_end', turn: 1, step: 2, usage: { inputTokens: 50, outputTokens: 5 } })
const failure = process.env.FAKE_ERROR ? { kind: 'error', error: { message: process.env.FAKE_ERROR, code: 'PI_AI_ERROR' } } : null
line({ type: 'final', sessionId: 'fake', reason: failure, text: process.argv.at(-1) })
process.exit(Number(process.env.FAKE_EXIT || 0))
`

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 3 })
})

async function scratch(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'hackdev-eval-spec-'))
  roots.push(root)
  return root
}

async function options(files: Record<string, string>, exit = 0, error = '', ledger?: object): Promise<RunOptions> {
  const root = await scratch()
  const cli = join(root, 'fake-cli.cjs')
  await writeFile(cli, FAKE_CLI)
  return {
    cli: [process.execPath, cli],
    patches: [],
    scratch: join(root, 'runs'),
    timeoutMs: 30_000,
    env: {
      FAKE_FILES: JSON.stringify(files),
      FAKE_EXIT: String(exit),
      FAKE_ERROR: error,
      ...ledger === undefined ? {} : { FAKE_LEDGER: JSON.stringify(ledger) },
    },
  }
}

async function writeFixtureFiles(dir: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const target = join(dir, ...path.split('/'))
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, content)
  }
}

describe('coding-basic tasks', () => {
  for (const task of codingBasic) {
    it(`${task.id}: fails before the fix and passes with the reference solution`, async () => {
      const dir = await scratch()
      const check = () => spawnSync(process.execPath, task.check.slice(1), { cwd: dir, encoding: 'utf8' })
      await writeFixtureFiles(dir, task.files)
      expect(check().status).not.toBe(0)
      const solution = SOLUTIONS[task.id]
      expect(solution, `no reference solution for ${task.id}`).toBeDefined()
      await writeFixtureFiles(dir, solution!)
      const after = check()
      expect(after.status, after.stderr).toBe(0)
    })
  }

  it('has unique ids and protects the files its check reads', () => {
    expect(new Set(codingBasic.map(task => task.id)).size).toBe(codingBasic.length)
    for (const task of codingBasic) expect(task.protectedFiles).toContain(task.check.at(-1))
  })
})

describe('coding-hard and local-model task sets', () => {
  it('registers coding-hard (>= 8 tasks) and local-model (5 tasks) in TASK_SETS', () => {
    expect(TASK_SETS['coding-hard']?.length).toBeGreaterThanOrEqual(8)
    expect(TASK_SETS['local-model']?.length).toBe(5)
    expect(new Set(codingHard.map(task => task.id)).size).toBe(codingHard.length)
    expect(new Set(localModel.map(task => task.id)).size).toBe(localModel.length)
    for (const task of [...codingHard, ...localModel]) {
      expect(task.protectedFiles).toContain(task.check.at(-1))
    }
  })

  for (const [setName, tasks, solutions] of [
    ['coding-hard', codingHard, HARD_SOLUTIONS],
    ['local-model', localModel, LOCAL_SOLUTIONS],
  ] as const) {
    for (const task of tasks) {
      it(`${setName}/${task.id}: fails before fix and passes with reference solution`, async () => {
        const dir = await scratch()
        const check = () => spawnSync(process.execPath, task.check.slice(1), { cwd: dir, encoding: 'utf8' })
        await writeFixtureFiles(dir, task.files)
        expect(check().status).not.toBe(0)
        const solution = solutions[task.id]
        expect(solution, `no reference solution for ${task.id}`).toBeDefined()
        await writeFixtureFiles(dir, solution!)
        const after = check()
        expect(after.status, after.stderr).toBe(0)
      })
    }
  }
})

describe('runTask', () => {
  const task = codingBasic.find(entry => entry.id === 'fix-add')!

  it('passes a fixed workspace and sums the usage the run reported', async () => {
    const result = await runTask(task, 'single', await options(SOLUTIONS['fix-add']!))
    expect(result).toMatchObject({ task: 'fix-add', mode: 'single', passed: true, reason: 'passed', agentExit: 0 })
    expect(result.usage).toEqual({ inputTokens: 150, outputTokens: 25, cacheReadTokens: 60, steps: 2, unreportedSteps: 0 })
  })

  it('fails an agent that edits the protected test, even though the check then passes', async () => {
    const result = await runTask(task, 'single', await options({ 'add.test.js': "console.log('PASS')\n" }))
    expect(result.passed).toBe(false)
    expect(result.reason).toBe('changed the protected file add.test.js')
  })

  it('fails a run that leaves the bug, saying the check still fails', async () => {
    const result = await runTask(task, 'hackdev', await options({}))
    expect(result.passed).toBe(false)
    expect(result.reason).toMatch(/^the check still fails/)
  })

  it('reports the error a failed run ended with, not the untouched check', async () => {
    const result = await runTask(task, 'single', await options({}, 1, 'No API key for provider: local'))
    expect(result).toMatchObject({ passed: false, agentExit: 1, reason: 'the agent exited with 1: PI_AI_ERROR: No API key for provider: local' })
  })

  it('reports a fixture that already passes as broken instead of passing it', async () => {
    const broken = { ...task, files: { ...task.files, ...SOLUTIONS['fix-add'] } }
    const result = await runTask(broken, 'single', await options({}))
    expect(result).toMatchObject({ passed: false, reason: 'broken fixture: the check passes before the agent runs' })
  })

  it('records costUsd from the run ledger when priced and omits it when unpriced', async () => {
    const priced = await runTask(task, 'single', await options(SOLUTIONS['fix-add']!, 0, '', {
      version: 1,
      days: { '2026-12-06': { 'acme/pro': { requests: 2, pricedRequests: 2, costNanoUsd: 12_500_000 } } },
      archived: {},
    }))
    expect(priced.costUsd).toBe(0.0125)

    const unpriced = await runTask(task, 'single', await options(SOLUTIONS['fix-add']!, 0, '', {
      version: 1,
      days: { '2026-12-06': { 'ollama/local': { requests: 2, pricedRequests: 0, costNanoUsd: 0 } } },
      archived: {},
    }))
    expect(unpriced.costUsd).toBeUndefined()
  })

  it('records member tokens for hackdev and swarm runs from the isolated usage ledger', async () => {
    const hardTask = codingHard[0]!
    const ledger = {
      version: 1,
      days: { '2026-12-06': { 'acme/pro': { requests: 4, pricedRequests: 4, costNanoUsd: 25_000_000 } } },
      archived: {},
      sessions: {
        fake: {
          updatedAt: 1,
          routes: { 'acme/pro': { inputTokens: 150, outputTokens: 25, cacheReadTokens: 60 } },
        },
        'member-1': {
          parentSessionId: 'fake',
          updatedAt: 2,
          routes: { 'acme/pro': { inputTokens: 400, outputTokens: 90, cacheReadTokens: 100 } },
        },
        'member-2': {
          parentSessionId: 'fake',
          updatedAt: 3,
          routes: { 'acme/pro': { inputTokens: 600, outputTokens: 110, cacheReadTokens: 50 } },
        },
      },
    }
    const hackdevRun = await runTask(
      hardTask, 'hackdev', await options(HARD_SOLUTIONS[hardTask.id]!, 0, '', ledger),
    )
    expect(hackdevRun.passed).toBe(true)
    expect(hackdevRun.memberUsage).toEqual({
      inputTokens: 1000, outputTokens: 200, cacheReadTokens: 150, sessions: 2,
    })

    const swarmRun = await runTask(
      localModel[0]!, 'swarm', await options(LOCAL_SOLUTIONS[localModel[0]!.id]!, 0, '', ledger),
    )
    expect(swarmRun.passed).toBe(true)
    expect(swarmRun.memberUsage).toEqual({
      inputTokens: 1000, outputTokens: 200, cacheReadTokens: 150, sessions: 2,
    })

    const summary = summarize([hackdevRun, swarmRun])
    expect(summary[0]?.memberInputTokens).toBe(1000)
    expect(summary[0]?.memberOutputTokens).toBe(200)
    expect(summary[1]?.memberInputTokens).toBe(1000)
    expect(summary[1]?.memberOutputTokens).toBe(200)
    const table = renderSummary(summary)
    expect(table).toContain('member in/out')
    expect(table).toContain('1000/200')
  })
})

describe('usage and summary', () => {
  it('counts steps without usage separately and skips lines that are not events', () => {
    const stream = ['noise', '{"type":"status","phase":"step_end"}', '{"type":"status","phase":"step_end","usage":{"inputTokens":7,"outputTokens":3}}', '{bad json'].join('\n')
    expect(sumUsage(stream)).toEqual({ inputTokens: 7, outputTokens: 3, cacheReadTokens: 0, steps: 1, unreportedSteps: 1 })
  })

  it('summarizes each mode and renders a table', () => {
    const usage = { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, steps: 1, unreportedSteps: 0 }
    const results: EvalResult[] = [
      { task: 'a', mode: 'single', passed: true, reason: 'passed', durationMs: 1000, usage, agentExit: 0 },
      { task: 'b', mode: 'single', passed: false, reason: 'x', durationMs: 2000, usage, agentExit: 0 },
      { task: 'a', mode: 'swarm', passed: true, reason: 'passed', durationMs: 3000, usage, agentExit: 0 },
    ]
    const summary = summarize(results)
    expect(summary).toEqual([
      { mode: 'single', passed: 1, total: 2, passRate: 0.5, durationMs: 3000, inputTokens: 20, outputTokens: 4 },
      { mode: 'swarm', passed: 1, total: 1, passRate: 1, durationMs: 3000, inputTokens: 10, outputTokens: 2 },
    ])
    const table = renderSummary(summary)
    expect(table).toContain('50.0%')
    expect(table).toContain('unpriced')
    expect(table).not.toContain('$0')

    const pricedSummary = summarize([
      { task: 'a', mode: 'single', passed: true, reason: 'passed', durationMs: 1000, usage, costUsd: 0.0125, agentExit: 0 },
      { task: 'b', mode: 'single', passed: true, reason: 'passed', durationMs: 1000, usage, costUsd: 0.0075, agentExit: 0 },
    ])
    expect(pricedSummary[0]?.costUsd).toBe(0.02)
    expect(renderSummary(pricedSummary)).toContain('$0.0200')

    // Tiny non-zero costs are not misleadingly rounded to $0.0000.
    const tinySummary = summarize([
      { task: 'a', mode: 'single', passed: true, reason: 'passed', durationMs: 1000, usage, costUsd: 0.000015, agentExit: 0 },
    ])
    expect(renderSummary(tinySummary)).toContain('$0.000015')
  })

  it('handles missing, null, or partial ledger fields without throwing', async () => {
    const missingHome = await scratch()
    expect(await readLedgerMetrics(missingHome, 'lead-1')).toEqual({})

    const nullFieldsHome = await scratch()
    await mkdir(join(nullFieldsHome, 'usage'), { recursive: true })
    await writeFile(join(nullFieldsHome, 'usage', 'llm-usage.json'), JSON.stringify({
      version: 1,
      days: null,
      archived: null,
      sessions: null,
    }))
    expect(await readLedgerMetrics(nullFieldsHome, 'lead-1')).toEqual({})

    const partialSessionHome = await scratch()
    await mkdir(join(partialSessionHome, 'usage'), { recursive: true })
    await writeFile(join(partialSessionHome, 'usage', 'llm-usage.json'), JSON.stringify({
      version: 1,
      sessions: {
        'broken-member': { parentSessionId: 'lead-1', routes: null },
        'good-member': { parentSessionId: 'lead-1', routes: { 'p/m': { inputTokens: 50, outputTokens: 25 } } },
      },
    }))
    expect(await readLedgerMetrics(partialSessionHome)).toEqual({
      memberUsage: { inputTokens: 50, outputTokens: 25, cacheReadTokens: 0, sessions: 1 },
    })
  })
})

describe('SWE-sweep submission', () => {
  it('writes the agent changes, including new files, as the submission diff', async () => {
    const repo = await scratch()
    const git = (...args: string[]) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
    git('init', '-q')
    git('config', 'user.email', 'eval@example.invalid')
    git('config', 'user.name', 'eval')
    await writeFile(join(repo, 'a.js'), 'module.exports = 1\n')
    git('add', '.')
    git('commit', '-qm', 'base')
    const opts = await options({})
    await mkdir(opts.scratch, { recursive: true })
    const submission = await prepareSubmission(repo, join(await scratch(), 'out.diff'), opts, async (_prompt, cwd) => {
      await writeFile(join(cwd, 'a.js'), 'module.exports = 2\n')
      await writeFile(join(cwd, 'b.js'), 'module.exports = 3\n')
      return { exit: 0, stdout: '{"type":"status","phase":"step_end","usage":{"inputTokens":1,"outputTokens":1}}\n' }
    })
    const diff = await readFile(submission.diffPath, 'utf8')
    expect(diff).toContain('+module.exports = 2')
    expect(diff).toContain('b/b.js')
    expect(submission.usage.steps).toBe(1)
  })

  it('refuses a repository with local changes', async () => {
    const repo = await scratch()
    spawnSync('git', ['-C', repo, 'init', '-q'])
    await writeFile(join(repo, 'dirty.js'), '1\n')
    const opts = await options({})
    await expect(prepareSubmission(repo, join(repo, 'x.diff'), opts, () => Promise.resolve({ exit: 0, stdout: '' }))).rejects.toThrow('local changes')
  })
})
