import assert from 'node:assert/strict'
import test from 'node:test'

import { apply } from '../index.js'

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

let agentSequence = 0

function harness({ found = candidates, error, fast = false, subagents = [] } = {}) {
  agentSequence += 1
  const agent = {
    id: `current-session-${agentSequence}`,
    session: { header: { cwd: '/work/app' } },
  }
  const tools = {}
  const sections = []
  let calls = 0
  const resolver = {
    async listCandidates(_agent, query, limit) {
      calls += 1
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
    get(name) {
      if (name === 'sessionReferenceResolver') return resolver
      if (!fast) return undefined
      if (name === 'sessionQuery') {
        return {
          async listSessions() {
            return found.map(candidate => ({
              header: { id: candidate.sessionId, cwd: candidate.cwd, createdAt: candidate.createdAt },
            }))
          },
        }
      }
      if (name === 'sessions') return { get: () => undefined }
      if (name === 'subagents') {
        return {
          rootOf: () => ({ id: 'root-session' }),
          async listDescendants() { return subagents },
        }
      }
      if (name === 'sessionProjectionCache') {
        return {
          cachedSnapshot(header) {
            const candidate = found.find(item => item.sessionId === header.id)
            return { values: { title: candidate?.displayTitle ?? candidate?.label, subagent: null } }
          },
        }
      }
      return undefined
    },
  }
  apply(ctx)
  return {
    tools,
    sections,
    tool: tools.reference_session,
    agent,
    calls: () => calls,
    exec: args => ({ agent, signal: new AbortController().signal, arguments: args }),
  }
}

test('registers the reference_session tool and its prompt guidance', () => {
  const { tool, sections } = harness()
  assert.equal(typeof tool, 'object')
  assert.equal(tool.name, 'reference_session')
  assert.equal(sections.length, 1)
  assert.match(sections[0].text, /reference_session/)
})

test('lists candidates as paste-ready links with a workspace hint on its own line', async () => {
  const { tool, exec } = harness()
  const text = await tool.execute({ query: '' }, exec({ query: '' }))
  assert.match(text, /^- \[Fix the login flow\]\(dsh-session:[A-Za-z0-9_-]+\)$/m)
  assert.match(text, /^  workspace: \/work\/other$/m)
})

test('resolves one exact session id', async () => {
  const { tool, exec } = harness()
  const text = await tool.execute({ session_id: 'child-session' }, exec({ session_id: 'child-session' }))
  assert.equal(text, `[Fix the login flow](dsh-session:${Buffer.from('"child-session"').toString('base64url')})\n`)
})

test('accepts the camelCase sessionId alias', async () => {
  const { tool, exec } = harness()
  const text = await tool.execute({ sessionId: 'other-session' }, exec({ sessionId: 'other-session' }))
  assert.match(text, /^\[Other workspace\]/)
})

test('caches one discovery page for repeated identical calls', async () => {
  const { tool, exec, calls } = harness()
  await tool.execute({ query: 'login' }, exec({ query: 'login' }))
  await tool.execute({ query: 'login' }, exec({ query: 'login' }))
  assert.equal(calls(), 1)
})

test('answers an exact id from a cached listing', async () => {
  const { tool, exec, calls } = harness()
  await tool.execute({ query: '' }, exec({ query: '' }))
  const text = await tool.execute({ session_id: 'other-session' }, exec({ session_id: 'other-session' }))
  assert.match(text, /^\[Other workspace\]/)
  assert.equal(calls(), 1)
})

test('answers an exact id from one label projection without the resolver', async () => {
  const { tool, exec, calls } = harness({ fast: true })
  const text = await tool.execute({ session_id: 'child-session' }, exec({ session_id: 'child-session' }))
  assert.match(text, /^\[Fix the login flow\]/)
  assert.equal(calls(), 0)
})

test('resolves a subagent name from the list_agents catalog without the resolver', async () => {
  const { tool, exec, calls } = harness({
    fast: true,
    subagents: [{
      kind: 'child',
      id: 'child-session',
      path: 'silhouette-mod',
      label: 'Standalone silhouette mod',
      mode: 'continuable',
      activity: 'inactive',
      hasChildren: false,
    }],
  })
  const text = await tool.execute({ subagent: 'silhouette-mod' }, exec({ subagent: 'silhouette-mod' }))
  assert.match(text, /^\[Standalone silhouette mod\]\(dsh-session:/)
  assert.equal(calls(), 0)
})

test('rejects an unknown subagent name', async () => {
  const { tool, exec, calls } = harness({ fast: true })
  await assert.rejects(
    tool.execute({ subagent: 'missing-agent' }, exec({ subagent: 'missing-agent' })),
    /No subagent named "missing-agent"/,
  )
  assert.equal(calls(), 0)
})

test('rejects unknown keys, conflicting aliases, and an empty id', async () => {
  const { tool, exec } = harness()
  await assert.rejects(
    tool.execute({ id: 'child-session' }, exec({ id: 'child-session' })),
    /does not accept id/,
  )
  await assert.rejects(
    tool.execute({ session_id: 'a', sessionId: 'b' }, exec({ session_id: 'a', sessionId: 'b' })),
    /conflicting/,
  )
  await assert.rejects(
    tool.execute({ session_id: '   ' }, exec({ session_id: '   ' })),
    /non-empty/,
  )
})

test('reports an unknown or self session id', async () => {
  const { tool, exec, agent } = harness()
  await assert.rejects(
    tool.execute({ session_id: 'missing' }, exec({ session_id: 'missing' })),
    /was not found/,
  )
  await assert.rejects(
    tool.execute({ session_id: agent.id }, exec({ session_id: agent.id })),
    /cannot be referenced from itself/,
  )
})

test('rejects an invalid limit', async () => {
  const { tool, exec } = harness()
  await assert.rejects(
    tool.execute({ limit: 0 }, exec({ limit: 0 })),
    /limit must be an integer/,
  )
})
