import { test } from "bun:test"
import assert from "node:assert/strict"
import { SkipAgentSummaryPlugin } from "../index.mjs"
import { API_BASE, skipFetch } from "../src/plugin.mjs"
import { MODEL_ID, PROVIDER_ID, SKIP_MODEL, SKIP_TEXT } from "../src/names.mjs"

async function loaded() {
  const plugin = await SkipAgentSummaryPlugin()
  const cfg = {}
  await plugin.config(cfg)
  const loader = await plugin.auth.loader(async () => ({ key: "local" }))
  return { plugin, cfg, loader }
}

function ask(model, stream) {
  return JSON.stringify({
    model,
    max_tokens: 64,
    stream,
    messages: [{ role: "user", content: [{ type: "text", text: "Describe your most recent action in 3-5 words." }] }],
  })
}

test("config declares one local Anthropic model, magpie-skip/skip", async () => {
  const { cfg } = await loaded()
  const p = cfg.provider[PROVIDER_ID]
  assert.ok(p, "the provider is declared")
  assert.equal(p.npm, "@ai-sdk/anthropic")
  assert.equal(p.api, API_BASE)
  const models = Object.keys(p.models)
  assert.deepEqual(models, [MODEL_ID])
  assert.equal(`${PROVIDER_ID}/${models[0]}`, SKIP_MODEL)
  const m = p.models[MODEL_ID]
  assert.deepEqual(m.limit, { context: 0, output: 0 })
  assert.deepEqual(m.cost, { input: 0, output: 0 })
})

test("auth is keyless and its loader returns the local fetch", async () => {
  const { plugin, loader } = await loaded()
  assert.equal(plugin.auth.provider, PROVIDER_ID)
  assert.equal(plugin.auth.methods.length, 1)
  const method = plugin.auth.methods[0]
  assert.equal(method.type, "api")
  assert.equal(method.keyless, true)
  assert.deepEqual(await method.authorize({}), { type: "success", key: "local" })
  assert.equal(loader.baseURL, API_BASE)
  assert.equal(typeof loader.fetch, "function")
  assert.equal(loader.fetch, skipFetch)
})

test("a whole reply is a finished Anthropic message with the fixed line", async () => {
  const { loader } = await loaded()
  const res = await loader.fetch(`${API_BASE}/messages`, { method: "POST", body: ask("skip", false) })
  assert.equal(res.status, 200)
  assert.match(res.headers.get("content-type"), /application\/json/)
  const got = await res.json()
  assert.equal(got.type, "message")
  assert.equal(got.role, "assistant")
  assert.equal(got.model, "skip")
  assert.equal(got.stop_reason, "end_turn")
  assert.deepEqual(got.content, [{ type: "text", text: SKIP_TEXT }])
  assert.deepEqual(got.usage, { input_tokens: 0, output_tokens: 0 })
})

test("a streamed reply is the Anthropic SSE event sequence with the fixed text", async () => {
  const { loader } = await loaded()
  const res = await loader.fetch(`${API_BASE}/messages`, { method: "POST", body: ask("skip", true) })
  assert.equal(res.status, 200)
  assert.match(res.headers.get("content-type"), /text\/event-stream/)
  const raw = await res.text()
  const events = raw
    .trim()
    .split("\n\n")
    .map((block) => {
      const [nameLine, dataLine] = block.split("\n")
      return { name: nameLine.replace(/^event: /, ""), data: JSON.parse(dataLine.replace(/^data: /, "")) }
    })
  assert.deepEqual(
    events.map((e) => e.name),
    ["message_start", "content_block_start", "content_block_delta", "content_block_stop", "message_delta", "message_stop"],
  )
  const start = events[0].data
  assert.equal(start.type, "message_start")
  assert.equal(start.message.role, "assistant")
  assert.equal(start.message.model, "skip")
  assert.deepEqual(start.message.content, [])
  assert.deepEqual(start.message.usage, { input_tokens: 0, output_tokens: 0 })
  assert.equal(events[1].data.content_block.type, "text")
  assert.equal(events[2].data.delta.type, "text_delta")
  assert.equal(events[2].data.delta.text, SKIP_TEXT)
  assert.equal(events[4].data.delta.stop_reason, "end_turn")
  assert.deepEqual(events[4].data.usage, { output_tokens: 0 })
  assert.equal(events[5].data.type, "message_stop")
})

test("a body given as bytes is read as well", async () => {
  const { loader } = await loaded()
  const res = await loader.fetch(`${API_BASE}/messages`, {
    method: "POST",
    body: new TextEncoder().encode(ask("skip", false)),
  })
  const got = await res.json()
  assert.equal(got.content[0].text, SKIP_TEXT)
})

test("a body that isn't JSON still gets the fixed line, under the model id", async () => {
  const { loader } = await loaded()
  const res = await loader.fetch(`${API_BASE}/messages`, { method: "POST", body: "{not json" })
  const got = await res.json()
  assert.equal(got.content[0].text, SKIP_TEXT)
  assert.equal(got.model, MODEL_ID)
})

test("the fetch makes no network request", async () => {
  const { loader } = await loaded()
  const had = globalThis.fetch
  globalThis.fetch = () => {
    throw new Error("the skip fetch must not reach the network")
  }
  try {
    const res = await loader.fetch(`${API_BASE}/messages`, { method: "POST", body: ask("skip", true) })
    assert.equal(res.status, 200)
    await res.text()
  } finally {
    globalThis.fetch = had
  }
})
