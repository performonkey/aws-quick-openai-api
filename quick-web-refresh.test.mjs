import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./aws-quick-openai-api.mjs', import.meta.url));

function installMockUpstream(record, requestHeaders) {
  const scenario = process.env.QUICK_TEST_SCENARIO;
  let connectionCount = 0;
  let sendCount = 0;
  let refreshSignal;
  const now = Date.now;
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  AbortSignal.timeout = (ms) => {
    record('mock:timeout', ms);
    return timeout(150);
  };

  globalThis.fetch = async (url, { signal }) => {
    record('mock:refresh');
    if (scenario === 'reuse') throw new Error('Chat page unavailable');
    if (scenario === 'timeout') {
      if (!refreshSignal) {
        refreshSignal = signal;
        return Response.redirect('https://quick.aws.com/sn/start/chat', 302);
      }
      if (signal !== refreshSignal) throw new Error('Refresh deadline changed after redirect');
      return new Response(new ReadableStream({
        start(controller) {
          if (signal.aborted) controller.error(signal.reason);
          else signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        },
      }));
    }
    return new Response('<div id="page-config">{"csrf":"new-csrf","awsAccountId":"123456789012"}</div>');
  };

  globalThis.WebSocket = class MockWebSocket extends EventTarget {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 0;

    constructor(url, options) {
      super();
      const number = ++connectionCount;
      record('mock:connect', options.headers['x-amzn-csrf-token']);

      queueMicrotask(() => {
        if (scenario === 'forbidden') {
          const handshake = new URL(url.replace(/^wss:/, 'https:'));
          requestHeaders.publish({
            request: { origin: handshake.origin, path: handshake.pathname + handshake.search },
            response: { statusCode: 403 },
          });
          this.dispatchEvent(new Event('error'));
          return;
        }
        if (scenario === 'auth-rejected' || (number === 1 && ['auth', 'network'].includes(scenario))) {
          const handshake = new URL(url.replace(/^wss:/, 'https:'));
          if (scenario !== 'auth-rejected') {
            requestHeaders.publish({
              request: {
                origin: handshake.origin,
                path: handshake.pathname + handshake.search + (scenario === 'network' ? '&other=1' : ''),
              },
              response: { statusCode: 401 },
            });
          }
          const error = scenario === 'auth-rejected'
            ? Object.assign(new Error('upgrade rejected'), { statusCode: 401 })
            : new Error('socket disconnected');
          this.dispatchEvent(Object.assign(new Event('error'), { error }));
          return;
        }

        this.readyState = MockWebSocket.OPEN;
        this.dispatchEvent(new Event('open'));
        this.deliver({ type: 'session_established' });
      });
    }

    deliver(message) {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
    }

    send(frame) {
      const bytes = Buffer.from(frame);
      if (scenario === 'native-tool') {
        const start = bytes.indexOf('{"type":');
        const message = JSON.parse(bytes.subarray(start, -4).toString());
        queueMicrotask(() => {
          if (message.type === 'user_message') {
            record('mock:send');
            this.deliver({
              type: 'tool_call',
              payload: { tool_call_id: 'upstream-call-1', tool_name: 'LOOKUP_FIXTURE', arguments: { key: 'blue' } },
            });
          } else if (message.type === 'tool_result') {
            record('mock:tool-result', message.payload.tool_call_id, message.payload.result);
            this.deliver({ type: 'done', payload: { text: message.payload.result } });
          }
        });
        return;
      }
      if (!bytes.includes(Buffer.from('user_message'))) return;
      const number = ++sendCount;
      record('mock:send');
      queueMicrotask(() => {
        if (scenario === 'post-send' || (scenario === 'reuse-fails' && number === 2)) {
          this.deliver({ type: 'text_delta', payload: { delta: 'partial' } });
          this.deliver({ type: 'error', payload: { message: 'Tenant service stream error' } });
          return;
        }
        if (scenario === 'reuse' && number === 1) Date.now = () => now() + 2 * 60 * 60 * 1000;
        if (['swift-fenced-bash-tool', 'missing-outer-brace', 'malformed-bash-tool', 'mixed-bash-tools'].includes(scenario)) {
          const call = String.raw`<qw_tool_call>{"name":"bash","arguments":{"description":"确认删除与注释修改是否已落盘，并查看当前改动","command":"cd /home/liujh/workspaces/aipy/.agents/worktrees/character-mixed-models/desktop && grep -rn 'resolveVRMPackage\\|resolveLive2DPackage\\|selectedModelType' src | head; echo refs-exit=$?; git status --short; git diff --stat | tail -8"}}</qw_tool_call>`;
          const incomplete = call.replace('}}</qw_tool_call>', '}</qw_tool_call>');
          const chunks = scenario === 'swift-fenced-bash-tool'
            ? [
                '```swift\n上一条删除命令没有返回结果,我不知道它是否执行成功。先查实际状态,再决定要不要重做。\n\n',
                call,
                '\n```',
              ]
            : ['我重发状态检查,这次只做一件事,等结果回来再继续。\n\n', incomplete];
          if (scenario === 'malformed-bash-tool') chunks[1] = incomplete.replaceAll(String.raw`\\|`, String.raw`\|`);
          if (scenario === 'mixed-bash-tools') chunks.splice(1, 1, call.replace('}}</qw_tool_call>', '</qw_tool_call>'), '\n', call);
          for (const delta of chunks) {
            this.deliver({ type: 'text_delta', payload: { delta } });
          }
          this.deliver({ type: 'done' });
          return;
        }
        if (scenario === 'text-tool-tag' || scenario === 'inline-tool-tag') {
          const opening = '<qw_tool_call>{"name":"write","arguments":{"content":"';
          const chunks = scenario === 'text-tool-tag'
            ? [
                'before\n', opening, '</invoke>', ' \\"quoted\\""}}</custom_',
                '42> \r', '\n', opening, 'second"}}</qw_tool_call>', '\n',
                opening, 'third"}}</invoke>',
              ]
            : [opening, 'inline"}}</invoke>', ' keep this text'];
          for (const delta of chunks) {
            this.deliver({ type: 'text_delta', payload: { delta } });
          }
          this.deliver({ type: 'done' });
          return;
        }
        this.deliver({ type: 'done', payload: { text: 'OK' } });
      });
    }

    close() {
      if (this.readyState === MockWebSocket.CLOSED) return;
      this.readyState = MockWebSocket.CLOSED;
      this.dispatchEvent(new CloseEvent('close', { code: 1000 }));
    }
  };
}

async function startProxy(t, scenario, { expired = false } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'quick-refresh-test-'));
  let child;
  let exit;
  t.after(async () => {
    child?.kill();
    await exit;
    await rm(dir, { recursive: true, force: true });
  });
  const credsFile = path.join(dir, 'credentials.json');
  await writeFile(credsFile, JSON.stringify({
    provider: 'web',
    cookie: 'mock=1',
    csrfToken: 'old-csrf',
    accountId: '123456789012',
    serviceEndpoint: 'https://quick.aws.com',
    usableUntil: Math.floor(Date.now() / 1000) + (expired ? -1 : 3600),
  }));

  const eventsFile = path.join(dir, 'events.log');
  await writeFile(eventsFile, '');
  const preloadSource = `
    import { appendFileSync } from 'node:fs';
    import { channel } from 'node:diagnostics_channel';
    const record = (...parts) => appendFileSync(${JSON.stringify(eventsFile)}, parts.join(' ') + '\\n');
    (${installMockUpstream})(record, channel('undici:request:headers'));
  `;
  const preload = 'data:text/javascript,' + encodeURIComponent(preloadSource);
  const args = [
    '--import', preload, cli, 'serve', '--port', '0', '--host', '127.0.0.1',
    '--creds-file', credsFile, '--sessions-file', path.join(dir, 'sessions.json'),
    '--no-save', '--api-key', 'local-test-key',
  ];
  child = spawn(process.execPath, args, {
    env: { ...process.env, QUICK_TEST_SCENARIO: scenario },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  exit = new Promise((resolve) => child.once('close', resolve));
  child.stderr.setEncoding('utf8');
  let logs = '';
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(logs || 'Proxy startup timed out')), 5000);
    child.once('error', reject);
    child.once('close', () => {
      clearTimeout(timer);
      reject(new Error(logs || 'Proxy exited during startup'));
    });
    child.stderr.on('data', (chunk) => {
      logs += chunk;
      const base = logs.match(/Listening on (http:\/\/127\.0\.0\.1:\d+\/v1)/)?.[1];
      if (base) {
        clearTimeout(timer);
        resolve(base);
      }
    });
  });

  async function chat(messages, { stream = false, sessionId = 'refresh-test', tools } = {}) {
    const response = await fetch(url + '/chat/completions', {
      method: 'POST',
      headers: {
        authorization: 'Bearer local-test-key',
        'content-type': 'application/json',
        'x-session-id': sessionId,
      },
      body: JSON.stringify({ model: 'quick-fast', stream, messages, tools }),
      signal: AbortSignal.timeout(5000),
    });
    return { status: response.status, body: await response.text() };
  }
  return {
    chat,
    get events() {
      return readFileSync(eventsFile, 'utf8').trim().split('\n').filter(Boolean);
    },
  };
}

const first = [{ role: 'user', content: 'first turn' }];
const followup = [...first, { role: 'assistant', content: 'OK' }, { role: 'user', content: 'second turn' }];

test('凭证达到刷新阈值后，聊天优先复用可用连接', async (t) => {
  const proxy = await startProxy(t, 'reuse');
  assert.equal((await proxy.chat(first)).status, 200);
  assert.equal((await proxy.chat(followup)).status, 200);
  assert.deepEqual(proxy.events, ['mock:connect old-csrf', 'mock:send', 'mock:send']);
});

test('握手明确返回 401 后，刷新凭证并用新 CSRF 重连', async (t) => {
  const proxy = await startProxy(t, 'auth');
  assert.equal((await proxy.chat(first)).status, 200);
  assert.deepEqual(proxy.events, [
    'mock:connect old-csrf', 'mock:timeout 15000', 'mock:refresh', 'mock:connect new-csrf', 'mock:send',
  ]);
});

test('重连后再次收到 401，返回错误并限制刷新次数', async (t) => {
  const proxy = await startProxy(t, 'auth-rejected');
  assert.equal((await proxy.chat(first)).status, 500);
  assert.deepEqual(proxy.events, [
    'mock:connect old-csrf', 'mock:timeout 15000', 'mock:refresh', 'mock:connect new-csrf',
  ]);
});

test('通用握手错误重连一次，保留现有凭证', async (t) => {
  const proxy = await startProxy(t, 'network');
  assert.equal((await proxy.chat(first)).status, 200);
  assert.deepEqual(proxy.events, ['mock:connect old-csrf', 'mock:connect old-csrf', 'mock:send']);
});

test('握手错误事件缺少详情时，返回 HTTP 403', async (t) => {
  const proxy = await startProxy(t, 'forbidden');
  const { status, body } = await proxy.chat(first);
  assert.equal(status, 500);
  assert.match(body, /HTTP 403/);
  assert.deepEqual(proxy.events, ['mock:connect old-csrf', 'mock:connect old-csrf']);
});

test('新连接发送后发生流错误，转发部分回复和错误，发送一次', async (t) => {
  const proxy = await startProxy(t, 'post-send');
  const { status, body } = await proxy.chat(first, { stream: true });
  assert.equal(status, 200);
  assert.match(body, /"content":"partial"/);
  assert.match(body, /"error":\{"message":"Tenant service stream error"\}/);
  assert.deepEqual(proxy.events, ['mock:connect old-csrf', 'mock:send']);
});

test('复用连接发送后发生流错误，返回错误并结束当前请求', async (t) => {
  const proxy = await startProxy(t, 'reuse-fails');
  assert.equal((await proxy.chat(first)).status, 200);
  const { status, body } = await proxy.chat(followup);
  assert.equal(status, 500);
  assert.match(body, /Tenant service stream error/);
  assert.deepEqual(proxy.events, ['mock:connect old-csrf', 'mock:send', 'mock:send']);
});

test('并发请求共用刷新，重定向和正文共用 15 秒上限', async (t) => {
  const proxy = await startProxy(t, 'timeout', { expired: true });
  const responses = await Promise.all([
    proxy.chat(first, { sessionId: 'one' }),
    proxy.chat(first, { sessionId: 'two' }),
  ]);
  for (const { status, body } of responses) {
    assert.equal(status, 500);
    assert.match(body, /aborted due to timeout/i);
  }
  assert.deepEqual(proxy.events, ['mock:timeout 15000', 'mock:refresh', 'mock:refresh']);
});

test('原生工具调用使用 OpenAI 调用 ID 回传，并在原 WebSocket 恢复回复', async (t) => {
  const proxy = await startProxy(t, 'native-tool');
  const tools = [{ type: 'function', function: { name: 'lookup_fixture', parameters: { type: 'object' } } }];
  const firstResponse = await proxy.chat(first, { tools });
  assert.equal(firstResponse.status, 200);
  const [choice] = JSON.parse(firstResponse.body).choices;
  assert.equal(choice.finish_reason, 'tool_calls');
  const [call] = choice.message.tool_calls;
  assert.match(call.id, /^call_/);
  assert.equal(call.function.name, 'lookup_fixture');
  assert.deepEqual(JSON.parse(call.function.arguments), { key: 'blue' });

  const secondResponse = await proxy.chat([
    ...first,
    choice.message,
    { role: 'tool', tool_call_id: call.id, content: 'fixture-result' },
  ], { tools });
  assert.equal(secondResponse.status, 200);
  const [finalChoice] = JSON.parse(secondResponse.body).choices;
  assert.equal(finalChoice.finish_reason, 'stop');
  assert.equal(finalChoice.message.content, 'fixture-result');
  assert.deepEqual(proxy.events, ['mock:connect old-csrf', 'mock:send', 'mock:tool-result upstream-call-1 fixture-result']);
});

for (const stream of [false, true]) {
  const mode = stream ? 'SSE' : 'JSON';
  const tools = [{ type: 'function', function: { name: 'write', parameters: { type: 'object' } } }];
  const bashTools = [{ type: 'function', function: { name: 'bash', parameters: { type: 'object' } } }];

  function choicesFromResponse({ status, body }) {
    assert.equal(status, 200);
    if (!stream) return JSON.parse(body).choices;
    const frames = body.split(/\r?\n/).filter((line) => line.startsWith('data: ')).map((line) => line.slice(6));
    assert.equal(frames.pop(), '[DONE]');
    return frames.flatMap((frame) => JSON.parse(frame).choices);
  }

  test(`${mode} 工具调用接受行尾的任意单词结束标签，保留参数中的标签`, async (t) => {
    const proxy = await startProxy(t, 'text-tool-tag');
    const choices = choicesFromResponse(await proxy.chat(first, { stream, tools }));
    const calls = choices.flatMap((choice) => choice.message?.tool_calls ?? choice.delta?.tool_calls ?? []);
    assert.ok(choices.some((choice) => choice.finish_reason === 'tool_calls'));
    assert.deepEqual(calls.map((call) => ({
      name: call.function.name,
      ...JSON.parse(call.function.arguments),
    })), [
      { name: 'write', content: '</invoke> "quoted"' },
      { name: 'write', content: 'second' },
      { name: 'write', content: 'third' },
    ]);
    const text = choices.map((choice) => choice.message?.content ?? choice.delta?.content ?? '').join('');
    assert.equal(text.trim(), 'before');
  });

  test(`${mode} 工具调用保留同一行仍有后续文本的结束标签`, async (t) => {
    const proxy = await startProxy(t, 'inline-tool-tag');
    const choices = choicesFromResponse(await proxy.chat(first, { stream, tools }));
    assert.ok(choices.some((choice) => choice.finish_reason === 'stop'));
    assert.ok(choices.every((choice) => !(choice.message?.tool_calls ?? choice.delta?.tool_calls)?.length));
    const text = choices.map((choice) => choice.message?.content ?? choice.delta?.content ?? '').join('');
    assert.equal(text, '<qw_tool_call>{"name":"write","arguments":{"content":"inline"}}</invoke> keep this text');
  });

  for (const [scenario, title] of [
    ['swift-fenced-bash-tool', '解析 swift 代码块中以换行结束的 bash 工具调用'],
    ['missing-outer-brace', '补全工具调用的单个外层右花括号'],
  ]) {
    test(`${mode} ${title}并保留反斜杠`, async (t) => {
      const proxy = await startProxy(t, scenario);
      const choices = choicesFromResponse(await proxy.chat(first, { stream, tools: bashTools }));
      const calls = choices.flatMap((choice) => choice.message?.tool_calls ?? choice.delta?.tool_calls ?? []);
      assert.ok(choices.some((choice) => choice.finish_reason === 'tool_calls'));
      assert.equal(calls.length, 1);
      assert.equal(calls[0].function.name, 'bash');
      assert.deepEqual(JSON.parse(calls[0].function.arguments), {
        description: '确认删除与注释修改是否已落盘，并查看当前改动',
        command: String.raw`cd /home/liujh/workspaces/aipy/.agents/worktrees/character-mixed-models/desktop && grep -rn 'resolveVRMPackage\|resolveLive2DPackage\|selectedModelType' src | head; echo refs-exit=$?; git status --short; git diff --stat | tail -8`,
      });
    });
  }

  test(`${mode} 保留含无效 JSON 转义的工具调用原文`, async (t) => {
    const proxy = await startProxy(t, 'malformed-bash-tool');
    const choices = choicesFromResponse(await proxy.chat(first, { stream, tools: bashTools }));
    assert.ok(choices.some((choice) => choice.finish_reason === 'stop'));
    assert.ok(choices.every((choice) => !(choice.message?.tool_calls ?? choice.delta?.tool_calls)?.length));
    const text = choices.map((choice) => choice.message?.content ?? choice.delta?.content ?? '').join('');
    assert.match(text, /^我重发状态检查,这次只做一件事,等结果回来再继续。\n\n<qw_tool_call>/);
    assert.ok(text.includes(String.raw`resolveVRMPackage\|resolveLive2DPackage`));
    assert.ok(text.endsWith('tail -8"}</qw_tool_call>'));
  });

  test(`${mode} 解析有效调用时仍保留同一回复中无法解析的工具调用原文`, async (t) => {
    const proxy = await startProxy(t, 'mixed-bash-tools');
    const choices = choicesFromResponse(await proxy.chat(first, { stream, tools: bashTools }));
    const calls = choices.flatMap((choice) => choice.message?.tool_calls ?? choice.delta?.tool_calls ?? []);
    assert.ok(choices.some((choice) => choice.finish_reason === 'tool_calls'));
    assert.deepEqual(calls.map((call) => call.function.name), ['bash']);
    const text = choices.map((choice) => choice.message?.content ?? choice.delta?.content ?? '').join('');
    assert.equal(text.split('<qw_tool_call>').length - 1, 1);
    assert.ok(text.trimEnd().endsWith('tail -8"</qw_tool_call>'));
  });
}
