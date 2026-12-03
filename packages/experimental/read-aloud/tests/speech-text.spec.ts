/** Which parts of reply Markdown are read aloud. */
import { expect, it } from 'vitest'
import { speechText } from '../src/speech-text.ts'

it('turns headings, paragraphs, quotes and list items into one line each', () => {
  expect(speechText('# \u6807\u9898\n\n\u7b2c\u4e00\u6bb5\u3002\n\n> \u5f15\u7528\u7684\u8bdd\n\n- \u7532\n- \u4e59\n\n1. \u4e19\n')).toBe('\u6807\u9898\n\u7b2c\u4e00\u6bb5\u3002\n\u5f15\u7528\u7684\u8bdd\n\u7532\n\u4e59\n\u4e19')
})

it('keeps the text of emphasis, links and inline code and drops markup the parser left unpaired', () => {
  expect(speechText('Run `pnpm test`\uff0c\u89c1 [\u6587\u6863](https://example.com)\uff0c\u8fd9\u5f88 **\u91cd\u8981**\u3001*\u5f3a\u8c03*\u3001~~Delete~~\u3002')).toBe('Run pnpm test\uff0c\u89c1 \u6587\u6863\uff0c\u8fd9\u5f88 \u91cd\u8981\u3001\u5f3a\u8c03\u3001Delete\u3002')
  expect(speechText('\u672a\u95ed\u5408\u7684 **\u6807\u8bb0 and __init__ \u4ee5\u53ca ~~\u6ce2\u6d6a')).toBe('\u672a\u95ed\u5408\u7684 \u6807\u8bb0 and init \u4ee5\u53ca \u6ce2\u6d6a')
  expect(speechText('\u53c2\u89c1 [\u5f15\u7528][ref]\u3002\n\n[ref]: https://example.com')).toBe('\u53c2\u89c1 \u5f15\u7528\u3002')
})

it('leaves out code blocks, tables, images, HTML, rules, block formulas and footnotes', () => {
  const markdown = [
    '\u5f00\u5934\u3002', '```sh\nrm -rf build\n```', '| \u5217 | \u503c |\n| --- | --- |\n| a | 1 |', '![\u56fe](a.png)', '<details>\u9690\u85cf</details>', '---',
    '$$\nE = mc^2\n$$', '\u7ed3\u5c3e[^1]\u3002', '[^1]: FootnotesContent',
  ].join('\n\n')
  expect(speechText(markdown)).toBe('\u5f00\u5934\u3002\n\u7ed3\u5c3e\u3002')
  expect(speechText('```ts\nconst a = 1\n```')).toBe('')
})

it('reads a short inline formula as written and skips a long one', () => {
  expect(speechText('\u8d28\u80fd\u65b9\u7a0b $E = mc^2$ \u5f88\u77ed\u3002')).toBe('\u8d28\u80fd\u65b9\u7a0b E = mc^2 \u5f88\u77ed\u3002')
  expect(speechText('\u8fd9\u4e2a $\\int_0^1 x^2 \\, dx = \\frac{1}{3}$ \u5f88\u957f\u3002')).toBe('\u8fd9\u4e2a  \u5f88\u957f\u3002')
  // Punctuation inside a kept formula is no markup: the underscores and asterisks are read, not paired.
  expect(speechText('\u4e0b\u6807 $a_1 * b_2 * c_3$ \u7167\u8bfb\u3002')).toBe('\u4e0b\u6807 a_1 * b_2 * c_3 \u7167\u8bfb\u3002')
  expect(speechText('\u884c\u5185 $$E = mc^2$$ \u4e5f\u6309\u5757\u7ea7\u516c\u5f0f\u7565\u8fc7\u3002')).toBe('\u884c\u5185  \u4e5f\u6309\u5757\u7ea7\u516c\u5f0f\u7565\u8fc7\u3002')
})

it('reads a dollar as a formula delimiter only outside code and HTML, and only in pairs', () => {
  expect(speechText('Run `echo $HOME $PATH` \u5373\u53ef\u3002')).toBe('Run echo $HOME $PATH \u5373\u53ef\u3002')
  expect(speechText('```sh\necho $A $B\n```\n\n\u4ef7\u683c\u662f \\$5 and \\$10\u3002')).toBe('\u4ef7\u683c\u662f $5 and $10\u3002')
  expect(speechText('\u53ea\u6709\u4e00\u4e2a $ \u7b26\u53f7\u3002\n\n\u4e0b\u4e00\u6bb5\u8fd8\u6709\u4e00\u4e2a $ \u7b26\u53f7\u3002')).toBe('\u53ea\u6709\u4e00\u4e2a $ \u7b26\u53f7\u3002\n\u4e0b\u4e00\u6bb5\u8fd8\u6709\u4e00\u4e2a $ \u7b26\u53f7\u3002')
  expect(speechText('<kbd>$x$</kbd> \u4e4b\u540e $y$ \u7167\u8bfb\u3002')).toBe('x \u4e4b\u540e y \u7167\u8bfb\u3002')
  expect(speechText('<div>\n$x$\n</div>\n\n\u4e4b\u540e $y$ \u7167\u8bfb\u3002')).toBe('\u4e4b\u540e y \u7167\u8bfb\u3002')
})

it('keeps amounts of money as text and still finds a formula beside them', () => {
  const plans = 'Plan A costs $20 per month while plan B costs $35.'
  expect(speechText(plans)).toBe(plans)
  expect(speechText('\u5957\u9910 A Every month $20\uff0c\u5957\u9910 B Every month $35\u3002')).toBe('\u5957\u9910 A Every month $20\uff0c\u5957\u9910 B Every month $35\u3002')
  expect(speechText('Between $5-$10 each, or US$5 and CA$7.')).toBe('Between $5-$10 each, or US$5 and CA$7.')
  expect(speechText('It costs $5 and the formula $x$ shows it.')).toBe('It costs $5 and the formula x shows it.')
  // Dollars padded with spaces on the inside delimit no formula.
  expect(speechText('\u5199\u6210 $ x + y $ \u65f6\u7167\u539f\u6837\u8bfb\u3002')).toBe('\u5199\u6210 $ x + y $ \u65f6\u7167\u539f\u6837\u8bfb\u3002')
})

it('treats a source line break as spacing and a hard break as a new line', () => {
  expect(speechText('\u7b2c\u4e00\u884c\n\u7b2c\u4e8c\u884c')).toBe('\u7b2c\u4e00\u884c \u7b2c\u4e8c\u884c')
  expect(speechText('\u7b2c\u4e00\u884c  \n\u7b2c\u4e8c\u884c')).toBe('\u7b2c\u4e00\u884c\n\u7b2c\u4e8c\u884c')
  expect(speechText('\n\n')).toBe('')
})
