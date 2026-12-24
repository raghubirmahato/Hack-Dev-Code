/** Errors of models that are gone, as sentences. */
import { expect, it } from 'vitest'
import { modelGoneError } from '../src/stream.ts'

it.each([
  ['410: {"type":"ModelDeprecated","message":"Model hy3-preview has been deprecated. Use hy3 instead."}',
    'Model hy3-preview has been deprecated. Use hy3 instead. (HTTP 410) Choose another model in the model menu.'],
  ['opencode-go API error (410): {"error":{"type":"ModelDeprecated","message":"Model a has been deprecated."}}',
    'Model a has been deprecated. (HTTP 410) Choose another model in the model menu.'],
  ['400: {"type":"server_error","message":"Model b isn\'t included in OpenCode Go."}',
    'Model b isn\'t included in OpenCode Go. (HTTP 400) Choose another model in the model menu.'],
])('says what is inside the body: %s', (raw, text) => {
  expect(modelGoneError(raw)).toBe(text)
})

it.each([
  'Connection error.',
  '503: {"type":"server_error","message":"Inference admission is unavailable"}',
  '500 upstream said {not json}',
  '400: {"code":7}',
  'Request failed after {"message":"x"} and more',
])('leaves any other text alone: %s', (raw) => {
  expect(modelGoneError(raw)).toBe(raw)
})
