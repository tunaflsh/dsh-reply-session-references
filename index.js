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

/** Prompt guidance shared by every agent that can call the tool. */
const PROMPT_TEXT = 'To cite another session or a subagent conversation in your reply, '
  + 'call reference_session and paste the Markdown link it returns exactly as given. '
  + 'Use it when the user asks you to cite, quote, or point to another conversation, '
  + 'or when your answer depends on one; do not cite the current session. '
  + 'The link destination is a dsh-session: URI, and the Chat view renders it as a '
  + 'clickable session chip. Do not invent session URIs, wrap the link in backticks, '
  + 'or add a leading "@".'

/** Model-facing input contract. */
const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    query: {
      type: 'string',
      description: 'Case-insensitive text matched against session title, id, and working directory. Omit to list sessions.',
    },
    session_id: {
      type: 'string',
      description: 'Exact session id to reference, usually found by searching sessions first. Takes precedence over query.',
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
    description: 'Find another session, including a subagent conversation, and return a Markdown session reference for your reply.',
    parameters: PARAMETERS,
    output: TEXT_OUTPUT,
    isConcurrencySafe: () => true,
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
    const candidates = await resolver.listCandidates(agent, input.sessionId, MAX_LIMIT, signal)
    const candidate = candidates.find(item => item.sessionId === input.sessionId)
    if (candidate === undefined) {
      if (agent.id === input.sessionId) {
        throw new Error('The current session cannot be referenced from itself')
      }
      throw new Error(`Session "${input.sessionId}" was not found`)
    }
    return `${formatSessionReference(candidate)}\n`
  }

  const candidates = await resolver.listCandidates(agent, input.query, input.limit, signal)
  if (candidates.length === 0) {
    return input.query === '' ? 'No other sessions are available.\n' : 'No matching sessions.\n'
  }
  return `${candidates.map(candidate => {
    const location = candidate.sameWorkspace || candidate.cwd === undefined
      ? ''
      : ` (workspace: ${singleLine(candidate.cwd)})`
    return `- ${formatSessionReference(candidate)}${location}`
  }).join('\n')}\n`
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
  const allowed = new Set(['query', 'session_id', 'sessionId', 'limit'])
  const unknown = Object.keys(args).filter(key => !allowed.has(key))
  if (unknown.length > 0) {
    throw new Error(`reference_session does not accept ${unknown.join(', ')}; use query, session_id, or limit`)
  }
  const { query, session_id: sessionIdSnake, sessionId, limit } = args
  if (query !== undefined && typeof query !== 'string') {
    throw new Error('reference_session query must be a string')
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
    limit: limit ?? DEFAULT_LIMIT,
  }
}
