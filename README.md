# magpie-skip-agent-summary

[![License: MIT](https://img.shields.io/badge/License-MIT-FBBC05.svg)](https://opensource.org/licenses/MIT)

一个 [magpie](https://usemagpie.ai) 插件：在网关里跳过 Claude Code 子代理的进度摘要（AgentSummary）请求，不发送给厂商，不消耗额度。

## 它做什么

Claude Code 在子代理运行期间每隔几秒会向模型发一个请求，附上子代理的上下文——它只用来在 Claude Code 的界面里显示一行进度标签。旧版提示词是 "Describe your most recent action in 3-5 words."；2.1.353 起改成了 `<task>` / `<recent_steps>` / `<tools-used-before-summary>` 包裹的 "Describe the agent's most recent action in 3-5 words using present tense (-ing)…"。

装上这个插件后，这类请求由 magpie 和插件直接回答成一句固定文案：

> Magpie skips AgentSummary to save tokens

不会向任何厂商发送请求。

## 怎么工作

一个包里有两半（`package.json` 里 `main` 和 `magpie.middleware` 同时声明）：

- **网关中间件**（`src/middleware.mjs`，跑在网关进程里的 moejs）：对 Anthropic Messages 请求，识别最后一条 `user` 消息的最后一个 text 部分（或字符串内容）去掉首尾空白后：
  - 旧格式：以 `Describe your` 开头且包含 `in 3-5 words`；
  - 新格式（Claude Code 2.1.353+）：以 `<task>` 开头且包含 `Describe the agent's most recent action in 3-5 words`（或直接以 `Describe the agent's` 开头且包含 `in 3-5 words`）。

  命中后把 `model` 改成插件自带的本地模型 `magpie-skip/skip`；回复里的模型名再改回原来请求的模型名（非流式在 `onResponse`，流式在 `message_start`）。

- **provider 插件**（`src/plugin.mjs`，跑在 Bun 插件宿主里）：声明本地假 provider `magpie-skip` 和它的模型 `skip`（`@ai-sdk/anthropic`，即 Anthropic Messages 协议），`api` 指向一个永远不会被访问的本地地址。它的 `loader.fetch` 不发任何网络请求，直接返回一条正常的 Anthropic Messages 回复：`stream: false` 时是完整 JSON，`stream: true` 时是标准的 SSE 事件序列，文本是上面那句固定文案，`usage` 为 0。登录方式是 keyless，不需要任何密钥。

`magpie-skip/skip` 只用于本地应答，**不要**把它选给任何 agent 用。账本/路由页里这些请求显示为路由到 `magpie-skip`，用量与成本均为 0；`kind` 仍由 magpie 按其内容推断为 `agent_summary_inferred`。

## 安装

```sh
magpie plugin add github:zydou/magpie-skip-agent-summary   # 或本地目录：magpie plugin add /path/to/magpie-skip-agent-summary
magpie plugin login magpie-skip                              # keyless 登录，不需要输入任何 key
```

也可以在 magpie 窗口的 Providers 页找到 **Magpie Skip** 点一次 Sign in（不需要 key）。确认插件已在 Plugins 页启用、provider 处于开启状态。

装好后可以这样验证：

```sh
curl -sS http://127.0.0.1:3425/v1/messages \
  -H 'content-type: application/json' \
  -H 'user-agent: claude-cli/2.1.310 (external, cli)' \
  -d '{"model":"<任一 magpie 模型，甚至不存在的名字>","max_tokens":64,
       "messages":[{"role":"user","content":[{"type":"text","text":"Describe your most recent action in 3-5 words."}]}]}'
```

期望回复里的 text 是 `Magpie skips AgentSummary to save tokens`，账本里这条请求的 provider 是 `magpie-skip`、用量 0。

## 注意

- 中间件是 fail-open 的：插件关掉、中间件加载失败或超时的时候，摘要请求会照常按原模型发往上游（和没装插件一样），不会报错——这时也就没有省下 token。
- 如果 Claude Code 用的 gateway key 限定了可用模型（白名单），需要把 `magpie-skip/skip` 也放行：模型在路由前被改写，key 的模型限制按改写后的模型检查。
- 需要支持 JS 网关中间件与 provider 插件的 magpie 版本。
- 与原先的源码补丁 `skip-claude-agent-summary` 的差异：账本里不是「magpie 作答、rejected」，而是一条正常的 200 路由到 `magpie-skip`；响应里的模型名会被中间件改回原请求的模型名；中间件不检查 User-Agent，而是只按内容匹配那条固定问句。

## 开发

```sh
bun test   # 中间件匹配/改写逻辑 + provider 的整体/流式应答
```

Bun 直接跑纯 `.mjs`，无构建步骤、无依赖。
