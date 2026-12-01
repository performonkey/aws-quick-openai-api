## MODIFIED Requirements

### Requirement: AWS Quick 网页上游

代理 MUST 从网页聊天页提取账号和 CSRF 配置，并以 桌面版 `surfaceType` 建立聊天连接。

#### Scenario: 获取网页凭证

WHEN 聊天页返回有效的账号和 CSRF 配置，THEN `creds` 保存网页凭证，`serve` 用该凭证连接聊天服务。

#### Scenario: 迁移旧凭证

WHEN `serve` 读取扩展凭证，THEN 用缓存 Cookie 重新获取网页配置，成功后保存网页凭证，登录失败时保留原文件。

### Requirement: 网页凭证刷新与重试

代理 MUST 优先复用可用的 WebSocket。新建连接前，凭证达到本地刷新阈值时才请求网页配置。每次网页配置获取 MUST 在 15 秒内结束，包括重定向和正文读取。

#### Scenario: 已建立的连接继续服务

WHEN 同一个会话有可用连接，THEN 代理直接发送本轮消息，即使凭证已达到本地刷新阈值。

#### Scenario: 握手失败

WHEN 发送消息前发生明确的鉴权失败，THEN 代理强制刷新一次并重连。WHEN 发送消息前发生普通连接故障，THEN 代理使用原凭证重连一次。

#### Scenario: 发送后失败

WHEN 代理已发送本轮消息，且上游连接或消息处理失败，THEN 代理返回错误，当前请求结束，消息发送次数为一次。

#### Scenario: 并发刷新超时

WHEN 多个新连接等待同一次凭证刷新，且刷新达到 15 秒上限，THEN 所有等待者收到该次刷新错误。

### Requirement: 文本工具调用结束标签

代理 MUST 根据行尾的结束标签确定文本工具调用范围。

#### Scenario: 容忍工具调用结束标签名称不匹配

WHEN 文本工具调用以 `<qw_tool_call>` 开始，且 JSON 对象后出现位于换行或响应结尾前的 `</\w+>`，THEN JSON 和 SSE 响应均解析该工具调用。结束标签后可有空格或制表符。JSON 字符串内的标签作为原始参数内容，SSE 分片边界本身不构成行尾。
