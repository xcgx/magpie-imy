# imyaigc-openai-proxy

把 IMYAI（`https://super.imyaigc.com/chat`）网页对话逆向成 **OpenAI 兼容的本地 HTTP API**。
零运行时依赖（仅 Node.js 内置模块 + 全局 `fetch`/WebCrypto 同级的 `node:crypto`），Node ≥ 20.12，实测 Node 24。

> 仅供个人用自己账号做协议研究/自用适配。上游是私有网页接口，改版后字段可能变化；请求会消耗你账号里的积分。

## 0. 作为 Magpie 插件安装（进行中）

`package.json` 已改为 Magpie/OpenCode v1 插件包（`main: index.mjs`，`magpie.maxConcurrency`）。`index.mjs` 默认导出 `{ id: "imyaigc", server }`，提供：

- `config`：声明 `imyaigc` 供应商，`npm: "@ai-sdk/openai-compatible"`，Magpie 网关把任意 Agent 请求转成 OpenAI chat completions 交给本适配器。
- `auth.methods`：`api` 登录，粘贴网页已登录的 JWT（`JSON.parse(localStorage.SECRET_TOKEN).data`）。
- `auth.loader`：为每个账号在回环地址启动私有适配器子进程（Bun/Node 的 `process.execPath`），返回 `baseURL/apiKey` 与自定义 `fetch`；账号 JWT 只保存在 Magpie 的登录存储，不写入插件文件。
- `auth.options`：Magpie 原生布尔开关 **`autoDeleteConversation`（自动删除对话，中文标签，默认开）**。开=每次请求完成后立即删除上游临时会话（stateless）；关=保留隐藏临时会话的原生多轮上下文，由 TTL/退出清理。自定义 `fetch` 每次请求重新读取开关，切换后无需重新登录。
- `auth.options` 另有 **`includeReasoning`（包含思考内容，默认开）** 与 **`showDisabledModels`（显示维护中模型，默认关）**；`npm test` 现包含 `test/plugin.test.mjs`，模拟 Magpie 宿主验证默认导出、三个布尔开关、loader 启动子进程、切换开关后 `context_mode`/`include_reasoning` 热切换。
- `provider.models`：用账号 JWT 实时拉取 `/models/list`，映射 IMYAI 启用中的对话模型（上下文/输出上限、推理 variants、视觉/文件输入能力、工具调用）；失败回退到内置默认模型 265。
- `auth.usage`：账号卡显示 IMYAI 会员等级与普通积分余额。

```bash
# 直接从 GitHub 安装（推荐）：
magpie plugin add github:xcgx/magpie-imy

# 或发布到 npm 后（包名 magpie-imyaigc）：
magpie plugin add magpie-imyaigc

# 或从本地文件夹就地加载：
magpie plugin add ./imyaigc-openai-proxy     # 或 Magpie 应用 → 插件 → 添加插件 → 填该文件夹路径
magpie plugin login imyaigc                  # 粘贴 JWT
magpie provider test imyaigc                 # 测试
magpie plugin options imyaigc '{"socksProxyUrl":"socks5://user:password@host:1080"}'
```

已用 Node 模拟 Magpie 宿主验证：默认导出/`config`/布尔选项声明/`loader` 自启动子进程/切换开关后 `context_mode` 从 `stateless` 切到 `native` 均通过。**本机没有 Magpie 二进制，尚未在真实 Magpie 中安装验证。**

**真实账号端到端已验证（2026-01-01）**：在 Node 中模拟 Magpie 宿主调用插件默认导出 → `provider.models` 返回 87 个启用中的对话模型（含 249 的 low/medium/high/xhigh/max 推理 variants、265 的 image 输入能力）→ `auth.usage` 返回会员套餐与五类积分余额 → `auth.loader` 自动启动嵌入适配器 → 用 loader 返回的本地 `apiKey` 调 `/v1/chat/completions`，模型正常回复「插件正常」，usage total_tokens=204。该次真实调用消耗 1 普通积分。默认勾选自动删除时嵌入后端报告 `context_mode=stateless`。

**其余真实账号验证（同一天完成）**：
- 自动压缩：`IMYAI_AUTO_COMPACT_TOKENS=80, IMYAI_COMPACT_KEEP_MESSAGES=2` 三轮对话。前两轮正常原生续接；第三轮触发压缩，响应头 `X-Imyai-Compacted: 1`，摘要调用与主调用各记入账本一次（`kind:"compaction"` 与 `kind:"chat", compacted:true`），压缩后仍正确答出第一轮暗号「紫电九号」；会话状态 `autoCompactions:1`、`compactedAtWireLength:6`，旧临时组被删除。
- 流式工具调用：`stream:true, tool_choice:"required"`，HTTP 200 SSE 共 7 块，`finish_reason:"tool_calls"`、`content` 空、`reasoning_content` 60 字，正确输出 `get_weather({"city":"东京"})`，末尾 usage 正常。
- 以上验证消耗普通积分约 4 分（三轮对话 + 一次流式工具调用）。

**带用户名密码的 SOCKS5（Magpie/Bun 运行时）**：`src/transport.mjs` 解析 `socks5://user:password@host:port`（用户名/密码支持 URL 编码），在 Magpie 使用的 Bun 中通过原生 `fetch(url,{proxy})` 发出上游请求；代理配置可写在插件登录项旁的设置 `{"socksProxyUrl":"socks5://user:pass@host:1080"}`，也支持子进程环境 `IMYAI_SOCKS_PROXY`。若在普通 Node 独立运行时配置了代理，传输层会**失败关闭**并报错，不会绕过代理直连。SOCKS 握手/认证由 Bun 完成，真实代理连通性尚未在本机实测（无 Bun/Magpie 二进制）；离线单测覆盖了 URL、认证信息保留、Bun `proxy` 注入、无代理直连与 Node 失败关闭。**生图/视频已按用户指示放弃**，相关目录规范化代码已移除，插件只暴露对话/推理模型。

## 1. 已实测支持的能力

| 能力 | 状态 | 说明 |
|---|---|---|
| `/v1/chat/completions` 非流式 | ✅ 实测 | 返回标准 `chat.completion`，usage 映射上游 token 统计 |
| `/v1/chat/completions` 流式 SSE | ✅ 实测 | 上游 `delta` → OpenAI `chat.completion.chunk`，末尾 `[DONE]` |
| 深度思考/推理内容 | ✅ 实测 | `deltaReasoning` → `reasoning_content`；usage 带 `reasoning_tokens` |
| **思考程度 `reasoning_effort`** | ✅ 已接协议 | 映射为上游 `options.reasoningLevel`；仅模型列表 `reasoning_levels` 非空的模型有效（如 249 GPT-6-Luna、310/299/300/283/271/276、Claude-Fable/Opus 等）。不支持的档位返回 400 并列出可选值 |
| **模型列表 `/v1/models`** | ✅ 实测 | 126 个模型；含 `display_name`、`upstream_model`、扣费档、`reasoning_levels`、`upload_categories`、上下文/输出上限 |
| **传图（视觉）** | ✅ 实测 | `image_url`（`data:image/...;base64` 或 `https://`）；代理下载 → 原生 `POST /api/upload/file` → `options.file[]`；实测红色图片回答“红色” |
| **传文件（文档解析）** | ✅ 实测 | `file.file_data`（Data URL 或裸 base64）→ 原生上传 → `options.file[]` + `documentParseEngine:"lite"`；实测 `.txt` 文档问答读出暗号 |
| **原生上下文/记忆** | ✅ 实测 | 同一段 OpenAI 消息历史自动复用同一个上游临时会话组 + `parentMessageId`，只发送新增的那条用户消息；实测两轮后能答出上一轮暗号 |
| **会话隔离** | ✅ 实测 | 使用网页端自己的 `isTemp:1` 临时会话组；不出现在普通最近对话列表；请求结束/过期/优雅退出时 `group/delete` 删除 |
| **用量统计 `/v1/usage`** | ✅ 实测 | 本地 JSONL 账本：每次请求 prompt/completion/total/reasoning/cached tokens、扣积分、耗时、上游模型；按模型聚合 |
| **余额 `/v1/balance`** | ✅ 实测 | 从 `/auth/get-info` 取 `userBalance`，只输出积分桶和会员等级，不返回邮箱/用户名等隐私 |
| **工具调用（OpenAI `tools`）** | ✅ 已实现并真实调用 | 代理层模拟 function calling：`tools`/`tool_choice`（auto/none/required/指定工具）注入协议，解析 `tool_calls`，支持一次多个调用及 `role:"tool"` 结果回灌；非流式两轮与流式 `finish_reason:"tool_calls"` 均实测通过。详见 §7 |
| **自动压缩（超长历史）** | ✅ 已实现并真实调用 | `IMYAI_AUTO_COMPACT_TOKENS` 阈值触发：独立临时组生成旧轮次滚动摘要 → 新开临时组注入“摘要+最近 N 轮” → 删除旧组；摘要消耗记入账本，实测压缩后仍能答出早期暗号。详见 §7 |

## 2. 快速开始

```bash
cd imyaigc-openai-proxy
cp .env.example .env
# 编辑 .env：填入 IMYAI_TOKEN（见 §3 如何取），可选 IMYAI_API_KEY
npm start          # 等价于 node src/server.mjs，自动读取同目录 .env（Node 24）
npm test           # 离线 HKDF/HPKE 往返、SSE 解析单测
```

默认监听 `http://127.0.0.1:8787/v1`（只绑定回环）。检查：

```bash
curl -H "Authorization: Bearer $LOCAL_KEY" http://127.0.0.1:8787/v1/models
curl -H "Authorization: Bearer $LOCAL_KEY" http://127.0.0.1:8787/v1/balance
curl -H "Authorization: Bearer $LOCAL_KEY" http://127.0.0.1:8787/v1/usage
```

任何 OpenAI SDK 只需改 `base_url=http://127.0.0.1:8787/v1`、`api_key=$LOCAL_KEY`；`model` 填 **IMYAI 的数值模型 id**（默认 `265` = DeepSeek-V4.1-Flash-1214，1 普通积分/次）。

```bash
# 非流式
curl -s http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer $LOCAL_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"265","messages":[{"role":"user","content":"你好"}]}'

# 流式 + 思考程度（GPT-6-Luna 有 low/medium/high/xhigh/Max）
curl -N http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer $LOCAL_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"249","stream":true,"reasoning_effort":"high","messages":[{"role":"user","content":"..."}]}'

# 多轮：客户端照常发送完整 messages，代理自动续接上游上下文；也可加 X-Conversation-Id 显式指定隔离会话
curl -s http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer $LOCAL_KEY" -H 'X-Conversation-Id: my-session-1' -H 'Content-Type: application/json' \
  -d '{"model":"265","messages":[{"role":"user","content":"记住暗号是蓝鲸七号"}]}'

# 传图（OpenAI 视觉格式，URL 或 data URL 均可）
curl -s http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer $LOCAL_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"265","messages":[{"role":"user","content":[{"type":"text","text":"图片主要是什么颜色？"},{"type":"image_url","image_url":{"url":"data:image/png;base64,iVBORw0..."}}]}]}'

# 传文件（Chat Completions 文件 part：Data URL 或裸 base64；不含 file_id）
curl -s http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer $LOCAL_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"265","messages":[{"role":"user","content":[{"type":"text","text":"这份文档的暗号是什么？"},{"type":"file","file":{"filename":"note.txt","file_data":"data:text/plain;base64,S...=="}}]}]}'
```

## 3. 认证：JWT 的持久化（关键）

抓包与前端代码确认，登录后的认证是一枚 **HS256 JWT**，不是短时 token：

- JWT payload 字段：`username,id,email,role,openId,client,jti,iat,exp`；抓到的示例 `exp - iat = 315360000s = 3650 天`，即 **10 年有效期**，没有看到 refresh-token 流程。
- 前端明文持久化两份同一 JWT：
  1. `localStorage["SECRET_TOKEN"]` → JSON `{"data":"<JWT>","expire":null}`（`expire:null` 表示永不过期，除非退出/清站点数据）；
  2. Cookie `CROSS_DOMAIN_JWT=<JWT>`，由 JS 写入，父域 `.imyaigc.com`，`max-age=32400000s`（400 天）。它和 localStorage 内容逐字节相同（已用 SHA-256 比对）。
- 每个业务 API 都带 `Authorization: Bearer <JWT>`；`/api/security/encryption-key` 和 `/api/upload/file` 用同一 Bearer（前者实测匿名也可取）.

取 token 给代理用：在已登录的 `https://super.imyaigc.com` DevTools Console 执行

```js
JSON.parse(localStorage.getItem("SECRET_TOKEN")).data
```

复制结果（不含 `Bearer `）到 `.env` 的 `IMYAI_TOKEN`。对 API 适配器而言：**把这个 JWT 当作长期 API key 持久化即可**，无需每次扫码；只有 JWT 被服务端吊销/换签名密钥/站点数据被清时才需重新登录。不要提交 `.env`、不要发到聊天或日志。

## 4. 写请求的动态加密：`imyai-hpke-v1`

网页不是裸发 JSON。前端主包 `index-*.js` 的逻辑：

1. 懒加载并缓存公钥：`GET https://api.daka.today/api/security/encryption-key`（`cache:"no-store"`，无 Authorization），响应：
   ```json
   {"version":"imyai-hpke-v1","keyId":"default","kem":"DHKEM(X25519, HKDF-SHA256)","kdf":"HKDF-SHA256","aead":"AES-128-GCM","publicKey":"<base64 32B>","serverTime":1798732959883}
   ```
   公钥只在页面内存缓存（`ch` 变量），不写 localStorage；`serverTime` 用来校准客户端时钟偏移。失败时前端会回退到旧的 AES-CBC+HMAC 信封（代码里仍有硬编码 legacy key，本代理未使用）。
2. 每个 **POST/PUT 写请求**（`chat-process`、`group/create|update|delete`、`chat-sync` 等）构造 HPKE Base mode 单次 Seal：
   - KEM `DHKEM(X25519, HKDF-SHA256)` / KDF `HKDF-SHA256` / AEAD `AES-128-GCM`；`info = "imyai-hpke-v1"`；每次新生成临时 X25519 密钥对（`enc` = 32B 临时公钥 base64）。
   - `timestamp = Date.now()+serverTimeOffset`，`nonce = crypto.randomUUID()`。
   - AAD 字符串：`imyai-hpke-v1\nPOST\n/api/chatgpt/chat-process\n<timestamp>\n<nonce>`。
   - 明文 = `JSON.stringify(业务 payload)`，输出 = AES-128-GCM 密文 + 16B tag。
3. 外层 JSON：`{version,keyId,enc,ciphertext,timestamp,nonce}`。
4. 服务端返回 `errorCode:"REQUEST_EXPIRED"` 且带 `data.serverTime` 时，前端校准时钟偏移后重取密钥重试。本代理在 `src/imyaigc.mjs#postEncrypted` 实现同样重试。
5. `src/hpke.mjs` 是按 RFC 9180 独立重写的纯 `node:crypto` 实现，`npm test` 里有 HKDF RFC5869 向量、Seal/Open 往返、篡改 AAD 失败、临时公钥不重复等测试；并用真实接口验证了 `group/create`、`chat-process`、`group/delete`。

上传是例外：`POST /api/upload/file` 是普通 Bearer + `multipart/form-data`（字段 `file`、`modelTypeId`），不加密。

## 5. 聊天协议

### 请求（解密后的明文）

```json
{"prompt":"用户文本","appId":0,"options":{"groupId":1386564,"modelTypeId":265,"parentMessageId":"上一条助手消息id"}}
```

实测补充字段：

- `options.reasoningLevel`: `"low" | "medium" | "high" | "xhigh" | "Max"/"max"` 等，取值必须来自该模型 `reasoningLevels[].id`。
- `options.file`: `[{"url":"https://cos.imyaigc.com/useruploadFile/images/...png","filename":"原文件名","hash":"sha256:..."}]`；文档同样是 `options.file`，路径为 `.../document/...`，并在顶层加 `"documentParseEngine":"lite"`（或 `expert`/`prime`）。哈希/URL/名称全部来自上传接口响应。
- 其他已知可选顶层字段（本代理暂未全部暴露）：`enableNetworkMode/networkSearchEngine`（联网引擎，选项来自 `/chatgpt/network-mode-options`）、`enableImageUnderstand`、`enableVideoUnderstand`、`enableSkillAuthor`、`enableWorkflow/workflowEngine`、`assetRefs`、`pastedTexts`、`contextKey`。这些属于 Agent/联网/技能工作流扩展，需要进一步逐项抓包。

### 响应（`201 text/event-stream`）

```
event: status    data: {"type":"connecting"|"processing"|"reasoning_start"|"reasoning_end",...}
event: delta     data: {"type":"delta","deltaText":"...","deltaReasoning":"...","seq":n}
event: completed data: {"type":"completed","text":"完整答案","reasoningContent":"...","detail":{"model":"deepseek-v4-1-flash-261214","usage":{...},"choices":[...]},"finishReason":"stop","id":"assistant-message-id","deductPoints":1,"deductKey":"basic","usage":{"promptTokens":..,"completionTokens":..,"totalTokens":..},"chatId":...}
```

`detail` 内部本身就是 OpenAI 风格 chat.completion.chunk（含 `usage.prompt_tokens` 等）。代理只向外输出标准 OpenAI 字段，不泄露 `userBanance` 等账号余额明细。

其他已观察到的接口：`GET /api/auth/get-info`（用户+积分）、`GET /api/models/list`、`/api/models/base-config`、`/api/models/vender-cats`、`/api/models/common/list`、`/api/models/display-tags`、`/api/experience/bootstrap`（站点配置/公告/功能开关）、`/api/prompts/*`、`/api/write/display-templates`、`/api/order/history`、`/api/chatgpt/chat-stream/{streamId}`（断线重连 SSE）等。`sdk` 侧的 `chat-sync`/`group/update` 用于生成标题、保存模型配置，本代理用 `options.modelTypeId` 直接指定模型，未调用它们。

## 6. 隔离、记忆与“网页不显示”

- 网页上的“记忆”是移动端窄屏下对 **「开启上下文（Ctrl+K）」** 按钮的短标签（源码里 `isCompactMobile` 时文案由“开启上下文”变“记忆”），对应本地 `chatStorage.usingContext`（默认 true）。它只是**同一对话组内的多轮上下文**：发送时附带上一轮助手消息 id 作为 `options.parentMessageId`，让服务端把该组最近消息带入；不是全局跨会话的人设/长期记忆。
- `chatStorage.contextKey` 在关闭再打开上下文时自增（`"1"`, `"2"`…），开启状态下作为 `options.contextKey` 发送，是上下文代际标记；微信扫码/普通对话默认 `usingContext=true` 但 `contextKey=""`。
- **会话隔离**：代理调用 `POST /api/group/create {"isTemp":1}` 创建“临时对话”组。实测这类组 `isTemp=1`，**不出现在 `/api/group/list` 返回的普通最近对话里**，所以不会混进网页历史。每个 OpenAI 会话（由消息历史前缀或 `X-Conversation-Id` 决定）独占一个组；不匹配/过期后旧组删除。
- **网页不可见/清理**：单次请求或 TTL 内无新轮次的临时组会被 `POST /api/group/delete {"groupId":id}` 删除；服务 SIGINT/SIGTERM 时也会逐个删除并清空状态。`data/conversations.json` 只存消息 SHA-256 指纹、groupId、parentMessageId，不存明文。
- 注意边界：临时组“不在普通列表显示”且会被删除，但在删除前上游服务端当然仍处理/保存过这些消息；代理不能保证对方不留服务端日志。要完全离线不可见只能不发送。使用 `IMYAI_CONTEXT_MODE=stateless` 可每个请求立刻建组并删除，不在本地留任何会话链。

## 7. 实现状态与注意事项

| 需求 | 难度 | 结论 |
|---|---|---|
| 模型列表 | 低 | 已做；/models/list 数据很全，直接映射 |
| 用量/余额 | 低 | 已做；token 在三处 usage，积分 `deductPoints/deductKey`；余额 `auth/get-info` |
| 思考程度 | 低-中 | 协议就是一个字段；难点是各模型档位不同，已做校验与映射。部分模型的思考内容上游不回传（如 GPT-6-Luna 实测无 `reasoning_content`），但 `deepseek-v4-1-flash` / Claude 等流式推理可见 |
| 原生上下文 | 中 | 已做；关键不是存历史文本，而是维护 `parentMessageId` 链。客户端改写历史时需回退为新会话 |
| 传图/传文件 | 中 | 已做；上传接口是明文 multipart（不是 HPKE），回传 URL/hash 放进 `options.file`；注意大文件、外链下载 SSRF/超时、文档解析按页计费（lite 对 txt 免费，expert/prime 可能扣积分） |
| 自动压缩 | 中 | **已实现并真实调用**（`src/server.mjs`）：`IMYAI_AUTO_COMPACT_TOKENS`（默认 64000，设 0 关闭）与 `IMYAI_COMPACT_KEEP_MESSAGES`（默认 4）控制；优先用上轮真实 `prompt_tokens`，新对话用字符估算。旧轮次交给独立临时组生成受限摘要（默认同模型，可用 `IMYAI_SUMMARY_MODEL` 指定便宜模型），新会话只含摘要+最近原文，旧组删除；响应头 `X-Imyai-Compacted: 1`，账本分别记 `kind:"compaction"` 和主调用的 `compacted:true`。注意每次压缩会多花一次模型调用/积分，摘要可能丢细节；工具调用轮次为保持参数完整不做压缩 |
| 工具调用 | 中-高 | **已实现并真实调用（代理层 prompt 级模拟，非上游原生）**（`src/tools.mjs`）：支持现代 `tools`（及旧 `functions/function_call`）、`tool_choice: auto/none/required/指定工具`、规范校验与 400 报错；提示词要求模型只输出 `{"tool_calls":[{"name","arguments"}]}`，解析支持裸 JSON、代码围栏、`<tool_call>` 包装、单/多调用；非流式返回标准 `message.tool_calls`，流式缓冲正文后输出 `delta.tool_calls` + `finish_reason:"tool_calls"`，推理仍可实时流式；下一轮把 assistant `tool_calls` 与 `role:"tool"` 结果渲染回上下文，且该轮强制 stateless 新临时组避免污染原生链。可靠性取决于模型是否遵守 JSON 协议；上游 Agent/工作流 `workflow-*` 内部工具是另一套协议，不等价于 OpenAI function calling |

参考的同类项目思路（网页会话凭据复用 + 协议翻译成 OpenAI 兼容层）：`gpt2api`、`claude2api`、`ChatGPT-to-API`、`gemini-webapi` 等。本项目按同样分层：`auth 持久化 → 请求签名/加密 → SSE 事件 → OpenAI 流式/非流式 → 账号隔离与配额账本`。

## 8. 文件

```
src/hpke.mjs            RFC9180 Base 单次 Seal/Open（含自测用 Open）
src/imyaigc.mjs         上游客户端：JWT、HPKE 信封、multipart 上传、模型/余额、SSE 解析、sendChat
src/conversations.mjs   原生上下文映射（仅指纹持久化）、TTL、显式会话
src/usage.mjs           本地 usage JSONL 账本与聚合
src/server.mjs          OpenAI 兼容 HTTP 服务、推理/图像/文件/上下文/账本/清理
src/cli.mjs             命令行调试：models / chat
test/selftest.mjs       离线单测
data/                   运行期生成（已 gitignore）：usage.jsonl、conversations.json
```
