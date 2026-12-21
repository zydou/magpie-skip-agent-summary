# CLAUDE.md

magpie-skip-agent-summary — a magpie plugin that skips Claude Code's sub-agent progress summaries (AgentSummary) at the gateway: a JS middleware routes them to the plugin's own local provider model, whose fetch answers with a fixed line and never touches the network. Public repo: zydou/magpie-skip-agent-summary. User-facing docs live in README.md (Chinese); keep it in sync with behavior changes.

## Commands

- `bun run test` — the whole gate: `bun test`.
- `bun test test/middleware.test.mjs` — one file.
- Release: bump `package.json` version → commit → `git tag vX.Y.Z` → `git push && git push --tags`.

## Architecture

One package with both roles (`package.json` `main` + `magpie.middleware`); Bun runs the plain `.mjs` directly — no build step, no dependencies.

    index.mjs            provider entry (named + default export)
    src/names.mjs        shared constants: provider id, model id, full model id, skip text
    src/plugin.mjs       provider plugin: config (the one Anthropic model),
                         keyless auth, loader whose fetch answers locally
    src/middleware.mjs   gateway middleware (runs in the gateway process, moejs):
                         onRequest reroutes an AgentSummary to SKIP_MODEL,
                         onEvent/onResponse restore the asked model name

## Invariants

- The middleware matches the last user message of either AgentSummary prompt form: the earlier `Describe your ... in 3-5 words` (magpie's `internal/gateway/conversation_kind.go` `agentSummaryReq`), or Claude Code 2.1.353+'s `<task>` / `<recent_steps>` / `<tools-used-before-summary>` wrapper holding `Describe the agent's most recent action in 3-5 words` (also a bare `Describe the agent's ... in 3-5 words`). Last message role `user`, last content part (or a string content) a text. Keep it in step with Claude Code when that changes.
- The middleware only acts on `ctx.protocol === "anthropic"`, and only when `body.model` is a string.
- Provider id `magpie-skip`, model id `skip`, full id `magpie-skip/skip` live in `src/names.mjs` and nowhere else; the middleware rewrites to the full id and the provider's config matches it.
- The provider fetch never touches the network: it returns a finished Anthropic Messages reply — whole JSON, or the standard SSE event sequence (`message_start`, `content_block_start`, `content_block_delta`, `content_block_stop`, `message_delta`, `message_stop`) when `stream` is true — with zero usage and the text `Magpie skips AgentSummary to save tokens`.
- `limit` is `{ context: 0, output: 0 }`: 0 is magpie's "unknown", so no context window or max-output limit is enforced on a model that only answers a fixed line (and an AgentSummary carries the sub-agent's whole conversation). `cost` is 0.
- Login is keyless: the API method sets `keyless: true` and `authorize` returns a fixed local credential; no real key is asked or sent.
- The reply names the model the agent asked for again (`onResponse` and `message_start` in `onEvent`), as magpie's own local answers do (`writeLocalText`); `events` is `["message_start"]`.
- Middleware failure is fail-open (magpie's middleware policy): a file that doesn't load or times out sends the request to its original model as usual.
- A gateway key restricted to models must include `magpie-skip/skip`, since `serve` checks the key against the rewritten model.

## Testing

- Middleware tests run the exported hooks directly as plain JS in Bun.
- Provider tests call `config`/`auth`/`loader.fetch`; the fetch's reply is parsed back (JSON or SSE), including a body given as bytes, an unparseable body and a stubbed `globalThis.fetch` that throws (the fetch makes no network request).

## Conventions

- Conventional Commits; every commit ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.
- `docs:` commits must end the subject with `[skip ci]`.
