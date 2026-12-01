# 网页上游接入设计

```text
[聊天页 Cookie] ──▶ [网页账号与 CSRF 配置] ──▶ [Quick WebSocket 代理] ──▶ [OpenAI 客户端]
```

凭证获取和刷新请求聊天页，使用最终页面源建立 WebSocket。WebSocket 请求设置 桌面版 `surfaceType`（Windows 为 `QUICK_WORK_DESKTOP_WINDOWS`，其他平台为 `QUICK_WORK_DESKTOP_MAC`），沿用 RPC v2 CBOR 帧和已有对话 ID。每个会话复用自己的连接。

旧凭证文件提供迁移用的 Cookie。服务从网页重新取得账号和 CSRF 配置后，再原子替换凭证文件。登录失败时保留原文件。

聊天优先复用已建立的 WebSocket。需要新建连接时才检查 50 分钟的刷新周期，继续使用默认 60 秒提前量。网页配置请求共享 15 秒上限，包含重定向和读取响应正文。并发请求等待同一次刷新。

发送消息前，明确鉴权失败触发一次强制刷新。普通连接失败等待 500 毫秒后重连一次。发送消息后，连接或上游错误返回调用方，避免重复提交消息。Node WebSocket 错误事件可能省略 HTTP 状态，代理通过 Undici 的响应头诊断事件识别同一握手的 HTTP 401。
