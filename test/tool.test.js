import assert from 'node:assert/strict'
import test from 'node:test'

import { apply } from '../index.js'

const agent = { id: 'current-session' }

const candidates = [
  {
    sessionId: 'child-session',
    label: 'Child',
    displayTitle: 'Fix the login flow',
    cwd: '/work/app',
    sameWorkspace: true,
    createdAt: 1,
  },
  {
    sessionId: 'other-session',
    label: 'Other workspace',
    cwd: '/work/other',
    sameWorkspace: false,
    createdAt: 2,
  },
]

function harness({ found = candidates, error } = {}) {
  const tools = {}
  const sections = []
  const resolver = {
    async listCandidates(_agent, query, limit) {
      if (error !== undefined) throw error
      const matched = query === ''
        ? found
        : found.filter(candidate => candidate.sessionId === query
          || candidate.label.toLowerCase().includes(query.toLowerCase())
          || (candidate.displayTitle ?? '').toLowerCase().includes(query.toLowerCase()))
      return matched.slice(0, limit)
    },
  }
  const ctx = {
    agents: { currentInitiator: () => agent },
    systemPrompt: { section: section => sections.push(section) },
    tools: { register: definition => { tools[definition.name] = definition } },
    get: name => name === 'sessionReferenceResolver' ? resolver : undefined,
  }
  apply(ctx)
  return { tools, sections, tool: tools.reference_session }
}

function execution(args) {
  return { agent, signal: new AbortController().signal, arguments: args }
}

test('registers the reference_session tool and its prompt guidance', () => {
  const { tool, sections } = harness()
  assert.equal(typeof tool, 'object')
  assert.equal(tool.name, 'reference_session')
  assert.equal(sections.length, 1)
  assert.match(sections[0].text, /reference_session/)
})

test('lists candidates as paste-ready links with a workspace hint', async () => {
  const { tool } = harness()
  const text = await tool.execute({ query: '' }, execution({ query: '' }))
  assert.match(text, /^- \[Fix the login flow\]\(dsh-session:[A-Za-z0-9_-]+\)$/m)
  assert.match(text, /^  workspace: \/work\/other$/m)
})

test('resolves one exact session id', async () => {
  const { tool } = harness()
  const text = await tool.execute({ session_id: 'child-session' }, execution({ session_id: 'child-session' }))
  assert.equal(text, `[Fix the login flow](dsh-session:${Buffer.from('"child-session"').toString('base64url')})\n`)
})

test('accepts the camelCase sessionId alias', async () => {
  const { tool } = harness()
  const text = await tool.execute({ sessionId: 'other-session' }, execution({ sessionId: 'other-session' }))
  assert.match(text, /^\[Other workspace\]/)
})

test('rejects unknown keys, conflicting aliases, and an empty id', async () => {
  const { tool } = harness()
  await assert.rejects(
    tool.execute({ id: 'child-session' }, execution({ id: 'child-session' })),
    /does not accept id/,
  )
  await assert.rejects(
    tool.execute({ session_id: 'a', sessionId: 'b' }, execution({ session_id: 'a', sessionId: 'b' })),
    /conflicting/,
  )
  await assert.rejects(
    tool.execute({ session_id: '   ' }, execution({ session_id: '   ' })),
    /non-empty/,
  )
})

test('reports an unknown or self session id', async () => {
  const { tool } = harness()
  await assert.rejects(
    tool.execute({ session_id: 'missing' }, execution({ session_id: 'missing' })),
    /was not found/,
  )
  await assert.rejects(
    tool.execute({ session_id: 'current-session' }, execution({ session_id: 'current-session' })),
    /cannot be referenced from itself/,
  )
})

test('rejects an invalid limit', async () => {
  const { tool } = harness()
  await assert.rejects(
    tool.execute({ limit: 0 }, execution({ limit: 0 })),
    /limit must be an integer/,
  )
})
