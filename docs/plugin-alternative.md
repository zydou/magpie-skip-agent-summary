# skip-claude-agent-summary：能否改用 magpie 插件实现（调研报告）

- 日期：2026-12-21
- 对象：`skip-claude-agent-summary/diff.patch` 所做的事，能否不改 magpie 源码、只用插件机制实现
- 调研基线：yetone/magpie `main`（本地检出 `34677a4fb`）

## 1. 结论

不能"原样"用现有插件实现，但可以做到等价效果。

- 插件机制里**没有任何钩子能在网关进程内本地成功应答一个请求**：JS 中间件只能改请求体、改回复，或用 `ctx.reject` 回一个错误；Bun 请求钩子连 `model` 都不许改。
- 但 **provider 插件**（跑在 Bun 插件主机里）的 `loader.fetch` 可以返回任意 `Response`，**包括完全不访问网络的固定回复**。
- 因此用"**JS 中间件改模型路由** + **provider 插件本地 fetch 应答**"两个扩展点组合，可以实现与补丁相同的效果：Claude Code 的进度摘要请求**一个字节都不发给厂商**，agent 拿到一句固定文案。

代价：多一个假 provider 的安装与一次登录、账本/路由页显示方式不同、每次摘要多一次网关→插件主机的进程间往返、中间件失败时 fail-open（照常发上游）。详见第 7 节。

## 2. 补丁做了什么

`diff.patch` 三个 hunk：

| 文件                                         | 改动                                                                                                   | 作用 |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---- |
| `internal/gateway/gateway.go`（`handle` 内） | `from == Anthropic && claudeCodeAsks(r) && agentSummaryAsk(body)` → `s.answerAgentSummary(w, r, body)` | 在路由之前拦下 Claude Code 的 AgentSummary，本地应答 |
| `internal/gateway/observe.go`                | 新增 `answerAgentSummary`：`parseAnthropic` + `writeLocalText` 写固定文案，`answeredHere` 记账         | 用 Messages API（整体或流式）回一句固定文案 |
| `internal/gateway/codex_titles.go`           | `answeredHere` 的 `kind` 为空时用 `inferredKind` 兜底                                                  | 让"本地应答"的记录也带 `agent_summary_inferred` |

值得注意：**上游已经有检测**。`observe.go` 的 `inferredKind` / `agentSummaryAsk`、`conversation_kind.go` 的 `agentSummaryReq`（最后一条 user 消息的文本以 `Describe your` 开头且含 `in 3-5 words`）都在 `main` 上；普通调用在 `gateway.go` 里已经会被记为 `agent_summary_inferred`。补丁真正新增的只有"识别后本地回一句"。

补丁的模式在上游也有先例：Codex 的标题请求可以设为 `off`，由 `codexTitleOff` → `sentNowhere` → `answeredHere` 本地应答、不发送（`settings.CodexTitles`）。

## 3. magpie 插件机制调研

magpie 有三套彼此独立的"插件"：

| 扩展点                                                | 运行位置                   | 能做什么                                                                                                                                                                        | 不能做什么                                         | 源码/文档 |
| ----------------------------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- | --------- |
| **JS 网关中间件**（`*.middleware.js`）                | gateway 进程内，moejs 引擎 | `onRequest` 改请求体（**改 `model` 会改路由**）、`onProvider` 按次改 provider 请求、`onAccount` 跳过账号、`onEvent`/`onResponse` 改或丢回复；`ctx.reject(status, message)` 拒绝 | **不能本地成功应答**；`reject` 只产生错误          | `internal/gwmw/gwmw.go`、`internal/middleware/run.go`、`docs/subsystems/gateway-middleware.md`、`site/public/docs/plugins.html#middleware` |
| **Provider 插件**（OpenCode 风格，跑在 Bun 插件主机） | 独立进程，插件主机         | 声明 provider 与模型、`auth`（含 keyless 登录）、`loader.fetch` 可返回任意 `Response`（含不访问网络的）                                                                         | 不能拦别的 provider 的请求；只能服务自己声明的模型 | `internal/plugin`、`docs/subsystems/provider-plugins.md`、`site/public/docs/plugins.html#provider` |
| **Bun 异步请求钩子**（`hooks.js`）                    | 插件主机                   | 在路由前 await I/O、观察请求/回复                                                                                                                                               | 改 `model`/`stream`/tools 会被**回滚**；不能拒绝   | `site/public/docs/plugins.html:852-856` |

几个关键事实：

1. **中间件改 `model` 是受支持的改路由方式**。文档原文："The request body, before routing: a new `model` routes it elsewhere."（`plugins.html:915`）。社区插件 `model-map` 正是把模型改到 `deepseek/deepseek-chat` 这类**别的 provider 的模型**上。
2. **中间件在路由之前跑**（`serveAgent` → `run.Request` → `serve`），并且只在请求的 API（Anthropic Messages）里看 body。见 `internal/gateway/middleware.go:45-110`。
3. **`ctx.reject` 只接受 4xx/5xx**，返回的是 agent API 形状的**错误**，不是成功回复（`internal/middleware/run.go:144-170`）。
4. **provider 插件的 `fetch` 可以什么都不访问**："Return a `Response`. Its status, headers and body go back as they come, streamed chunk by chunk."（`plugins.html:576-577`）。
5. **keyless 登录**存在：`auth.methods` 里的 API 方法可带 `keyless: true` + `authorize` 提供凭据，用户点一次即可，无需真 key（`docs/subsystems/provider-plugins.md` "Fixed-credential sign-in"，`internal/plugin/providers.go:38-54`）。
6. **插件 provider 不限于被迁移的内置订阅**：`opendesign`、`muse` 这类插件 provider id 就是新的 id（`internal/gateway/*.go` 里有专门处理），任意 id 都可声明。
7. **同一个包可以既是 provider 又是 middleware**（`plugins.html:906`），但不是必需，拆成两个更好维护。

## 4. 关键缺口

补丁需要的"**收到请求 → 在网关里回一个成功的 Anthropic 回复 → 不发上游**"是插件机制的空白：

- 中间件的 `Run.Request` 只返回 `(body, *Reject)`，没有"成功回复"通道；
- `gwmw.Agent` 的 `Wrap`/`End` 只在真实回复流上生效；
- Bun 钩子被明确禁止改 `model`，更不可能生成回复。

所以纯中间件（一个文件）最多做到：**拒绝**（错误回复）或**裁剪请求**（仍发上游）。

## 5. 可行方案 A：中间件 + provider 插件

### 5.1 架构与数据流

```text
Claude Code ── POST /v1/messages (Anthropic) ──▶ magpie gateway
                                                   │
                       JS 中间件 onRequest：识别 AgentSummary
                       body.model = "magpie-skip/skip"
                                                   │
                                              路由到插件 provider
                                                   │
                                     provider 插件 fetch（Bun，本机）
                                     ← 不访问网络，直接回固定文案
                                                   │
Claude Code ◀── Anthropic Messages（流式或整体）── magpie
```

- 厂商侧：**零请求**。
- magpie 侧：请求仍被完整记录（body、会话、`agent_summary_inferred` kind 都由上游推断），路由页显示它被路由到 `magpie-skip`，用量 0。

### 5.2 组件 1：JS 网关中间件

文件 `skip-agent-summary.middleware.js`：

```js
const SKIP_MODEL = "magpie-skip/skip"

// 与上游 agentSummaryReq 一致：最后一条 user 消息的最后一个 text part
// 以 "Describe your " 开头且含 " in 3-5 words"
function isAgentSummary(body) {
  const msgs = body && body.messages
  if (!Array.isArray(msgs) || msgs.length === 0) return false
  const last = msgs[msgs.length - 1]
  if (!last || last.role !== "user") return false
  const parts = typeof last.content === "string"
    ? [{ type: "text", text: last.content }]
    : last.content
  if (!Array.isArray(parts) || parts.length === 0) return false
  const p = parts[parts.length - 1]
  if (!p || p.type !== "text" || typeof p.text !== "string") return false
  const t = p.text.trim()
  return t.startsWith("Describe your ") && t.includes(" in 3-5 words")
}

export function onRequest(body, ctx) {
  if (ctx.protocol !== "anthropic") return
  if (!isAgentSummary(body)) return
  body.model = SKIP_MODEL   // 改路由，不发送
  return body
}
```

说明：

- `ctx.protocol` 就是请求的 API；Claude Code 的摘要走 Anthropic Messages，所以这一条已把范围收到 Messages 请求。
- 判定条件与补丁的 `agentSummaryReq` 完全一致；`body` 已经是 magpie 解析好的对象，不需要再 `JSON.parse`。
- **不按 `ctx.agent` 判定**：中间件看不到 User-Agent，而用"命名 gateway key"连 magpie 的 Claude Code 会被记成 key 的名字（`agentOf` 返回 `usage.AgentOf(keyName)`，见 `internal/gateway/gateway.go:100-112`）。内容判定已经足够特异（"Describe your … in 3-5 words" 作为最后一条 user 消息）。如果想更保守，可加 `(ctx.caller?.agent ?? ctx.agent) === "claude"`，但代价是命名 key 的场景失效。
- 改 `model` 之后，请求的 `model` 会出现在账本/路由里（`magpie-skip/skip`）；Claude Code 收到的回复里 `model` 也会是改写后的名字（或 magpie 按路由规则改写的名字），属外观差异。

### 5.3 组件 2：provider 插件

目录 `magpie-skip/`：

`package.json`：

```json
{
  "name": "magpie-skip-agent-summary",
  "version": "0.1.0",
  "type": "module",
  "main": "index.js",
  "magpie": { "name": "Skip Agent Summary" }
}
```

`index.js`：

```js
const PROVIDER = "magpie-skip"
const MODEL = "skip"
const TEXT = "Magpie skips AgentSummary to save tokens"

// 每个导出的函数都会作为一个插件被调用，所以只导出一个
export const Skip = async () => ({
  config: async (cfg) => {
    cfg.provider ??= {}
    cfg.provider[PROVIDER] ??= {
      name: "Magpie Skip",
      npm: "@ai-sdk/anthropic",        // 网关按 Anthropic Messages 发给 fetch
      api: "http://127.0.0.1:1/v1",    // 永不被访问，只为让 provider 成立
      models: {
        [MODEL]: {
          name: "Skip progress summaries",
          id: MODEL,
          limit: { context: 200000, output: 64 },
          cost: { input: 0, output: 0 },
        },
      },
    }
  },

  auth: {
    provider: PROVIDER,
    // keyless：用户点一次 Sign in，不需要真 key
    methods: [{
      type: "api",
      label: "Local (no key)",
      keyless: true,
      authorize: async () => ({ type: "success", key: "local" }),
    }],
    loader: async () => ({
      baseURL: "http://127.0.0.1:1/v1",
      apiKey: "local",
      fetch: async (input, init) => answer(init),
    }),
  },
})

function answer(init) {
  let req = {}
  try { req = JSON.parse(String(init.body ?? "{}")) } catch { /* 空 body 也照样回 */ }
  const model = req.model ?? MODEL
  if (!req.stream) {
    return Response.json({
      id: "msg_magpie_skip",
      type: "message",
      role: "assistant",
      model,
      content: [{ type: "text", text: TEXT }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    })
  }
  const ev = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
  const body = [
    ev("message_start", { type: "message_start", message: {
      id: "msg_magpie_skip", type: "message", role: "assistant", model,
      content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    } }),
    ev("content_block_start", { type: "content_block_start", index: 0,
      content_block: { type: "text", text: "" } }),
    ev("content_block_delta", { type: "content_block_delta", index: 0,
      delta: { type: "text_delta", text: TEXT } }),
    ev("content_block_stop", { type: "content_block_stop", index: 0 }),
    ev("message_delta", { type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 0 } }),
    ev("message_stop", { type: "message_stop" }),
  ].join("")
  return new Response(body, { headers: {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
  } })
}
```

说明：

- `npm: "@ai-sdk/anthropic"` 让网关把 agent 的 Messages 请求以 Anthropic 形状发给 `fetch`（模型名换成 `skip`）；回复也按 Anthropic 形状解析。整体/流式两种都给了。
- `api` 指向 `127.0.0.1:1` 只是为了让 provider 的 base 成立，`fetch` 不访问它。
- keyless 登录让用户点一次 Sign in 就有账号；插件 provider 没有账号不会被路由。
- 用量记 0，账本/路由页的这行成本为 0。

### 5.4 安装与配置

```sh
# 在 magpie 的机器上（Docker 部署则 docker exec 进容器）
magpie plugin add ./magpie-skip              # provider 插件
magpie plugin add ./skip-agent-summary.middleware.js
```

然后在 GUI 的 Providers 页找到 "Magpie Skip"，点一次 Sign in（keyless）。不要把它接到任何 agent 上。

### 5.5 验证

1. **正常请求不受影响**：照常聊天，确认没有走 `magpie-skip`。
2. **摘要请求本地应答**（整体与流式各一次）：

```sh
curl -sS http://127.0.0.1:3425/v1/messages \
  -H 'content-type: application/json' \
  -H 'user-agent: claude-cli/2.1.310 (external, cli)' \
  -H 'x-api-key: <gateway key>' \
  -d '{"model":"<任一 magpie 模型>","max_tokens":16,"stream":false,
       "messages":[{"role":"user","content":[{"type":"text","text":"Describe your most recent action in 3-5 words."}]}]}'
```

   期望：回复文本是 `Magpie skips AgentSummary to save tokens`；Usage/Routing 里这行 provider 是 `magpie-skip`、用量 0。

3. **厂商侧确认**：在 Usage 里对同一时间段按 provider 看，真实厂商没有这条请求。
4. **真实 Claude Code**：跑一个带 sub-agent 的 Task，观察 sub-agent 的进度标签显示固定文案，且 Claude Code 的用量没有因摘要增长。
5. **失败路径**：关掉 provider 插件或删掉账号，摘要请求应报错（而不是发上游）；中间件文件写错时请求照常发上游（fail-open）。

## 6. 备选方案

| 方案                                           | 改动量         | 上游请求   | 标签文案     | 适用 |
| ---------------------------------------------- | -------------- | ---------- | ------------ | ---- |
| A. 中间件 + provider 插件（本报告）            | 两个文件       | 零         | 固定         | 想要和补丁等价 |
| B. 中间件 + 已有本地模型（Ollama 等）          | 一个中间件文件 | 零         | 本地模型生成 | 已有本地模型、接受本地算力 |
| C. 只裁剪请求（只留最后问句、小 `max_tokens`） | 一个中间件文件 | 有（很小） | 模型生成     | 想省绝大部分 token、不想装 provider |
| D. `ctx.reject(400, …)`                        | 一个中间件文件 | 零         | 无（错误）   | 不推荐：Claude Code 会看到失败，可能重试 |

方案 B 的中间件只是把 `SKIP_MODEL` 换成已有本地模型的 id，其余同 A。

## 7. 与补丁的差异与风险

| 方面               | 补丁                                                  | 方案 A                                                                                     | 风险/处理 |
| ------------------ | ----------------------------------------------------- | ------------------------------------------------------------------------------------------ | --------- |
| 上游请求           | 永不发送                                              | 不发送；中间件失败/超时（15s）时 fail-open，照常发上游                                     | 失败时只是省不到 token，不会报错 |
| 账本/路由显示      | `answeredHere`：provider=magpie、`Rejected`、why 文案 | 一次正常路由到 `magpie-skip`；kind 仍由上游记为 `agent_summary_inferred`                   | 语义不同，功能等价 |
| 延迟               | 进程内，µs 级                                         | 每次摘要多一次网关→Bun 插件主机往返（ms 级）                                               | 摘要每几秒一次，可接受 |
| 设置               | 零                                                    | 装两个插件 + 一次 keyless 登录                                                             | 一次性    |
| 额外实体           | 无                                                    | Providers/模型列表多一个假 provider 和模型                                                 | 不要接到 agent 上；不要禁用该模型（禁用后路由会跳过它，`internal/gateway/fallback.go:491`） |
| gateway key 白名单 | 不受影响                                              | 改写后的 `magpie-skip/skip` 也要过 key 的模型白名单（`internal/gateway/key_models.go:63`） | 受限 key 需放行该模型，或使用不受限 key |
| 脱敏               | 不经过                                                | 请求在 `serve` 里按路由脱敏后再交给插件（掩码在本机完成，不外发）                          | 大 body 会多一次掩码开销 |
| 识别范围           | Claude Code UA（含中继）                              | 内容判定；中继请求同样命中                                                                 | 命名 gateway key 的本地 Claude Code 也能命中（内容判定），比 `ctx.agent` 判定更宽 |
| `count_tokens`     | 不覆盖（补丁只在 `handle` 里）                        | 不覆盖                                                                                     | 两者一致  |
| 插件主机           | 不需要                                                | 需要插件主机在跑                                                                           | magpie 自带 Bun，按需启动 |
| 回复 `model` 字段  | 请求的模型名                                          | 改写后的模型名                                                                             | 外观差异，对摘要标签无影响 |
| 上游内置开关       | 无                                                    | 无                                                                                         | 见第 8 节建议 |

## 8. 建议

1. **想立刻摆脱补丁**：用方案 A，两个文件即可，效果与补丁一致。我可以把文件直接落到本仓库（例如 `skip-claude-agent-summary/plugin/`）并补安装/验证脚本。
2. **长期更干净**：给 yetone/magpie 提 issue/PR，把"Claude Code AgentSummary 本地跳过"做成内置设置（仿照 `settings.CodexTitles = "off"` 的 `codexTitleOff`/`sentNowhere`/`answeredHere` 模式）。上游已有检测与 `answeredHere` 基础设施，补丁的三个 hunk 可以整体上游化：`gateway.go` 的拦截分支、`observe.go` 的 `answerAgentSummary`，以及 `codex_titles.go` 的 kind 兜底——后者只影响"本地应答"这一行的标签（`answeredHere` 的 `kind` 来自请求头，Claude Code 的 AgentSummary 没有头，不兜底就记不到 `agent_summary_inferred`）。
3. 在上游接受之前，方案 A 与补丁可以并存：两者都命中时以补丁为准（补丁在中间件之前返回），不会重复。

## 9. 相关源码与文档索引

- 补丁：`skip-claude-agent-summary/diff.patch`、`skip-claude-agent-summary/README.md`
- 上游检测：`internal/gateway/observe.go`（`inferredKind`、`agentSummaryAsk`）、`internal/gateway/conversation_kind.go`（`agentSummaryReq`）、`internal/gateway/gateway.go:3596-3601`（普通调用的 kind）
- 本地应答机制：`internal/gateway/codex_titles.go`（`answeredHere`、`sentNowhere`）、`internal/gateway/tool_loop.go:820`（`writeLocalText`）
- 中间件：`internal/gwmw/gwmw.go`、`internal/middleware/run.go`、`internal/gateway/middleware.go`（`serveAgent`）、`docs/subsystems/gateway-middleware.md`、`site/public/docs/plugins.html#middleware`
- Provider 插件：`internal/plugin`、`docs/subsystems/provider-plugins.md`、`site/public/docs/plugins.html#provider`
- 路由与限制：`internal/gateway/fallback.go`（`plan`、禁用模型跳过）、`internal/gateway/key_models.go`（key 白名单）
- Codex 标题先例：`internal/settings/settings.go`（`CodexTitles`）、`internal/gateway/codex_titles.go`（`codexTitleOff`）
