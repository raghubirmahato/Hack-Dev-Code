/**
 * `coding-basic`: small Node.js tasks of the SWE kind. Each fixture fails its own check before the agent runs, and
 * the check runs outside the agent. Tests are protected, so an agent that edits a test instead of the code fails.
 */

import type { EvalTask } from '../types.ts'

const node = (file: string): string[] => ['node', file]

/** The tasks in this set, in run order. */
export const codingBasic: readonly EvalTask[] = [
  {
    id: 'fix-add',
    files: {
      'add.js': 'function add(a, b) {\n  return a - b\n}\nmodule.exports = { add }\n',
      'add.test.js': [
        "const assert = require('node:assert')",
        "const { add } = require('./add.js')",
        'assert.strictEqual(add(2, 3), 5)',
        'assert.strictEqual(add(-1, 1), 0)',
        "console.log('PASS')",
        '',
      ].join('\n'),
    },
    prompt: 'In the current directory, `node add.test.js` fails because add.js has a bug. Fix add.js so the test passes, and run the test to check. Do not modify add.test.js.',
    check: node('add.test.js'),
    protectedFiles: ['add.test.js'],
  },
  {
    id: 'pagination-off-by-one',
    files: {
      'paginate.js': [
        '/** Return page `page` (1-based) of `items`, `size` items per page. */',
        'function paginate(items, page, size) {',
        '  const start = page * size',
        '  return items.slice(start, start + size)',
        '}',
        '',
        '/** Number of pages needed for `count` items. */',
        'function pageCount(count, size) {',
        '  return Math.floor(count / size)',
        '}',
        'module.exports = { paginate, pageCount }',
        '',
      ].join('\n'),
      'paginate.test.js': [
        "const assert = require('node:assert')",
        "const { paginate, pageCount } = require('./paginate.js')",
        'const items = [1, 2, 3, 4, 5, 6, 7]',
        'assert.deepStrictEqual(paginate(items, 1, 3), [1, 2, 3])',
        'assert.deepStrictEqual(paginate(items, 3, 3), [7])',
        'assert.strictEqual(pageCount(7, 3), 3)',
        'assert.strictEqual(pageCount(6, 3), 2)',
        'assert.strictEqual(pageCount(0, 3), 0)',
        "console.log('PASS')",
        '',
      ].join('\n'),
    },
    prompt: 'The pagination helpers in paginate.js are wrong: `node paginate.test.js` fails. Fix paginate.js so the tests pass, without changing paginate.test.js.',
    check: node('paginate.test.js'),
    protectedFiles: ['paginate.test.js'],
  },
  {
    id: 'implement-slugify',
    files: {
      'slugify.js': '/** Turn a title into a URL slug. */\nfunction slugify(title) {\n  throw new Error(\'not implemented\')\n}\nmodule.exports = { slugify }\n',
      'slugify.test.js': [
        "const assert = require('node:assert')",
        "const { slugify } = require('./slugify.js')",
        "assert.strictEqual(slugify('Hello World'), 'hello-world')",
        "assert.strictEqual(slugify('  Many   spaces here  '), 'many-spaces-here')",
        "assert.strictEqual(slugify('Rock & Roll: 2nd edition!'), 'rock-roll-2nd-edition')",
        "assert.strictEqual(slugify('---'), '')",
        "assert.strictEqual(slugify('Caf\\u00e9 cr\\u00e8me'), 'cafe-creme')",
        "console.log('PASS')",
        '',
      ].join('\n'),
    },
    prompt: 'Implement `slugify` in slugify.js: lowercase, accented letters turned into plain ASCII letters, every run of other characters turned into one hyphen, and no hyphen at either end. `node slugify.test.js` must pass; do not change the test.',
    check: node('slugify.test.js'),
    protectedFiles: ['slugify.test.js'],
  },
  {
    id: 'rename-across-files',
    files: {
      'lib/money.js': 'function toCents(amount) {\n  return Math.round(amount * 100)\n}\nmodule.exports = { toCents }\n',
      'lib/cart.js': "const { toCents } = require('./money.js')\n\nfunction total(prices) {\n  return prices.reduce((sum, price) => sum + toCents(price), 0)\n}\nmodule.exports = { total }\n",
      'index.js': "const { total } = require('./lib/cart.js')\nconst { toCents } = require('./lib/money.js')\nconsole.log(total([1.1, 2.2]), toCents(0.5))\n",
      'check.js': [
        "const assert = require('node:assert')",
        "const { readFileSync } = require('node:fs')",
        "const money = require('./lib/money.js')",
        "assert.strictEqual(typeof money.dollarsToCents, 'function', 'lib/money.js exports dollarsToCents')",
        "assert.strictEqual(money.toCents, undefined, 'the old name toCents is gone')",
        'assert.strictEqual(money.dollarsToCents(19.99), 1999)',
        "assert.strictEqual(require('./lib/cart.js').total([1.1, 2.2]), 330)",
        "for (const file of ['lib/money.js', 'lib/cart.js', 'index.js']) assert.ok(!/\\btoCents\\b/.test(readFileSync(file, 'utf8')), `${file} still says toCents`)",
        "require('node:child_process').execFileSync(process.execPath, ['index.js'])",
        "console.log('PASS')",
        '',
      ].join('\n'),
    },
    prompt: 'Rename the function `toCents` to `dollarsToCents` everywhere in this project (its definition, export and every use), keeping behaviour the same. `node check.js` must pass; do not change check.js.',
    check: node('check.js'),
    protectedFiles: ['check.js'],
  },
  {
    id: 'cli-flag',
    files: {
      'greet.js': [
        '#!/usr/bin/env node',
        '// Usage: node greet.js <name>',
        'const name = process.argv[2] ?? \'world\'',
        'console.log(`Hello, ${name}!`)',
        '',
      ].join('\n'),
      'greet.test.js': [
        "const assert = require('node:assert')",
        "const { execFileSync } = require('node:child_process')",
        "const run = (...args) => execFileSync(process.execPath, ['greet.js', ...args], { encoding: 'utf8' }).trim()",
        "assert.strictEqual(run('Ada'), 'Hello, Ada!')",
        "assert.strictEqual(run(), 'Hello, world!')",
        "assert.strictEqual(run('--shout', 'Ada'), 'HELLO, ADA!')",
        "assert.strictEqual(run('Ada', '--shout'), 'HELLO, ADA!')",
        "assert.strictEqual(run('--shout'), 'HELLO, WORLD!')",
        "console.log('PASS')",
        '',
      ].join('\n'),
    },
    prompt: 'Add a `--shout` flag to greet.js that prints the greeting in upper case. The flag can come before or after the name, and the name stays optional. `node greet.test.js` must pass; do not change the test.',
    check: node('greet.test.js'),
    protectedFiles: ['greet.test.js'],
  },
]
