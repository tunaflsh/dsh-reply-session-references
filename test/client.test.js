import assert from 'node:assert/strict'
import test from 'node:test'

/**
 * Minimal DOM/loader harness for the client half. The module only uses
 * `document.createElement`, `document.head.appendChild`, querySelector for its
 * own style tag, one document click listener, `Element.closest`, and `atob`.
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

function encode(sessionId) {
  return `dsh-session:${Buffer.from(JSON.stringify(sessionId), 'utf8').toString('base64url')}`
}

test('loads as the package client factory', () => {
  assert.equal(loaded.id, 'dsh-reply-session-references')
  assert.equal(plugin.name, 'dsh-reply-session-references')
  assert.equal(typeof plugin.apply, 'function')
})

test('installs the stylesheet and one capturing click listener', () => {
  const cleanups = []
  const opened = []
  plugin.apply({
    effect(callback) {
      cleanups.push(callback())
    },
    get(name) {
      return name === 'uiWorkspace' ? { openSession: id => opened.push(id) } : undefined
    },
  })
  assert.equal(styles.length, 1)
  const styleTag = styles[0]
  assert.match(styleTag.textContent, /a\[href\^="dsh-session:"\]/)
  assert.match(styleTag.textContent, /mask:/)
  const click = listeners.find(item => item.type === 'click')
  assert.equal(click.capture, true)

  const event = {
    defaultPrevented: false,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    target: new Element(encode('session-xyz')),
    prevented: false,
    stopped: false,
    preventDefault() { this.prevented = true },
    stopPropagation() { this.stopped = true },
  }
  click.handler(event)
  assert.deepEqual(opened, ['session-xyz'])
  assert.equal(event.prevented, true)
  assert.equal(event.stopped, true)

  for (const cleanup of cleanups) cleanup()
  assert.equal(listeners.some(item => item.type === 'click'), false)
  assert.equal(styleTag.removed, true)
})

test('ignores malformed URIs and modified clicks', () => {
  const opened = []
  plugin.apply({
    effect(callback) {
      callback()
    },
    get(name) {
      return name === 'uiWorkspace' ? { openSession: id => opened.push(id) } : undefined
    },
  })
  const click = listeners.find(item => item.type === 'click')
  const event = href => ({
    defaultPrevented: false,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    target: new Element(href),
    preventDefault() {},
    stopPropagation() {},
  })
  click.handler(event('dsh-session:not-json'))
  click.handler(event(`${encode('session-xyz').slice(0, -1)}!`))
  assert.deepEqual(opened, [])
  const modified = event(encode('session-xyz'))
  modified.metaKey = true
  click.handler(modified)
  assert.deepEqual(opened, [])
})
