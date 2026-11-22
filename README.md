# dsh-reply-session-references

Lets an agent cite another session — including a subagent conversation — inside its
reply, rendered as the same session chip DSH uses for user-message `@` mentions and
clickable to open the cited session.

> The workspace directory is named `dsh-session-reference`; the package is named
> `dsh-reply-session-references` to avoid confusion with the built-in
> `@deepseek-ai/dsh-session-reference` service it consumes.

The plugin never rewrites the session log and never replaces a built-in Chat slot. It
adds one Host tool plus one small Client module:

- **Host**: the `reference_session` tool resolves an exact session id, a
  `list_agents` subagent name, or a title query, and returns paste-ready Markdown
  links in the canonical `dsh-session:` URI form. A short system-prompt section
  tells agents how to use it.
- **Client**: a stylesheet turns `a[href^="dsh-session:"]` inside rendered Markdown
  into the host's session-chip appearance, and one delegated click listener calls
  `uiWorkspace.openSession(sessionId)`.

## Use

Ask the agent to reference a session, or let it decide. The fast paths are:

- an exact id you already have (for example from the user):

```json
{ "session_id": "01J..." }
```

- a subagent name from `list_agents`:

```json
{ "subagent": "silhouette-mod" }
```

`list_agents` exposes names, not session ids. The plugin resolves the name
through the same subagent catalog `list_agents` reads, then labels that one
session. A convenience query lists matching titles, ids, and working
directories:

```json
{ "query": "release notes" }
```

The query path labels every listed session, so it is bounded by an 8-second
deadline in large profiles; the exact-id and subagent paths resolve one
session only.

The tool returns links such as:

```markdown
- [Release notes review](dsh-session:eyJ...)
```

Pasting the link into the reply makes it render as a chip:

> Reviewed in [Release notes review](dsh-session:eyJ...) — the decisions there still hold.

Clicking the chip opens that session in the main conversation. Subagent conversations
work the same way; the label prefers the subagent's durable creation label.

## Link form

The tool deliberately emits `[title](dsh-session:…)` without the leading `@` that
user-facing mentions use. The Assistant Markdown renderer would display that `@`
literally before the chip. The URI payload is identical to the host codec, so other
DSH tooling can decode it normally.

## Limitations

- Requires the host `sessionReferenceResolver` service (the same service that
  powers user `@session` mentions). A profile that omits it keeps the plugin
  inactive instead of registering a broken tool.
- The agent must paste the returned link unchanged. The plugin does not scan plain
  session names, bare ids, or invented URIs.
- Discovery labels every listed session. A lookup that exceeds 8 seconds returns
  guidance to find the id with session search and retry by `session_id`; successful
  pages are cached for 30 seconds.
- Only rendered Markdown links are styled. Queued previews, the composer, and raw
  tool output are not conversation surfaces.
- A link whose URI does not decode keeps the chip styling but does nothing on click.
  The tool never produces one.
- Clicking requires the Web workspace navigation service; a composition without it
  keeps the styled link but does not navigate.
- Disabling the plugin removes the tool and the stylesheet. Existing links keep the
  default Markdown link appearance and no longer open the session.

## Development

```sh
node --check index.js
node --check client.js
node --check lib/codec.js
node --test "test/*.test.js"
```

Install the directory as a local bundle with **Plugins → Add plugin**, or through
`plugin_manager` `install_bundle` with this directory as the target.

Built and host-tested against DSH `0.2.2-rc.5` (`web` Client, `desktop` profile).
The Host tool, URI codec, and click path are covered by the live session and the
test harness above; rendered pixels were not visually verified in this environment.
