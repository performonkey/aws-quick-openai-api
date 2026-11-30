import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./aws-quick-openai-api.mjs', import.meta.url));
const apiKey = randomUUID();
const headers = { authorization: `Bearer ${apiKey}` };
let baseUrl;
let proxy;
let proxyExit;
let proxyLogs = '';
let sessionsDir;

function redactUrls(message) {
  return message.replace(/(?:https?|wss):\/\/[^\s"'<>?]+\?[^\s"'<>]*/g, (url) => url.split('?')[0]);
}

beforeEach(async () => {
  baseUrl = undefined;
  proxyLogs = '';
  sessionsDir = await mkdtemp(path.join(os.tmpdir(), 'quick-web-live-'));
  const args = [
    cli, 'serve', '--host', '127.0.0.1', '--port', '0',
    '--sessions-file', path.join(sessionsDir, 'sessions.json'),
    '--api-key', apiKey, '--no-save',
  ];
  if (process.env.QUICK_LIVE_CREDS_FILE) args.push('--creds-file', process.env.QUICK_LIVE_CREDS_FILE);
  proxy = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  proxyExit = new Promise((resolve) => proxy.once('close', resolve));
  proxy.stderr.setEncoding('utf8');

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('Proxy did not start within 30 seconds.')), 30_000);
    const onExit = (code) => finish(new Error(`Proxy exited at startup (${code}).`));
    const finish = (error) => {
      clearTimeout(timer);
      proxy.off('close', onExit);
      proxy.off('error', finish);
      if (error) reject(new Error(`${error.message}\n${redactUrls(proxyLogs).trim()}`));
      else resolve();
    };

    proxy.on('error', finish);
    proxy.on('close', onExit);
    proxy.stderr.on('data', (chunk) => {
      proxyLogs = (proxyLogs + chunk).slice(-8192);
      if (baseUrl) return;
      const ready = proxyLogs.match(/Listening on (http:\/\/127\.0\.0\.1:\d+\/v1) \(provider=([^,]+),/);
      if (!ready) return;
      baseUrl = ready[1];
      finish(ready[2] === 'web' ? undefined : new Error(`Expected a web proxy, got provider=${ready[2]}.`));
    });
  });
});

afterEach(async () => {
  proxy?.kill();
  await proxyExit;
  if (sessionsDir) await rm(sessionsDir, { recursive: true, force: true });
});

async function request(route, body) {
  const response = await fetch(baseUrl + route, {
    headers: body ? { ...headers, 'content-type': 'application/json' } : headers,
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(90_000),
  });
  const text = await response.text();
  assert.equal(response.status, 200, redactUrls(text));
  return { text, contentType: response.headers.get('content-type') };
}

function completionBody(marker, stream) {
  return {
    model: 'quick-fast',
    messages: [{ role: 'user', content: `Reply with exactly this word: ${marker}` }],
    stream,
  };
}

function readSse(text, contentType) {
  assert.match(contentType, /^text\/event-stream\b/);
  const frames = text.split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim());
  assert.equal(frames.pop(), '[DONE]');
  const chunks = frames.map((frame) => JSON.parse(frame));
  for (const chunk of chunks) assert.ifError(chunk.error?.message);
  return chunks.flatMap((chunk) => chunk.choices);
}

test('GET /v1/models exposes Quick models', async () => {
  const response = await request('/models');
  const body = JSON.parse(response.text);
  assert.equal(body.object, 'list');
  assert.ok(body.data.some(({ id }) => id === 'quick-fast'));
});

test('POST /v1/chat/completions returns a real Quick reply', async () => {
  const marker = 'PONG';
  const { text } = await request('/chat/completions', completionBody(marker, false));
  const body = JSON.parse(text);
  assert.equal(body.object, 'chat.completion');
  const [choice] = body.choices;
  assert.equal(choice.message.role, 'assistant');
  assert.match(choice.message.content, /\bPONG\b/i);
  assert.equal(choice.finish_reason, 'stop');
});

test('POST /v1/chat/completions streams a real Quick reply and [DONE]', async () => {
  const { text, contentType } = await request('/chat/completions', completionBody('READY', true));
  const choices = readSse(text, contentType);
  assert.ok(choices.some((choice) => choice.finish_reason === 'stop'));
  const content = choices.map((choice) => choice.delta?.content ?? '').join('');
  assert.match(content, /\bREADY\b/i);
});

const fixtureName = 'lookup_fixture_code';
const fixtureKey = 'blue';
const fixtureTools = [{
  type: 'function',
  function: {
    name: fixtureName,
    description: 'Look up a test code by key in a local in-memory fixture.',
    parameters: {
      type: 'object',
      properties: { key: { type: 'string' } },
      required: ['key'],
      additionalProperties: false,
    },
  },
}];

for (const stream of [false, true]) {
  test(`Quick returns a tool call and uses the client result (${stream ? 'SSE' : 'JSON'})`, async () => {
    const body = {
      model: 'quick-fast',
      session_id: randomUUID(),
      stream,
      tools: fixtureTools,
      tool_choice: { type: 'function', function: { name: fixtureName } },
      messages: [{
        role: 'user',
        content: `Call ${fixtureName} with key "${fixtureKey}". After you receive the tool output, reply with its code exactly.`,
      }],
    };
    const first = await request('/chat/completions', body);
    const choices = stream ? readSse(first.text, first.contentType) : JSON.parse(first.text).choices;
    assert.ok(choices.some((choice) => choice.finish_reason === 'tool_calls'), first.text);
    const toolCalls = choices.flatMap((choice) => choice.message?.tool_calls ?? choice.delta?.tool_calls ?? []);
    assert.equal(toolCalls.length, 1);
    const [{ id, type, function: fn }] = toolCalls;
    assert.match(id, /^call_/);
    assert.equal(type, 'function');
    assert.equal(fn.name, fixtureName);
    assert.deepEqual(JSON.parse(fn.arguments), { key: fixtureKey });

    const fixture = new Map([[fixtureKey, `FIXTURE-${randomUUID().slice(0, 8)}`]]);
    const code = fixture.get(JSON.parse(fn.arguments).key);
    const result = await request('/chat/completions', {
      ...body,
      tool_choice: 'none',
      messages: [
        ...body.messages,
        { role: 'assistant', content: null, tool_calls: [{ id, type, function: fn }] },
        { role: 'tool', tool_call_id: id, content: JSON.stringify({ code }) },
      ],
    });
    const final = stream ? readSse(result.text, result.contentType) : JSON.parse(result.text).choices;
    assert.ok(final.some((choice) => choice.finish_reason === 'stop'), result.text);
    assert.ok(final.map((choice) => choice.message?.content ?? choice.delta?.content ?? '').join('').includes(code));
  });
}
