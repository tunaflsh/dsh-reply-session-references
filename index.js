/**
 * Host half of the reply session-reference bundle.
 *
 * Registers one model-facing tool, `reference_session`, which lists other
 * sessions (including subagent conversations) and returns the Markdown link an
 * agent pastes into its reply. A short prompt section tells every agent the
 * link format and the exact copying rule. The Client half turns those links
 * into clickable chips; this half never touches the reply text itself.
 *
 * @module dsh-reply-session-references
 */

import { formatSessionReference } from './lib/codec.js'

/** Loader plugin name. */
export const name = 'dsh-reply-session-references'

/** Capability services required by the model-facing tool and prompt section. */
export const inject = ['tools', 'systemPrompt', 'agents', 'sessionReferenceResolver']

/** Candidate count used when a query omits an explicit limit. */
const DEFAULT_LIMIT = 10

/** Largest candidate page accepted from a model call. */
const MAX_LIMIT = 50

/** Cooperative deadline for one discovery call; a hung projection read must not stall the turn. */
const LOOKUP_DEADLINE_MS = 8000

/** How long one successful discovery page may answer repeated calls. */
const LOOKUP_CACHE_TTL_MS = 30_000

/** Maximum cached pages kept across calls. */
const LOOKUP_CACHE_LIMIT = 50

/** Successful candidate pages keyed by agent, query, and limit. */
const pageCache = new Map()

/** Discovery calls already running, so identical concurrent calls share one lookup. */
const inFlight = new Map()

/** Prompt guidance shared by every agent that can call the tool. */
const PROMPT_TEXT = 'To cite another session or a subagent conversation in your reply, '
  + 'call reference_session with an exact session_id when you have one, or with a '
  + 'subagent name from list_agents, then paste the returned Markdown link exactly as given. '
  + 'If you do not have an id or name, ask the user or try a query-only listing; a query may '
  + 'time out in profiles with many sessions. Use it when the user asks you to cite, '
  + 'quote, or point to another conversation, or when your answer depends on one; '
  + 'do not cite the current session. The link destination is a dsh-session: URI, and '
  + 'the Chat view renders it as a clickable session chip. Do not invent session URIs, '
  + 'wrap the link in backticks, or add a leading "@".'

/** Model-facing input contract. */
const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    query: {
      type: 'string',
      description: 'Optional convenience filter by title, id, or working directory. May be slow in profiles with many sessions; prefer an exact session_id.',
    },
    session_id: {
      type: 'string',
      description: 'Exact session id, when known. This is the fast path and takes precedence over subagent and query.',
    },
    subagent: {
      type: 'string',
      description: 'Subagent name from list_agents, for example reviewer/checker. Resolves inside your subagent tree and is fast.',
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: MAX_LIMIT,
      description: `Maximum sessions to list. Defaults to ${DEFAULT_LIMIT}; at most ${MAX_LIMIT}.`,
    },
  },
}

/** Canonical model-facing value: one plain-text block. */
const TEXT_OUTPUT = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: value }],
}

/**
 * Register the tool and its shared model guidance.
 * @param ctx - Host plugin context.
 */
export function apply(ctx) {
  ctx.systemPrompt.section({
    name: 'tool:reply-session-references',
    // After TOOL_SESSION_QUERY (2300); a fixed slot keeps this plugin active on
    // hosts that predate the named order constant.
    order: 2350,
    text: PROMPT_TEXT,
  })

  ctx.tools.register({
    name: 'reference_session',
    description: 'Return a Markdown session reference for your reply. Prefer an exact session_id or a subagent name from list_agents; a title query lists candidates and may be slow in large profiles.',
    parameters: PARAMETERS,
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
    timeoutMs: 12_000,
    execute: (args, exec) => executeReference(ctx, args, exec),
  })
}

/**
 * List candidates or resolve one exact session.
 * @param ctx - Host plugin context.
 * @param args - unvalidated model arguments.
 * @param exec - execution identity, agent, and cancellation signal.
 * @returns model-facing text containing paste-ready Markdown links.
 */
async function executeReference(ctx, args, exec) {
  const input = readArguments(args)
  const agent = exec.agent ?? ctx.agents.currentInitiator()
  if (agent === undefined) {
    throw new Error('reference_session requires an agent session')
  }
  const resolver = ctx.get('sessionReferenceResolver')
  if (resolver === undefined) {
    throw new Error('Session references are unavailable in this profile')
  }
  const signal = exec.signal

  if (input.sessionId !== undefined) {
    if (agent.id === input.sessionId) {
      throw new Error('The current session cannot be referenced from itself')
    }
    const cached = findCachedCandidate(agent.id, input.sessionId)
    if (cached !== undefined) return `${formatSessionReference(cached)}\n`
    const exact = await resolveExact(ctx, agent, input.sessionId, signal)
    if (exact === null) throw new Error(`Session "${input.sessionId}" was not found`)
    if (exact !== undefined) return `${formatSessionReference(exact)}\n`
    const candidates = await lookupCandidates(resolver, agent, input.sessionId, MAX_LIMIT, signal)
    const candidate = candidates.find(item => item.sessionId === input.sessionId)
    if (candidate === undefined) {
      throw new Error(`Session "${input.sessionId}" was not found`)
    }
    return `${formatSessionReference(candidate)}\n`
  }

  if (input.subagent !== undefined) {
    const candidate = await resolveSubagent(ctx, agent, input.subagent, signal)
    return `${formatSessionReference(candidate)}\n`
  }

  const candidates = await lookupCandidates(resolver, agent, input.query, input.limit, signal)
  if (candidates.length === 0) {
    return input.query === '' ? 'No other sessions are available.\n' : 'No matching sessions.\n'
  }
  return `${candidates.map(candidate => {
    const link = `- ${formatSessionReference(candidate)}`
    return candidate.sameWorkspace || candidate.cwd === undefined
      ? link
      : `${link}\n  workspace: ${singleLine(candidate.cwd)}`
  }).join('\n')}\n`
}

/**
 * Resolve one exact session from metadata and its single label projection.
 * This avoids the resolver's all-session labeling for the common
 * "search, then reference the id" flow.
 * @param ctx - Host plugin context.
 * @param agent - requesting agent.
 * @param sessionId - exact target session id.
 * @param signal - caller cancellation.
 * @returns the candidate, null when the corpus has no such session, or
 *   undefined when the fast source is unavailable.
 */
async function resolveExact(ctx, agent, sessionId, signal) {
  const query = ctx.get('sessionQuery')
  if (query === undefined) return undefined
  const deadline = AbortSignal.timeout(LOOKUP_DEADLINE_MS)
  const combined = AbortSignal.any([signal, deadline])
  let records
  try {
    records = await query.listSessions(combined)
  } catch (error) {
    if (deadline.aborted && !signal.aborted) {
      throw new Error(`Session lookup did not finish within ${LOOKUP_DEADLINE_MS / 1000}s. Use a session_id or a subagent name from list_agents, or ask the user for the session link.`)
    }
    throw error
  }
  const record = records.find(item => item.header.id === sessionId)
  if (record === undefined) return null

  const sessions = ctx.get('sessions')
  const projections = ctx.get('sessionProjections')
  const cache = ctx.get('sessionProjectionCache')
  const live = sessions?.get(sessionId)
  let snapshot
  try {
    snapshot = live !== undefined && projections !== undefined
      ? projections.snapshot(live, ['title', 'subagent'])
      : cache?.cachedSnapshot(record.header, ['title', 'subagent'])
  } catch {
    snapshot = undefined
  }
  const label = titleOf(snapshot) ?? String(sessionId)
  const subagent = snapshot?.values.subagent
  return {
    sessionId,
    label,
    displayTitle: subagent === null || subagent === undefined ? label : subagent.label ?? label,
    ...record.header.cwd === undefined ? {} : { cwd: record.header.cwd },
    sameWorkspace: record.header.cwd !== undefined && record.header.cwd === agent.session?.header?.cwd,
    createdAt: record.header.createdAt,
  }
}

/**
 * Read a projection title value.
 * @param snapshot - projection snapshot, when available.
 * @returns its title, or undefined.
 */
function titleOf(snapshot) {
  const title = snapshot?.values.title
  return title === undefined || title === null ? undefined : title
}

/**
 * Resolve a subagent name from the same tree catalog `list_agents` uses.
 * The catalog already carries the child session id, so no all-session label
 * scan is needed.
 * @param ctx - Host plugin context.
 * @param agent - requesting agent.
 * @param name - subagent name or session id from list_agents.
 * @param signal - caller cancellation.
 * @returns the referenced candidate.
 */
async function resolveSubagent(ctx, agent, name, signal) {
  const subagents = ctx.get('subagents')
  if (subagents === undefined) {
    throw new Error('Subagent lookup is unavailable in this profile')
  }
  const deadline = AbortSignal.timeout(LOOKUP_DEADLINE_MS)
  const combined = AbortSignal.any([signal, deadline])
  let entries
  try {
    const root = subagents.rootOf(agent)
    entries = await subagents.listDescendants(root.id, combined)
  } catch (error) {
    if (deadline.aborted && !signal.aborted) {
      throw new Error(`Subagent lookup did not finish within ${LOOKUP_DEADLINE_MS / 1000}s. Use list_agents and retry, or pass an exact session_id.`)
    }
    throw error
  }
  const entry = entries.find(item => item.kind === 'child' && (item.path === name || item.id === name))
  if (entry === undefined) {
    throw new Error(`No subagent named "${name}" is reachable from this agent. Use list_agents to see exact names.`)
  }
  if (entry.id === agent.id) {
    throw new Error('The current session cannot be referenced from itself')
  }
  const cached = findCachedCandidate(agent.id, entry.id)
  const exact = cached ?? await resolveExact(ctx, agent, entry.id, signal)
  if (exact !== null && exact !== undefined) {
    const entryTitle = entry.label ?? entry.path
    return entryTitle === undefined ? exact : { ...exact, label: entryTitle, displayTitle: entryTitle }
  }
  const label = entry.label ?? entry.path ?? name
  return {
    sessionId: entry.id,
    label,
    displayTitle: label,
    sameWorkspace: false,
    createdAt: 0,
  }
}

/**
 * Resolve one discovery page with a cooperative deadline, short cache, and
 * in-flight sharing. The host resolver labels every listed session, so a
 * profile with many large live sessions can take seconds; a reference lookup
 * must fail with guidance instead of stalling the turn indefinitely.
 * @param resolver - host session-reference resolver.
 * @param agent - requesting agent.
 * @param query - title/id/working-directory query.
 * @param limit - maximum candidates.
 * @param signal - caller cancellation.
 * @returns the candidate page.
 */
async function lookupCandidates(resolver, agent, query, limit, signal) {
  const cacheKey = `${agent.id}\u0000${query}\u0000${limit}`
  const cached = readCachedPage(cacheKey)
  if (cached !== undefined) return cached
  const running = inFlight.get(cacheKey)
  if (running !== undefined) return running

  const operation = (async () => {
    const deadline = AbortSignal.timeout(LOOKUP_DEADLINE_MS)
    const combined = AbortSignal.any([signal, deadline])
    try {
      const items = await resolver.listCandidates(agent, query, limit, combined)
      writeCachedPage(cacheKey, agent.id, items)
      return items
    } catch (error) {
      if (deadline.aborted && !signal.aborted) {
        throw new Error(`Session lookup did not finish within ${LOOKUP_DEADLINE_MS / 1000}s. Call reference_session with a session_id or a subagent name from list_agents, or ask the user for the session link.`)
      }
      throw error
    }
  })()
  inFlight.set(cacheKey, operation)
  try {
    return await operation
  } finally {
    inFlight.delete(cacheKey)
  }
}

/**
 * Read one cached page while it is fresh.
 * @param key - cache key.
 * @returns the cached page, or undefined.
 */
function readCachedPage(key) {
  const entry = pageCache.get(key)
  if (entry === undefined) return undefined
  if (Date.now() - entry.at > LOOKUP_CACHE_TTL_MS) {
    pageCache.delete(key)
    return undefined
  }
  return entry.items
}

/**
 * Store one fresh page and keep the cache bounded.
 * @param key - cache key.
 * @param agentId - requesting agent id.
 * @param items - candidate page.
 */
function writeCachedPage(key, agentId, items) {
  pageCache.delete(key)
  pageCache.set(key, { agentId, at: Date.now(), items })
  while (pageCache.size > LOOKUP_CACHE_LIMIT) {
    const oldest = pageCache.keys().next().value
    if (oldest === undefined) break
    pageCache.delete(oldest)
  }
}

/**
 * Find an exact session in any fresh page before paying for another discovery.
 * @param agentId - requesting agent id.
 * @param sessionId - exact session id.
 * @returns the cached candidate, or undefined.
 */
function findCachedCandidate(agentId, sessionId) {
  const now = Date.now()
  for (const [key, entry] of pageCache) {
    if (now - entry.at > LOOKUP_CACHE_TTL_MS) {
      pageCache.delete(key)
      continue
    }
    if (entry.agentId !== agentId) continue
    const candidate = entry.items.find(item => item.sessionId === sessionId)
    if (candidate !== undefined) return candidate
  }
  return undefined
}

/**
 * Collapse one value to a single display line.
 * @param value - path or title text.
 * @returns whitespace-collapsed text.
 */
function singleLine(value) {
  return String(value).replace(/[\u0000-\u001f\u007f]+/gu, ' ').replace(/\s+/gu, ' ').trim()
}

/**
 * Validate the model arguments that the framework forwards unparsed.
 * @param args - unvalidated model arguments.
 * @returns normalized query, optional exact id, and page size.
 */
function readArguments(args) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new Error('reference_session expects an object argument')
  }
  const allowed = new Set(['query', 'session_id', 'sessionId', 'subagent', 'limit'])
  const unknown = Object.keys(args).filter(key => !allowed.has(key))
  if (unknown.length > 0) {
    throw new Error(`reference_session does not accept ${unknown.join(', ')}; use session_id, subagent, query, or limit`)
  }
  const { query, session_id: sessionIdSnake, sessionId, subagent, limit } = args
  if (query !== undefined && typeof query !== 'string') {
    throw new Error('reference_session query must be a string')
  }
  if (subagent !== undefined && (typeof subagent !== 'string' || subagent.trim() === '')) {
    throw new Error('reference_session subagent must be a non-empty string')
  }
  if (sessionIdSnake !== undefined && typeof sessionIdSnake !== 'string') {
    throw new Error('reference_session session_id must be a string')
  }
  if (sessionId !== undefined && typeof sessionId !== 'string') {
    throw new Error('reference_session sessionId must be a string')
  }
  if (sessionIdSnake !== undefined && sessionId !== undefined && sessionIdSnake !== sessionId) {
    throw new Error('reference_session received conflicting session_id and sessionId')
  }
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT)) {
    throw new Error(`reference_session limit must be an integer from 1 to ${MAX_LIMIT}`)
  }
  const rawId = sessionIdSnake ?? sessionId
  if (rawId !== undefined && rawId.trim() === '') {
    throw new Error('reference_session session_id must be a non-empty string')
  }
  return {
    query: query?.trim() ?? '',
    sessionId: rawId?.trim(),
    subagent: subagent?.trim(),
    limit: limit ?? DEFAULT_LIMIT,
  }
}
