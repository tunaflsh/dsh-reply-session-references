/**
 * Canonical session-reference URIs and Markdown mention formatting.
 *
 * The URI layout matches the host's `@session` reference codec: the payload is
 * the base64url encoding of the JSON session-id string. The Client half only
 * needs to decode that payload, so it carries a copy of the decoder rather than
 * importing Host code.
 *
 * @module dsh-reply-session-references/codec
 */

/** URI scheme reserved for DeepSeek Harness session references. */
export const SESSION_REFERENCE_SCHEME = 'dsh-session:'

/** Markdown characters that would otherwise format or break a link label. */
const MARKDOWN_SPECIAL = /[\\`*_[\]<>|~]/gu

/** Control characters that cannot appear on one rendered line. */
const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]+/gu

/** Bidi controls that could spoof the surrounding reply. */
const SPOOFING = /[\u202a-\u202e\u2066-\u2069]/gu

/**
 * Encode one session id as the canonical, lossless `dsh-session:` payload.
 * @param sessionId - opaque session identity.
 * @returns base64url payload without the scheme prefix.
 */
export function encodeSessionId(sessionId) {
  return Buffer.from(JSON.stringify(String(sessionId)), 'utf8').toString('base64url')
}

/**
 * Turn a session title into one unformatted, single-line label.
 * @param candidate - a session-reference candidate.
 * @returns its display title, falling back to the session id.
 */
export function displayLabel(candidate) {
  const raw = candidate.displayTitle ?? candidate.label ?? candidate.sessionId
  const label = String(raw).replace(CONTROL, ' ').replace(SPOOFING, '').replace(/\s+/gu, ' ').trim()
  return label === '' ? String(candidate.sessionId) : label
}

/**
 * Escape a title so Markdown renders every character literally inside a link.
 * @param label - single-line display title.
 * @returns label with Markdown punctuation backslash-escaped.
 */
export function escapeMarkdownLabel(label) {
  return label.replace(MARKDOWN_SPECIAL, match => `\\${match}`)
}

/**
 * Serialize one candidate as the Markdown link agents paste into a reply.
 *
 * This deliberately omits the `@` of the user-facing canonical mention: the
 * assistant Markdown renderer would display that `@` before the chip.
 * @param candidate - a session-reference candidate.
 * @returns `[escaped title](dsh-session:payload)`.
 */
export function formatSessionReference(candidate) {
  return `[${escapeMarkdownLabel(displayLabel(candidate))}](${SESSION_REFERENCE_SCHEME}${encodeSessionId(candidate.sessionId)})`
}
