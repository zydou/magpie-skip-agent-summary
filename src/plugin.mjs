// The provider plugin half: a local provider, magpie-skip, whose one
// model (skip) answers Claude Code's AgentSummary requests with a fixed
// line. It is the answering half of this plugin; the gateway middleware
// (src/middleware.mjs, package.json magpie.middleware) routes those
// requests here (magpie-skip/skip).
//
// Nothing here touches the network: the base URL declared below is never
// called, and the loader's fetch answers by itself.

import { PROVIDER_ID, MODEL_ID, SKIP_TEXT } from "./names.mjs"

export const API_BASE = "http://127.0.0.1:1/v1"

export async function SkipAgentSummaryPlugin() {
  return {
    async config(cfg) {
      cfg.provider ??= {}
      cfg.provider[PROVIDER_ID] ??= {
        name: "Magpie Skip",
        // Anthropic's Messages API: the gateway hands the agent's own
        // Anthropic request to this plugin's fetch as it is.
        npm: "@ai-sdk/anthropic",
        // A base that is never reached: the fetch answers by itself.
        api: API_BASE,
        models: {
          [MODEL_ID]: {
            name: "Skip agent summaries",
            // 0 is magpie's "unknown": no window or output limit is
            // enforced, which is right for a model that only answers with
            // a fixed line and carries a sub-agent's whole conversation.
            limit: { context: 0, output: 0 },
            cost: { input: 0, output: 0 },
          },
        },
      }
    },

    auth: {
      provider: PROVIDER_ID,
      methods: [
        {
          type: "api",
          label: "Local (no key)",
          keyless: true,
          authorize: async () => ({ type: "success", key: "local" }),
        },
      ],
      async loader() {
        return { baseURL: API_BASE, apiKey: "local", fetch: skipFetch }
      },
    },
  }
}

// skipFetch answers a request without sending it anywhere: a finished
// Anthropic Messages reply with one text block, whole or streamed as the
// request asked, with zero usage.
export async function skipFetch(_url, init) {
  const req = requestOf(init)
  const model = typeof req.model === "string" && req.model ? req.model : MODEL_ID
  if (!req.stream) {
    return Response.json({
      id: "msg_magpie_skip",
      type: "message",
      role: "assistant",
      model,
      content: [{ type: "text", text: SKIP_TEXT }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    })
  }
  const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
  const body = [
    event("message_start", {
      type: "message_start",
      message: {
        id: "msg_magpie_skip",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    }),
    event("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
    event("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: SKIP_TEXT } }),
    event("content_block_stop", { type: "content_block_stop", index: 0 }),
    event("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 0 } }),
    event("message_stop", { type: "message_stop" }),
  ].join("")
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } })
}

// The host hands a UTF-8 body over as a string and anything else as
// bytes. A body that isn't JSON is answered the same way, with MODEL_ID.
function requestOf(init) {
  const raw = init && init.body
  let text = "{}"
  if (typeof raw === "string") text = raw
  else if (raw instanceof Uint8Array) text = new TextDecoder().decode(raw)
  else if (raw instanceof ArrayBuffer) text = new TextDecoder().decode(new Uint8Array(raw))
  try {
    const v = JSON.parse(text)
    return v && typeof v === "object" ? v : {}
  } catch {
    return {}
  }
}
