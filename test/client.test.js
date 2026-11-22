import assert from 'node:assert/strict'
import test from 'node:test'

/**
 * Minimal DOM/loader harness for the client half. The module only uses
 * `document.createElement`, `document.head.appendChild`, querySelector for its
 * own style tag, document pointer listeners, `Element.closest`, and `atob`.
 */
const listeners = []
const styles = []
let loaded

globalThis.window = {
  __ModuleLoader__: {
    load(definition) {
      loaded = definition
    },
  },
}

globalThis.document = {
  head: {
    appendChild(node) {
      styles.push(node)
    },
  },
  createElement(tag) {
    return {
      tag,
      dataset: {},
      textContent: '',
      remove() {
        this.removed = true
        const index = styles.indexOf(this)
        if (index >= 0) styles.splice(index, 1)
      },
    }
  },
  querySelector(selector) {
    return selector.includes('data-dsh-css') ? styles[0] ?? null : null
  },
  addEventListener(type, handler, capture) {
    listeners.push({ type, handler, capture })
  },
  removeEventListener(type, handler) {
    const index = listeners.findIndex(item => item.type === type && item.handler === handler)
    if (index >= 0) listeners.splice(index, 1)
  },
}

globalThis.Element = class Element {
  constructor(href) {
    this.href = href
  }

  closest() {
    return this
  }

  getAttribute(name) {
    return name === 'href' ? this.href : null
  }
}

await import('../client.js')

const plugin = loaded.factory()

/** Encode a session id the way the Host tool does. */
function encode(sessionId) {
  return `dsh-session:${Buffer.from(JSON.stringify(sessionId), 'utf8').toString('base64url')}`
}

/**
 * Apply the plugin against a fresh fake context.
 * @returns {opened, stop} opened session ids and a teardown that runs every effect cleanup.
 */
function startPlugin() {
  const opened = []
  const cleanups = []
  plugin.apply({
    effect(callback) {
      cleanups.push(callback())
    },
    get(name) {
      return name === 'uiWorkspace' ? { openSession: id => opened.push(id) } : undefined
    },
  })
  return {
    opened,
    stop() {
      for (const cleanup of cleanups.splice(0)) cleanup()
    },
  }
}

/** Build one synthetic pointer event for the delegated handler. */
function pointerEvent(href, overrides = {}) {
  return {
    defaultPrevented: false,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    target: new Element(href),
    prevented: false,
    stopped: false,
    preventDefault() { this.prevented = true },
    stopPropagation() { this.stopped = true },
    ...overrides,
  }
}

/** Find the live delegated handler for one event type. */
function handlerFor(type) {
  return listeners.find(item => item.type === type)?.handler
}

test('loads as the package client factory', () => {
  assert.equal(loaded.id, 'dsh-reply-session-references')
  assert.equal(plugin.name, 'dsh-reply-session-references')
  assert.equal(typeof plugin.apply, 'function')
})

test('installs the chip stylesheet and capturing pointer handlers', () => {
  const { opened, stop } = startPlugin()
  assert.equal(styles.length, 1)
  const styleTag = styles[0]
  assert.match(styleTag.textContent, /a\[href\^="dsh-session:"\]\[href\]/)
  assert.match(styleTag.textContent, /a\[href\^="dsh-session:"\]\[href\] > svg/)
  assert.match(styleTag.textContent, /mask:/)
  assert.equal(listeners.find(item => item.type === 'click').capture, true)
  assert.equal(listeners.some(item => item.type === 'auxclick'), true)

  const event = pointerEvent(encode('session-xyz'))
  handlerFor('click')(event)
  assert.deepEqual(opened, ['session-xyz'])
  assert.equal(event.prevented, true)
  assert.equal(event.stopped, true)

  stop()
  assert.equal(listeners.length, 0)
  assert.equal(styleTag.removed, true)
})

test('ignores malformed URIs and does not navigate on modified clicks', () => {
  const { opened, stop } = startPlugin()
  const click = handlerFor('click')
  click(pointerEvent('dsh-session:not-json'))
  click(pointerEvent(`${encode('session-xyz').slice(0, -1)}!`))
  assert.deepEqual(opened, [])

  const modified = pointerEvent(encode('session-xyz'), { metaKey: true })
  click(modified)
  assert.deepEqual(opened, [])
  assert.equal(modified.prevented, true, 'a custom scheme must never reach the browser')
  stop()
})

test('rejects a non-canonical payload whose trailing bits decode the same value', () => {
  const { opened, stop } = startPlugin()
  const canonical = encode('abc').slice('dsh-session:'.length)
  handlerFor('click')(pointerEvent(`dsh-session:${canonical.slice(0, -1)}J`))
  assert.deepEqual(opened, [])
  stop()
})

test('swallows middle-click on a session reference', () => {
  const { opened, stop } = startPlugin()
  const event = pointerEvent(encode('session-xyz'), { button: 1 })
  handlerFor('auxclick')(event)
  assert.equal(event.prevented, true)
  assert.equal(event.stopped, true)
  assert.deepEqual(opened, [])
  stop()
})
