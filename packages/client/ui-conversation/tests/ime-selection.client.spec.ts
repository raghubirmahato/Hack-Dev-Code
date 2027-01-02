// @vitest-environment jsdom
import { registerPlainText } from '@lexical/plain-text'
import {
  $addUpdateTag, $createLineBreakNode, $createParagraphNode, $createRangeSelection, $createTextNode, $getRoot,
  $getSelection, $isRangeSelection, $setCompositionKey, $setSelection, COMPOSITION_START_TAG,
  CONTROLLED_TEXT_INSERTION_COMMAND, createEditor, DecoratorNode, ElementNode, type LexicalEditor, type LexicalNode, type NodeKey,
  type PointType, type TextNode, UNDO_COMMAND,
} from 'lexical'
import { createEmptyHistoryState, registerHistory } from '@lexical/history'
import { expect, it, vi } from 'vitest'
import { registerImeSelection } from '../src/client/input/editor/ime-selection.ts'

const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/148.0'
const electron = `${chrome} Electron/44.11.5`

it.each([
  ['\u8fd9\u53e5\u8bdd\u521a\u521a\u597d\u670910\u4e2a\u5b57', 4, 0, ['\u597d'], '\u597d\u521a\u597d\u670910\u4e2a\u5b57'],
  ['ABCDEFGHIJKLMN', 2, 5, ['\u4f60\u597d'], 'AB\u4f60\u597dFGHIJKLMN'],
  ['\u8f6f\u4ef6\u4e0a', 0, 2, ['\u8f6f\u4ef6'], '\u8f6f\u4ef6\u4e0a'],
  ['\u4f60\u597d\uff0c\u8bf7\u95ee\u6709\u4ec0\u4e48\u53ef\u4ee5\u5e2e\u60a8\uff1f', 5, 3, ['\u6211'], '\u4f60\u597d\uff0c\u6211\u6709\u4ec0\u4e48\u53ef\u4ee5\u5e2e\u60a8\uff1f'],
  ['\u8fd9\u53e5\u8bdd\u521a\u521a\u597d\u670910\u4e2a\u5b57', 0, 4, ['h', 'ha', 'hao', '\u597d'], '\u597d\u521a\u597d\u670910\u4e2a\u5b57'],
  ['ABCDEFG', 3, 0, ['n', 'ni', 'nih', 'niha', 'nihao', '\u4f60\u597d'], '\u4f60\u597dDEFG'],
  ['ABCDEFG', 3, 0, ['n', ''], 'DEFG'],
  ['\u524d😀\u6587🚀\u540e', 4, 1, ['h', '\u597d'], '\u524d\u597d🚀\u540e'],
  ['\u8f6f\u4ef6\u4e0a', 0, 1, ['\u786c'], '\u786c\u4ef6\u4e0a'],
  ['\u8f6f\u4ef6\u4e0a', 3, 0, ['All'], 'All'],
] as const)('preserves the native replacement range in %s from %i to %i through %j', async (text, anchor, focus, updates, expected) => {
  const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(updates.length > 1 ? chrome : electron)
  const root = document.createElement('div')
  root.contentEditable = 'true'
  document.body.append(root)
  const editor = createEditor({ onError(error) { throw error } })
  const plain = registerPlainText(editor)
  const stop = registerImeSelection(editor)
  const history = registerHistory(editor, createEmptyHistoryState(), 1000)
  try {
    editor.setRootElement(root)
    editor.update(() => {
      const node = $createTextNode(text)
      $getRoot().append($createParagraphNode().append(node))
      node.select(anchor, focus)
    }, { discrete: true })
    const target = root.querySelector('span')?.firstChild
    if (!(target instanceof Text)) throw new Error('Missing text node')
    const selection = document.getSelection()
    if (!selection) throw new Error('Missing selection')
    selection.setBaseAndExtent(target, anchor, target, focus)
    root.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    await Promise.resolve()
    const read = (): string => editor.getEditorState().read(() => $getRoot().getTextContent())
    expect(editor.isComposing()).toBe(true)
    expect(read()).toBe(text)
    expect([selection.anchorOffset, selection.focusOffset]).toEqual([anchor, focus])
    editor.getEditorState().read(() => {
      const range = $getSelection()
      if (!$isRangeSelection(range)) throw new Error('Missing composition range')
      expect([range.anchor.offset, range.focus.offset]).toEqual([anchor, focus])
    })
    expect(selection.toString()).toBe(text.slice(Math.min(anchor, focus), Math.max(anchor, focus)))
    const start = Math.min(anchor, focus)
    const suffix = text.slice(Math.max(anchor, focus))
    let width = Math.abs(anchor - focus)
    for (const data of updates) {
      selection.setBaseAndExtent(target, start, target, start + width)
      root.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data }))
      const input = { bubbles: true, inputType: 'insertCompositionText', isComposing: true, data }
      root.dispatchEvent(new InputEvent('beforeinput', input))
      target.replaceData(start, width, data)
      width = data.length
      selection.collapse(target, start + width)
      root.dispatchEvent(new InputEvent('input', input))
      await Promise.resolve()
      expect(read()).toBe(text.slice(0, start) + data + suffix)
    }
    root.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: updates.at(-1) ?? '' }))
    await Promise.resolve()
    expect(editor.isComposing()).toBe(false)
    expect(read()).toBe(expected)
    expect(root.textContent).toBe(expected)
    if (text !== expected) {
      editor.dispatchCommand(UNDO_COMMAND, undefined)
      await Promise.resolve()
      expect(read()).toBe(text)
    }
  } finally {
    history()
    stop()
    plain()
    editor.setRootElement(null)
    root.remove()
    ua.mockRestore()
  }
})

class InlineNode extends ElementNode {
  static override getType() { return 'test-inline' }
  static override clone(node: InlineNode) { return new InlineNode(node.getKey()) }
  override isInline() { return true }
  override createDOM() { return document.createElement('span') }
  override updateDOM() { return false }
}

class ChipNode extends DecoratorNode<null> {
  __label: string
  static override getType() { return 'test-chip' }
  static override clone(node: ChipNode) { return new ChipNode(node.__label, node.getKey()) }
  constructor(label = '', key?: NodeKey) {
    super(key)
    this.__label = label
  }

  override createDOM() {
    const dom = document.createElement('span')
    dom.setAttribute('contenteditable', 'false')
    dom.append(document.createElementNS('http://www.w3.org/2000/svg', 'svg'), this.__label)
    return dom
  }

  override updateDOM() { return false }
  override isInline() { return true }
  override decorate() { return null }
}

function domPoint(editor: LexicalEditor, point: PointType): [Node, number] {
  const dom = editor.getElementByKey(point.key)
  const node = point.type === 'text' ? dom?.firstChild : dom
  if (!node) throw new Error('Missing DOM point')
  return [node, point.offset]
}

function mirrorSelection(editor: LexicalEditor): void {
  editor.getEditorState().read(() => {
    const range = $getSelection()
    if (!$isRangeSelection(range)) throw new Error('Missing range selection')
    document.getSelection()?.setBaseAndExtent(...domPoint(editor, range.anchor), ...domPoint(editor, range.focus))
  })
}

type Piece = string | { chip: string } | null

function $createPiece(piece: Piece): LexicalNode {
  if (piece === null) return $createLineBreakNode()
  if (typeof piece === 'string') return $createTextNode(piece)
  return new ChipNode(piece.chip)
}

interface Flow {
  name: string
  pieces: Piece[]
  anchor: [piece: number, offset: number]
  focus: [piece: number, offset: number]
  width: number
  updates: string[]
  prefix: string
  suffix: string
}

const chipLine: Piece[] = [{ chip: 'spectra-capture.gif' }, '\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u53411234567890\u4e00\u4e8c\u4e09\u56db']
const flows: Flow[] = [
  { name: 'chip', pieces: chipLine, anchor: [-1, 0], focus: [-1, 1], width: 19, updates: ['h', 'ha', 'hao', '\u597d'], prefix: '', suffix: '\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u53411234567890\u4e00\u4e8c\u4e09\u56db' },
  { name: 'backward chip', pieces: chipLine, anchor: [-1, 1], focus: [-1, 0], width: 19, updates: ['\u597d'], prefix: '', suffix: '\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u53411234567890\u4e00\u4e8c\u4e09\u56db' },
  { name: 'cancelled chip', pieces: chipLine, anchor: [-1, 0], focus: [-1, 1], width: 19, updates: ['n', ''], prefix: '', suffix: '\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u53411234567890\u4e00\u4e8c\u4e09\u56db' },
  { name: 'text around chip', pieces: ['AB', { chip: 'x.ts' }, 'CDEF'], anchor: [0, 1], focus: [2, 2], width: 7, updates: ['n', 'ni', 'nihao', '\u4f60\u597d'], prefix: 'A', suffix: 'EF' },
  { name: 'line break', pieces: ['AB', null, 'CD'], anchor: [2, 1], focus: [0, 1], width: 3, updates: ['\u597d'], prefix: 'A', suffix: 'D' },
]

it.each(flows.flatMap(flow => (['cached', 'caret'] as const).map(path => ({ ...flow, path }))))('keeps text after a $name selection through the $path composition range', async ({ pieces, anchor, focus, width, updates, prefix, suffix, path }) => {
  const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(chrome)
  const root = document.createElement('div')
  root.contentEditable = 'true'
  document.body.append(root)
  const editor = createEditor({ nodes: [ChipNode], onError(error) { throw error } })
  const plain = registerPlainText(editor)
  const stop = registerImeSelection(editor)
  const history = registerHistory(editor, createEmptyHistoryState(), 1000)
  try {
    editor.setRootElement(root)
    editor.update(() => {
      const paragraph = $createParagraphNode()
      const nodes = pieces.map($createPiece)
      $getRoot().append(paragraph.append(...nodes))
      const range = $createRangeSelection()
      for (const [point, [piece, offset]] of [[range.anchor, anchor], [range.focus, focus]] as const) {
        if (piece < 0) point.set(paragraph.getKey(), offset, 'element')
        else point.set(nodes[piece]?.getKey() ?? '', offset, 'text')
      }
      $setSelection(range)
    }, { discrete: true })
    mirrorSelection(editor)
    const before = root.textContent
    const selection = document.getSelection()
    if (!selection) throw new Error('Missing selection')
    root.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    await Promise.resolve()
    expect(editor.isComposing()).toBe(true)
    const target = [...root.querySelectorAll('span')].map(span => span.firstChild).find(node => node instanceof Text && node.data.includes('\u200B'))
    if (!(target instanceof Text)) throw new Error('Missing placeholder')
    expect(target.data).toBe(`${prefix}${'\u200B'.repeat(width)}${suffix}\u200B`)
    const start = path === 'cached' ? prefix.length : prefix.length + width
    let replaced = path === 'cached' ? width : 0
    for (const data of updates) {
      selection.setBaseAndExtent(target, start, target, start + replaced)
      root.dispatchEvent(new CompositionEvent('compositionupdate', { bubbles: true, data }))
      const input = { bubbles: true, inputType: 'insertCompositionText', isComposing: true, data }
      root.dispatchEvent(new InputEvent('beforeinput', input))
      target.replaceData(start, replaced, data)
      replaced = data.length
      selection.collapse(target, start + replaced)
      root.dispatchEvent(new InputEvent('input', input))
      await Promise.resolve()
      expect(root.textContent.replaceAll('\u200B', '')).toBe(prefix + data + suffix)
    }
    const committed = updates.at(-1) ?? ''
    root.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: committed }))
    await Promise.resolve()
    expect(editor.isComposing()).toBe(false)
    const expected = prefix + committed + suffix
    expect(editor.getEditorState().read(() => $getRoot().getTextContent())).toBe(expected)
    expect(root.textContent).toBe(expected)
    editor.dispatchCommand(UNDO_COMMAND, undefined)
    await Promise.resolve()
    expect(root.textContent).toBe(before)
  } finally {
    history()
    stop()
    plain()
    editor.setRootElement(null)
    root.remove()
    ua.mockRestore()
  }
})

interface Case {
  name: string
  setup?: (node: TextNode) => void
  native?: (root: HTMLElement) => void
  agent?: string
  data?: string
  composing?: boolean
  start?: boolean
}

function dispatchStart({ setup, native, agent = chrome, data = '\u200B', composing = true, start = true }: Case): { handled: boolean; text: string } {
  const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent)
  const root = document.createElement('div')
  document.body.append(root)
  const editor = createEditor({ nodes: [InlineNode], onError(error) { throw error } })
  const stop = registerImeSelection(editor)
  try {
    editor.setRootElement(root)
    editor.update(() => {
      const node = $createTextNode('ABC')
      $getRoot().append($createParagraphNode().append(node))
      node.select(0, 2)
      setup?.(node)
    }, { discrete: true })
    if (native) native(root)
    else mirrorSelection(editor)
    let handled = false
    editor.update(() => {
      const range = $getSelection()
      if (composing && $isRangeSelection(range)) $setCompositionKey(range.anchor.key)
      if (start) $addUpdateTag(COMPOSITION_START_TAG)
      handled = editor.dispatchCommand(CONTROLLED_TEXT_INSERTION_COMMAND, data)
    }, { discrete: true })
    return { handled, text: editor.getEditorState().read(() => $getRoot().getTextContent()) }
  } finally {
    stop()
    editor.setRootElement(null)
    root.remove()
    ua.mockRestore()
  }
}

function crossNode(node: TextNode, offset: number): void {
  const next = $createTextNode('DEF').toggleFormat('bold')
  node.insertAfter(next)
  node.select(offset, offset).focus.set(next.getKey(), 1, 'text')
}

it.each<Case & { text: string }>([
  { name: 'format mismatch', setup: (node) => { node.select(0, 2).toggleFormat('bold') }, text: '\u200B\u200BC' },
  { name: 'style mismatch', setup: (node) => { node.select(0, 2).setStyle('color: red') }, text: '\u200B\u200BC' },
  { name: 'inline parent', setup(node) {
    node.getParentOrThrow().append(new InlineNode().append(node))
    node.select(0, 2)
  }, text: '\u200B\u200BC' },
  { name: 'cross-node selection', setup: (node) => { crossNode(node, 0) }, text: '\u200B\u200B\u200B\u200BEF' },
])('widens the placeholder to the native selection for $name', (spec) => {
  expect(dispatchStart(spec)).toEqual({ handled: true, text: spec.text })
})

it.each<Case>([
  { name: 'caret', setup: node => node.select(1, 1) },
  { name: 'single native character', setup: (node) => { crossNode(node, 3) } },
  { name: 'cross-paragraph selection', setup(node) {
    const next = $createTextNode('DEF')
    node.getParentOrThrow().insertAfter($createParagraphNode().append(next))
    node.select(0, 0).focus.set(next.getKey(), 1, 'text')
  } },
  { name: 'missing native selection', setup: (node) => { crossNode(node, 0) }, native: () => { document.getSelection()?.removeAllRanges() } },
  { name: 'native selection outside the editor', setup: (node) => { crossNode(node, 0) }, native: () => { document.getSelection()?.selectAllChildren(document.body) } },
  { name: 'non-Windows', agent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/148.0' },
  { name: 'non-Chromium', agent: 'Mozilla/5.0 (Windows NT 10.0) Firefox/148.0' },
  { name: 'ordinary insertion', data: '\u597d' },
  { name: 'outside composition', composing: false },
  { name: 'without start tag', start: false },
])('leaves insertion to Lexical for $name', (spec) => {
  expect(dispatchStart(spec).handled).toBe(false)
})
