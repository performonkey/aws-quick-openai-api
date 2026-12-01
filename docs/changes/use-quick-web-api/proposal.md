# 迁移 AWS Quick 网页 API

## Why

代理使用浏览器扩展的登录入口和聊天客户端标识。切换到 AWS Quick 网页聊天入口。

## What Changes

- 从网页聊天页读取账号和 CSRF 配置。
- 使用 桌面版 `surfaceType` 连接 Quick WebSocket 代理。
- 使用缓存 Cookie 迁移扩展凭证。迁移成功后保存网页凭证。

## Capabilities

- `quick-upstream` 接入网页聊天服务。

## Impact

`creds` 和 `serve` 使用网页凭证。OpenAI HTTP 接口继续提供模型列表、流式输出和普通回复。
