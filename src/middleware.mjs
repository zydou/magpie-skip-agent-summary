// The gateway middleware half: Claude Code asks a model for a sub-agent's
// progress ("Describe your most recent action in 3-5 words") every few
// seconds of the sub-agent's run, carrying the sub-agent's whole
// conversation, for a label in its UI only. magpie already detects those
// requests by their content (internal/gateway/conversation_kind.go
// agentSummaryReq) and records them as agent_summary_inferred. This
// middleware sends them to the plugin's own local provider model
// (magpie-skip/skip) instead of the model the session uses, so nothing is
// sent upstream; the provider half (src/plugin.mjs) answers them with a
// fixed line.
//
// The middleware sees no User-Agent, so the match is the same last user
// message magpie's detector uses: "Describe your ... in 3-5 words".
// Claude Code is the client that asks it.

import { SKIP_MODEL } from "./names.mjs"

// isAgentSummary mirrors magpie's agentSummaryReq: the last message is
// the user's, and its last part is a text that starts "Describe your "
// and holds " in 3-5 words".
export function isAgentSummary(body) {
  const msgs = body && body.messages
  if (!Array.isArray(msgs) || msgs.length === 0) return false
  const last = msgs[msgs.length - 1]
  if (!last || last.role !== "user") return false
  let part
  if (typeof last.content === "string") part = { type: "text", text: last.content }
  else if (Array.isArray(last.content) && last.content.length > 0) part = last.content[last.content.length - 1]
  if (!part || part.type !== "text" || typeof part.text !== "string") return false
  const ask = part.text.trim()
  return ask.startsWith("Describe your ") && ask.includes(" in 3-5 words")
}

export function onRequest(body, ctx) {
  if (!ctx || ctx.protocol !== "anthropic") return
  if (!body || typeof body !== "object" || typeof body.model !== "string") return
  if (!isAgentSummary(body)) return
  ctx.state.asked = body.model
  body.model = SKIP_MODEL
  return body
}

// Name the model the agent asked for in the reply again, as magpie's own
// local answers do (writeLocalText): Claude Code reads a model's name back.
export const events = ["message_start"]

export function onEvent(ev, ctx) {
  const asked = ctx && ctx.state && ctx.state.asked
  if (!asked) return
  if (ev && ev.type === "message_start" && ev.message && typeof ev.message.model === "string") {
    ev.message.model = asked
    return ev
  }
}

export function onResponse(body, ctx) {
  const asked = ctx && ctx.state && ctx.state.asked
  if (!asked) return
  if (body && typeof body.model === "string") {
    body.model = asked
    return body
  }
}
