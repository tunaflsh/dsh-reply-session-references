import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SESSION_REFERENCE_SCHEME,
  displayLabel,
  encodeSessionId,
  escapeMarkdownLabel,
  formatSessionReference,
} from '../lib/codec.js'

test('encodes the JSON string form used by the host codec', () => {
  assert.equal(encodeSessionId('abc'), Buffer.from('"abc"', 'utf8').toString('base64url'))
  assert.equal(encodeSessionId('a/b+c'), Buffer.from('"a/b+c"', 'utf8').toString('base64url'))
})

test('formats a canonical link without the user-facing @', () => {
  const mention = formatSessionReference({
    sessionId: 'session-1',
    label: 'Release notes',
    displayTitle: 'Release notes review',
    sameWorkspace: true,
  })
  assert.equal(mention, `[Release notes review](${SESSION_REFERENCE_SCHEME}${encodeSessionId('session-1')})`)
  assert.equal(mention.startsWith('@'), false)
})

test('escapes Markdown formatting in the label and leaves plain punctuation', () => {
  assert.equal(escapeMarkdownLabel('[a] *b* `c`'), '\\[a\\] \\*b\\* \\`c\\`')
  assert.equal(escapeMarkdownLabel('Fix clickable session-reference rendering'), 'Fix clickable session-reference rendering')
  assert.equal(
    formatSessionReference({ sessionId: 's', label: 'a_b [draft]' }),
    `[a\\_b \\[draft\\]](${SESSION_REFERENCE_SCHEME}${encodeSessionId('s')})`,
  )
})

test('collapses whitespace and falls back to the session id', () => {
  assert.equal(displayLabel({ sessionId: 's', label: '  two\nlines  ' }), 'two lines')
  assert.equal(displayLabel({ sessionId: 's', label: '   ', displayTitle: '' }), 's')
})

test('strips bidi controls and line separators from labels', () => {
  assert.equal(displayLabel({ sessionId: 's', label: 'safe\u202eevil\u2028next' }), 'safeevil next')
})
