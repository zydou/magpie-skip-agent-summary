// The gateway middleware half: Claude Code asks a model for a sub-agent's
// progress every few seconds of the sub-agent's run, carrying the
// sub-agent's whole context, for a label in its UI only. Earlier versions
// asked "Describe your most recent action in 3-5 words". Since 2.1.353 the
// prompt wraps it as <task>, <recent_steps> and
// <tools-used-before-summary>, then asks "Describe the agent's most recent
// action in 3-5 words using present tense (-ing). Name the file or
// function, not the branch." (with a "Previous:" hint and good/bad
// examples). magpie already detects the earlier form by its content
// (internal/gateway/conversation_kind.go agentSummaryReq). This
// middleware sends either form to the plugin's own local provider model
// (magpie-skip/skip) instead of the model the session uses, so nothing is
// sent upstream; the provider half (src/plugin.mjs) answers them with a
// fixed line.
//
// The middleware sees no User-Agent, so the match is the last user
// message's text. Claude Code is the client that asks it.

import { SKIP_MODEL } from "./names.mjs"

// isAgentSummary matches the last message being the user's, whose last
// part is a text either starting "Describe your " and holding " in 3-5
// words" (magpie's agentSummaryReq), or wrapped in Claude Code 2.1.353's
// <task> form holding "Describe the agent's most recent action in 3-5
// words".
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
  if (ask.startsWith("Describe your ") && ask.includes(" in 3-5 words")) return true
  if (ask.startsWith("Describe the agent's ") && ask.includes(" in 3-5 words")) return true
  return ask.startsWith("<task>") && ask.includes("Describe the agent's most recent action in 3-5 words")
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
