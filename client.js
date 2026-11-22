/**
 * Client half of the reply session-reference bundle.
 *
 * The Host tool gives agents `[title](dsh-session:…)` Markdown links. This
 * module makes those links look like the session chips used in sent user
 * messages and opens the referenced session on click:
 *
 * - a document-level click listener decodes the URI and calls
 *   `ctx.uiWorkspace.openSession(id)`, so no DOM is rewritten and streaming
 *   Markdown can re-render freely;
 * - one stylesheet styles `a[href^="dsh-session:"]` with the host's session
 *   reference metrics: business-color text, the chat-bubble glyph, and the
 *   same focus/hover affordance as a clickable mention.
 *
 * The module intentionally imports no Harness Client package; the glyph is an
 * inline SVG mask and the colors are host theme tokens.
 *
 * @module dsh-reply-session-references/client
 */

window.__ModuleLoader__.load({
  id: 'dsh-reply-session-references',
  factory() {
    /** Package identity, matching package.json. */
    const VERSION = '0.1.0'
    /** Diagnostic marker read by a live verification pass. */
    const DEBUG_KEY = '__DSH_REPLY_SESSION_REFERENCES__'
    /** URI scheme reserved for session references. */
    const SCHEME = 'dsh-session:'
    /** Stylesheet identity used for HMR refresh and disposal. */
    const CSS_ID = 'dsh-reply-session-references'

    // The same 16px chat-bubble outline the host's session reference chip
    // draws. Used as a mask so `currentColor` keeps the chipped text color.
    const SESSION_ICON = `data:image/svg+xml,${encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"'
      + ' fill="none" stroke="#000" stroke-width="1">'
      + '<path d="M5 6.75H11"/><path d="M5 9H8"/>'
      + '<path d="M2.37067 11.2497C1.5872 9.89252 1.32042 8.29798 1.61945 6.7597C1.91847 5.22141'
      + ' 2.76317 3.84293 3.99801 2.87809C5.23285 1.91325 6.7747 1.427 8.33964 1.50888'
      + 'C9.90458 1.59076 11.3873 2.23526 12.5147 3.32369C13.6422 4.41232 14.3384 5.8717'
      + ' 14.4751 7.43304C14.6118 8.99438 14.1797 10.5525 13.2585 11.8205C12.3372 13.0885'
      + ' 10.9889 13.9809 9.4617 14.3334C8.18666 14.6277 6.8587 14.529 5.64964 14.0601'
      + 'C5.17095 13.8745 4.76937 13.4929 4.26509 13.3963C3.67389 13.2832 2.95232 13.5595'
      + ' 2.0377 14.3334"/></svg>',
    ).replace(/%20/gu, ' ')}`

    // The reference chip's metrics come from the host's user-text styles; the
    // dotted underline is the host's clickable-mention affordance. The anchor
    // rules deliberately win over the Markdown link defaults (same specificity,
    // later stylesheet).
    const CSS = `
a[href^="dsh-session:"] {
  color: var(--dsw-alias-state-business-primary);
  font-weight: 500;
  text-decoration: none;
  margin: 0 2px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-xs);
  white-space: inherit;
  overflow-wrap: anywhere;
  text-align: inherit;
  cursor: pointer;
}
a[href^="dsh-session:"]::before {
  content: "";
  display: inline-block;
  width: 1em;
  height: 1em;
  margin-right: 4px;
  vertical-align: -0.125em;
  background-color: currentColor;
  -webkit-mask: url("${SESSION_ICON}") center / contain no-repeat;
  mask: url("${SESSION_ICON}") center / contain no-repeat;
}
a[href^="dsh-session:"]:focus { outline: none; }
a[href^="dsh-session:"]:hover,
a[href^="dsh-session:"]:focus {
  text-decoration: underline dotted;
  text-decoration-color: currentColor;
  text-underline-offset: 3px;
}
a[href^="dsh-session:"]:focus-visible {
  box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
}
`

    /** Install or refresh the plugin stylesheet. */
    function installStyles() {
      if (typeof document === 'undefined') return
      const selector = `style[data-dsh-css="${CSS_ID}"]`
      const existing = document.querySelector(selector)
      if (existing !== null) {
        existing.textContent = CSS
        return
      }
      const tag = document.createElement('style')
      tag.dataset.dshCss = CSS_ID
      tag.textContent = CSS
      document.head.appendChild(tag)
    }

    /** Remove the plugin stylesheet, if still present. */
    function removeStyles() {
      if (typeof document === 'undefined') return
      document.querySelector(`style[data-dsh-css="${CSS_ID}"]`)?.remove()
    }

    /**
     * Decode a canonical session-reference payload.
     * @param {string} href - anchor destination.
     * @returns {string | undefined} the session id, or undefined for a malformed URI.
     */
    function decodeSessionId(href) {
      if (!href.startsWith(SCHEME)) return undefined
      const payload = href.slice(SCHEME.length)
      if (!/^[A-Za-z0-9_-]+$/.test(payload)) return undefined
      try {
        const base64 = payload.replace(/-/gu, '+').replace(/_/gu, '/')
        const padded = base64 + '='.repeat((4 - base64.length % 4) % 4)
        const binary = atob(padded)
        const bytes = Uint8Array.from(binary, character => character.charCodeAt(0))
        const value = JSON.parse(new TextDecoder().decode(bytes))
        return typeof value === 'string' && value !== '' ? value : undefined
      } catch {
        return undefined
      }
    }

    /**
     * Navigate from a clicked session reference through the host workspace UI.
     * @param {MouseEvent} event - the document-level click.
     */
    function handleClick(event) {
      if (event.defaultPrevented || event.button !== 0
        || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const target = event.target
      const anchor = target instanceof Element
        ? target.closest(`a[href^="${SCHEME}"]`)
        : null
      if (anchor === null) return
      const sessionId = decodeSessionId(anchor.getAttribute('href') ?? '')
      if (sessionId === undefined) return
      const workspace = ctxRef?.get('uiWorkspace')
      if (workspace === undefined || typeof workspace.openSession !== 'function') return
      event.preventDefault()
      event.stopPropagation()
      try {
        workspace.openSession(sessionId)
      } catch (error) {
        console.error('[dsh-reply-session-references] opening the session failed', error)
      }
    }

    /** Context captured by apply, read lazily so navigation starts whenever clicked. */
    let ctxRef = null

    /**
     * Browser plugin body: install the styles and the delegated click handler.
     * @param {object} ctx - Client plugin context.
     */
    function apply(ctx) {
      ctxRef = ctx
      ctx.effect(() => {
        installStyles()
        return removeStyles
      }, `${CSS_ID}: styles`)
      ctx.effect(() => {
        document.addEventListener('click', handleClick, true)
        return () => document.removeEventListener('click', handleClick, true)
      }, `${CSS_ID}: click navigation`)
      ctx.effect(() => {
        globalThis[DEBUG_KEY] = { version: VERSION, ready: true }
        return () => {
          delete globalThis[DEBUG_KEY]
        }
      }, `${CSS_ID}: marker`)
    }

    return { name: CSS_ID, apply }
  },
})
