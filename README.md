# aws-quick

将 **AWS Quick** 代理为标准 **OpenAI Compatible API** 的本地服务。代理连接 AWS Quick 网页 API，使用 Node.js 内置标准库。

## 功能特性

- **标准 OpenAI 接口**：提供 `/v1/models` 与 `/v1/chat/completions` 接口，支持流式输出（`stream`）、思考内容（`reasoning_content`）与工具调用（`tools`）。
- **多模型档位**：支持 `quick-fast`、`quick-balanced`、`quick-smart`。
- **浏览器登录与自动续期**：通过浏览器登录获取凭证并保存在 `./credentials.json`，运行期间自动刷新凭证。
- **多轮对话与会话保持**：支持多会话并发与上下文隔离；会话记录自动保存到 `./sessions.json`，服务重启后自动恢复。

## 环境要求

- **Node.js >= 22.12.0**

## 使用方法

### 1. 登录并保存凭证

```bash
node aws-quick-openai-api.mjs creds --alias <account>
```

将 `<account>` 替换为聊天页 URL 中 `/sn/account/` 后面的账号标识。按终端提示操作。
1. 在浏览器中打开终端输出的登录链接完成登录。
2. 登录成功后打开浏览器 DevTools -> **Network** 面板，选中聊天页 `/sn/account/<account>/start/chat` 的文档请求，复制 **Request Headers** 中完整的 **`cookie:`** 值。
3. 粘贴回终端并按回车确认，凭证会自动保存到 `./credentials.json`。

已有扩展凭证时，服务启动会尝试用缓存 Cookie 获取网页凭证。如果 AWS 要求重新登录，运行以下命令并复制聊天页的新 Cookie。

```bash
node aws-quick-openai-api.mjs creds --alias <account> --relogin
```

如果登录后的聊天页使用区域域名，首次运行 `creds` 时加上 `--endpoint <origin>`，例如 `--endpoint https://us-east-1.quicksight.aws.amazon.com`。

### 2. 启动本地代理服务

```bash
node aws-quick-openai-api.mjs serve --port 8080
```

常用启动参数：
- `--host <host>`：监听地址（默认 `127.0.0.1`）
- `--port <port>`：监听端口（默认 `8080`）
- `--creds-file <path>`：指定凭证文件路径（默认 `./credentials.json`）
- `--sessions-file <path>`：指定会话保存文件路径（默认 `./sessions.json`）
- `--api-key <key>`：可选，设置接口访问密钥（Bearer Token）
- `--debug`：开启调试日志

### 3. 调用示例

查看模型列表：

```bash
curl http://127.0.0.1:8080/v1/models
```

发送对话请求：

```bash
curl -X POST http://127.0.0.1:8080/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{
    "model": "quick-smart",
    "messages": [
      {"role": "user", "content": "你好"}
    ]
  }'
```

在支持 OpenAI 接口的客户端（如 Claude Code、Cursor、Continue、Open WebUI 等）中，将 **Base URL** 设为 `http://127.0.0.1:8080/v1`，模型填写 `quick-smart`、`quick-balanced` 或 `quick-fast` 即可使用。

## 真实 API 测试

保存有效的网页凭证后，运行以下命令。每个用例启动独立的本地代理，用于检查模型列表或向 AWS Quick 发送测试提示，验证 JSON 和 SSE 模式下的普通聊天、工具调用及工具结果回传。

```bash
node --test quick-web-live.test.mjs
```

默认读取项目目录下的 `credentials.json`。设置 `QUICK_LIVE_CREDS_FILE` 可指定凭证文件。测试使用临时会话目录，退出时自动清理。
