# 实施与验证

- [x] 改用聊天页获取和刷新网页凭证。
- [x] 改用网页客户端标识建立 Quick WebSocket 连接。
- [x] 更新 CLI 帮助及 README 迁移说明。
- [x] 运行 `node --check aws-quick-openai-api.mjs` 和 `git diff --check`，两项通过。
- [x] 使用 Node.js 24.21.0 和模拟 AWS 上游运行本地集成测试。网页凭证获取、失效时保留旧凭证、迁移与 OpenAI 流式转发共 3 项通过。
- [x] 使用已保存的网页凭证运行 `node --test quick-web-live.test.mjs`。Node.js 24.21.0 下 3 项通过，0 项失败。模型列表返回 `quick-fast`，AWS Quick 普通回复包含 `PONG`，SSE 回复包含 `READY` 并以 `[DONE]` 结束。
- [x] 优先复用连接，明确鉴权失败时刷新一次，普通连接失败时重连一次，已发送消息在当前请求中只提交一次。
- [x] 为网页配置获取设置 15 秒上限，覆盖重定向和正文读取。
- [x] 运行 `node --test quick-web-refresh.test.mjs quick-web-live.test.mjs`。Node.js 24.21.0 下 10 项通过，0 项失败。7 项为模拟回归，3 项为真实入口验证。其中真实聊天覆盖普通回复和流式回复，HTTP 401 刷新路径由本机握手观察和模拟测试覆盖。
- [x] 增加工具调用测试。真实 AWS 的 JSON 和 SSE 路径各验证工具名、参数、调用 ID、结果回传及最终回复。模拟原生事件验证工具结果带上游调用 ID，并复用原 WebSocket。
- [x] 运行 `node --test quick-web-refresh.test.mjs quick-web-live.test.mjs`。新增 3 项通过，完整回归共 12 项通过、1 项失败。既有普通 SSE 用例遇到 AWS Quick WebSocket 握手失败，单独复测仍出现该错误。
- [x] 增加文本工具调用的结束标签回归。 `node --test quick-web-refresh.test.mjs` 共 12 项通过。真实 JSON 工具调用通过，真实 SSE 工具调用首次返回 `fetch failed`，单独复测通过。
- [x] 复现 SSE 过滤器丢弃缺少右花括号的工具调用。修复后，JSON 和 SSE 均保留无效调用原文，并继续转换同一回复中的有效调用。`node --test quick-web-refresh.test.mjs` 共 19 项通过，`node --check aws-quick-openai-api.mjs` 和 `git diff --check` 通过。尚未验证 Agent DSH 页面上的实际显示。
- [x] 兼容缺少单个外层右花括号的工具调用。`node --test quick-web-refresh.test.mjs` 共 21 项通过，覆盖 JSON 和 SSE 的括号补全、参数保留及无效转义回退。`node --check aws-quick-openai-api.mjs` 和 `git diff --check` 通过。尚未验证运行中的 Agent DSH。
