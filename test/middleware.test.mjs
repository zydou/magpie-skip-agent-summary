import { test } from "bun:test"
import assert from "node:assert/strict"
import * as mw from "../src/middleware.mjs"
import { SKIP_MODEL } from "../src/names.mjs"

const ASK = "Describe your most recent action in 3-5 words."
const NEW_ASK =
  "<task>\nInspect the gateway middleware\n</task>\n" +
  "<recent_steps>\ndid: Bash - ls internal/gateway\n</recent_steps>\n" +
  "<tools-used-before-summary>Bash</tools-used-before-summary>\n\n" +
  "Describe the agent's most recent action in 3-5 words using present tense (-ing). Name the file or function, not the branch.\n\n" +
  'Previous: "Reading middleware.go" — keep it if the agent is still doing that; otherwise say what is new.\n\n' +
  'Good: "Reading runAgent.ts"\n' +
  'Bad (past tense): "Analyzed the branch diff"\n\n' +
  "Write the label in chinese. Keep technical terms and code identifiers in their original form."

function summary({ model = "claude-sonnet-5", text = ASK, content } = {}) {
  return {
    model,
    max_tokens: 64,
    stream: true,
    messages: [{ role: "user", content: content ?? [{ type: "text", text }] }],
  }
}

function ctx(protocol = "anthropic") {
  return { protocol, state: {} }
}

test("a Claude Code AgentSummary is sent to the local skip model", () => {
  const body = summary()
  const c = ctx()
  const out = mw.onRequest(body, c)
  assert.equal(out, body)
  assert.equal(body.model, SKIP_MODEL)
  assert.equal(c.state.asked, "claude-sonnet-5")
  // the rest of the request is left as it came
  assert.equal(body.max_tokens, 64)
  assert.equal(body.stream, true)
  assert.equal(body.messages[0].content[0].text, ASK)
})

test("Claude Code 2.1.353's <task> AgentSummary prompt is skipped too", () => {
  for (const content of [NEW_ASK, [{ type: "text", text: NEW_ASK }]]) {
    const body = summary({ content })
    const c = ctx()
    const out = mw.onRequest(body, c)
    assert.equal(out, body)
    assert.equal(body.model, SKIP_MODEL)
    assert.equal(c.state.asked, "claude-sonnet-5")
  }
})

test("string content is matched too", () => {
  const body = summary({ content: ASK })
  const c = ctx()
  mw.onRequest(body, c)
  assert.equal(body.model, SKIP_MODEL)
  assert.equal(c.state.asked, "claude-sonnet-5")
})

test("the last part of the last user message must be the ask", () => {
  const cases = {
    "another role last": { ...summary(), messages: [{ role: "user", content: [{ type: "text", text: ASK }] }, { role: "assistant", content: "hi" }] },
    "the last part is not text": summary({ content: [{ type: "text", text: ASK }, { type: "image", source: {} }] }),
    "no 3-5 words": summary({ text: "Describe your most recent action in a sentence." }),
    "no Describe your prefix": summary({ text: "Please describe your most recent action in 3-5 words." }),
    "task wrapper without the summary ask": summary({ text: "<task>\nInspect the gateway\n</task>" }),
    "task wrapper with old wording": summary({ text: "<task>\nDescribe your most recent action in 3-5 words.\n</task>" }),
    "no text": summary({ text: "   " }),
    "no messages": { model: "claude-sonnet-5", max_tokens: 64, messages: [] },
  }
  for (const [name, body] of Object.entries(cases)) {
    const c = ctx()
    assert.equal(mw.onRequest(body, c), undefined, name)
    assert.equal(body.model, "claude-sonnet-5", name)
    assert.equal(c.state.asked, undefined, name)
  }
})

test("a normal user message passes as it is", () => {
  const body = summary({ text: "fix the failing test in src/app.js" })
  const c = ctx()
  assert.equal(mw.onRequest(body, c), undefined)
  assert.equal(body.model, "claude-sonnet-5")
})

test("only Anthropic Messages requests are rewritten", () => {
  for (const protocol of ["chat", "responses", "gemini"]) {
    const body = summary()
    const c = ctx(protocol)
    assert.equal(mw.onRequest(body, c), undefined, protocol)
    assert.equal(body.model, "claude-sonnet-5", protocol)
    assert.equal(c.state.asked, undefined, protocol)
  }
})

test("the reply names the asked model again: whole reply", () => {
  const c = ctx()
  c.state.asked = "claude-opus-5"
  const reply = { id: "m", type: "message", model: "skip", content: [{ type: "text", text: "x" }] }
  const out = mw.onResponse(reply, c)
  assert.equal(out, reply)
  assert.equal(reply.model, "claude-opus-5")
})

test("the reply names the asked model again: streamed message_start", () => {
  const c = ctx()
  c.state.asked = "claude-opus-5"
  const ev = { type: "message_start", message: { id: "m", model: "skip", content: [] } }
  const out = mw.onEvent(ev, c)
  assert.equal(out, ev)
  assert.equal(ev.message.model, "claude-opus-5")
})

test("replies of requests the middleware did not rewrite are left alone", () => {
  const c = ctx()
  const reply = { model: "deepseek-chat" }
  assert.equal(mw.onResponse(reply, c), undefined)
  assert.equal(reply.model, "deepseek-chat")
  const ev = { type: "message_start", message: { model: "deepseek-chat" } }
  assert.equal(mw.onEvent(ev, c), undefined)
  assert.equal(ev.message.model, "deepseek-chat")
})

test("onEvent asks only for message_start", () => {
  assert.deepEqual(mw.events, ["message_start"])
})
