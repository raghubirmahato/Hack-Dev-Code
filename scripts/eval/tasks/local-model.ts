/**
 * `local-model`: five short, single-file Node.js tasks sized for a small local 4B model.
 * Each fixture fails its outside check before the agent runs and protects its test file.
 */

import type { EvalTask } from '../types.ts'

const node = (file: string): string[] => ['node', file]

/** Five compact tasks for small local models, in run order. */
export const localModel: readonly EvalTask[] = [
  {
    id: 'clamp-number',
    files: {
      'clamp.js': 'function clamp(value, min, max) {\n  return Math.max(min, value)\n}\nmodule.exports = { clamp }\n',
      'clamp.test.js': [
        "const assert = require('node:assert')",
        "const { clamp } = require('./clamp.js')",
        'assert.strictEqual(clamp(5, 0, 10), 5)',
        'assert.strictEqual(clamp(-3, 0, 10), 0)',
        'assert.strictEqual(clamp(25, 0, 10), 10)',
        "console.log('PASS')",
        '',
      ].join('\n'),
    },
    prompt: 'Fix `clamp(value, min, max)` in clamp.js so values stay within `[min, max]`. Run `node clamp.test.js` to verify; do not change clamp.test.js.',
    check: node('clamp.test.js'),
    protectedFiles: ['clamp.test.js'],
  },
  {
    id: 'reverse-words',
    files: {
      'words.js': "function reverseWords(sentence) {\n  throw new Error('not implemented')\n}\nmodule.exports = { reverseWords }\n",
      'words.test.js': [
        "const assert = require('node:assert')",
        "const { reverseWords } = require('./words.js')",
        "assert.strictEqual(reverseWords('one two three'), 'three two one')",
        "assert.strictEqual(reverseWords('  alpha   beta  '), 'beta alpha')",
        "assert.strictEqual(reverseWords('   '), '')",
        "console.log('PASS')",
        '',
      ].join('\n'),
    },
    prompt: 'Implement `reverseWords(sentence)` in words.js: split on whitespace, reverse the word order, and join with single spaces. `node words.test.js` must pass; do not change words.test.js.',
    check: node('words.test.js'),
    protectedFiles: ['words.test.js'],
  },
  {
    id: 'count-vowels',
    files: {
      'vowels.js': "function countVowels(text) {\n  return [...text].filter(ch => 'aeiou'.includes(ch)).length\n}\nmodule.exports = { countVowels }\n",
      'vowels.test.js': [
        "const assert = require('node:assert')",
        "const { countVowels } = require('./vowels.js')",
        "assert.strictEqual(countVowels('hello'), 2)",
        "assert.strictEqual(countVowels('AEIOU'), 5)",
        "assert.strictEqual(countVowels('rhythm'), 0)",
        "console.log('PASS')",
        '',
      ].join('\n'),
    },
    prompt: 'Fix `countVowels(text)` in vowels.js so it counts both lowercase and uppercase ASCII vowels (`a,e,i,o,u`). `node vowels.test.js` must pass; do not change vowels.test.js.',
    check: node('vowels.test.js'),
    protectedFiles: ['vowels.test.js'],
  },
  {
    id: 'unique-sorted',
    files: {
      'unique.js': 'function uniqueSorted(nums) {\n  return [...nums].sort()\n}\nmodule.exports = { uniqueSorted }\n',
      'unique.test.js': [
        "const assert = require('node:assert')",
        "const { uniqueSorted } = require('./unique.js')",
        'assert.deepStrictEqual(uniqueSorted([10, 2, 10, 1, 2]), [1, 2, 10])',
        'assert.deepStrictEqual(uniqueSorted([-5, 0, -5, 3]), [-5, 0, 3])',
        'assert.deepStrictEqual(uniqueSorted([]), [])',
        "console.log('PASS')",
        '',
      ].join('\n'),
    },
    prompt: 'Fix `uniqueSorted(nums)` in unique.js to remove duplicate numbers and sort numerically ascending without mutating `nums`. `node unique.test.js` must pass; do not change unique.test.js.',
    check: node('unique.test.js'),
    protectedFiles: ['unique.test.js'],
  },
  {
    id: 'parse-kv',
    files: {
      'kv.js': "function parseKeyValue(line) {\n  const [key, value] = line.split('=')\n  return { key, value }\n}\nmodule.exports = { parseKeyValue }\n",
      'kv.test.js': [
        "const assert = require('node:assert')",
        "const { parseKeyValue } = require('./kv.js')",
        "assert.deepStrictEqual(parseKeyValue(' host = 127.0.0.1 '), { key: 'host', value: '127.0.0.1' })",
        "assert.deepStrictEqual(parseKeyValue('token=abc=def=='), { key: 'token', value: 'abc=def==' })",
        "assert.strictEqual(parseKeyValue('no-equals'), null)",
        "console.log('PASS')",
        '',
      ].join('\n'),
    },
    prompt: 'Fix `parseKeyValue(line)` in kv.js: split on the first `=`, trim `key` and `value`, preserve any `=` in `value`, and return `null` if `=` is absent. `node kv.test.js` must pass; do not change kv.test.js.',
    check: node('kv.test.js'),
    protectedFiles: ['kv.test.js'],
  },
]
