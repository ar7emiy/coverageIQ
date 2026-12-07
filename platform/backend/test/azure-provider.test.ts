// The real Azure OpenAI provider against a local stand-in for the Azure
// endpoint: checks the exact request shape (deployment URL, api-version,
// api-key header, strict json_schema, page images for OCR) and the handling
// of refusals, truncation, content filtering and HTTP errors.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '../src/config.js';
import { createProvider, LlmError } from '../src/agent/llm.js';

type Captured = { url: string; headers: http.IncomingHttpHeaders; body: any };
const captured: Captured[] = [];
let respond: (body: any) => { status: number; json: any } = () => ({ status: 200, json: {} });

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', c => (raw += c));
  req.on('end', () => {
    const body = JSON.parse(raw || '{}');
    captured.push({ url: req.url!, headers: req.headers, body });
    const r = respond(body);
    res.writeHead(r.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(r.json));
  });
});
await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
after(() => server.close());
const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

function completion(content: string | null, finish = 'stop', extra: Record<string, unknown> = {}) {
  return {
    id: 'x', object: 'chat.completion', created: 0, model: 'gpt',
    choices: [{ index: 0, finish_reason: finish, message: { role: 'assistant', content, refusal: null, ...extra } }],
    usage: { prompt_tokens: 1200, completion_tokens: 80, total_tokens: 1280, prompt_tokens_details: { cached_tokens: 1024 } },
  };
}

async function provider(env: Record<string, string> = {}) {
  const saved = { ...process.env };
  Object.assign(process.env, {
    AZURE_OPENAI_ENDPOINT: endpoint, AZURE_OPENAI_API_KEY: 'test-key', AZURE_OPENAI_DEPLOYMENT: 'ciq-main',
    LLM_MAX_RETRIES: '0', LLM_REASONING_EFFORT: '', LLM_TEMPERATURE: '', LLM_PROVIDER: '', OPENAI_API_KEY: '',
  }, env);
  try {
    return await createProvider(loadConfig());
  } finally {
    process.env = saved;
  }
}

test('structured call: deployment URL, api-version, key header, strict schema, cached-token usage', async () => {
  captured.length = 0;
  respond = () => ({ status: 200, json: completion('{"ok":true}') });
  const p = await provider({ LLM_TEMPERATURE: '0' });
  assert.equal(p.name, 'azure-openai');
  assert.equal(p.model, 'ciq-main');
  const r = await p.structured<{ ok: boolean }>({ name: 'rule_evaluation', schema: { type: 'object' }, system: 'SYS', userParts: ['DOC', 'TASK'] });
  assert.deepEqual(r.data, { ok: true });
  assert.deepEqual(r.usage, { promptTokens: 1200, completionTokens: 80, cachedTokens: 1024, calls: 1 });

  const c = captured[0];
  assert.equal(c.url, '/openai/deployments/ciq-main/chat/completions?api-version=2024-10-21');
  assert.equal(c.headers['api-key'], 'test-key');
  assert.deepEqual(c.body.messages, [
    { role: 'system', content: 'SYS' },
    { role: 'user', content: 'DOC' },
    { role: 'user', content: 'TASK' },
  ]);
  assert.deepEqual(c.body.response_format, { type: 'json_schema', json_schema: { name: 'rule_evaluation', schema: { type: 'object' }, strict: true } });
  assert.equal(c.body.max_completion_tokens, 8000);
  assert.equal(c.body.temperature, 0);
  assert.equal(c.body.reasoning_effort, undefined);
});

test('OCR call goes to the vision deployment with a PNG data URL', async () => {
  captured.length = 0;
  respond = () => ({ status: 200, json: completion('PAGE TEXT') });
  const p = await provider({ AZURE_OPENAI_VISION_DEPLOYMENT: 'ciq-vision', LLM_REASONING_EFFORT: 'low' });
  const r = await p.transcribePage(Buffer.from('png-bytes'), 7);
  assert.equal(r.text, 'PAGE TEXT');
  const c = captured[0];
  assert.match(c.url, /^\/openai\/deployments\/ciq-vision\/chat\/completions\?/);
  const parts = c.body.messages[0].content;
  assert.match(parts[0].text, /\(Page 7\)/);
  assert.equal(parts[1].image_url.url, `data:image/png;base64,${Buffer.from('png-bytes').toString('base64')}`);
  assert.equal(c.body.reasoning_effort, 'low');
});

test('refusal, truncation, content filter, bad JSON and HTTP errors become LlmErrors', async () => {
  const p = await provider();
  const call = () => p.structured({ name: 'n', schema: {}, system: 's', userParts: ['d'] });
  const kind = async (k: string) => assert.rejects(call(), (e: unknown) => e instanceof LlmError && e.kind === k);

  respond = () => ({ status: 200, json: completion(null, 'stop', { refusal: 'no' }) });
  await kind('refusal');
  respond = () => ({ status: 200, json: completion('{"a":', 'length') });
  await kind('truncated');
  respond = () => ({ status: 200, json: completion(null, 'content_filter') });
  await kind('content-filter');
  respond = () => ({ status: 200, json: completion('not json') });
  await kind('invalid-json');
  respond = () => ({ status: 404, json: { error: { code: 'DeploymentNotFound', message: 'The API deployment for this resource does not exist.' } } });
  await assert.rejects(call(), (e: unknown) => e instanceof LlmError && /HTTP 404.*check the endpoint, deployment name/.test(e.message));
  respond = () => ({ status: 401, json: { error: { code: '401', message: 'Access denied' } } });
  await assert.rejects(call(), (e: unknown) => e instanceof LlmError && /HTTP 401.*managed identity/.test(e.message) && !/test-key/.test(e.message));
});

test('provider selection and validation', async () => {
  const saved = { ...process.env };
  try {
    for (const k of ['AZURE_OPENAI_ENDPOINT', 'OPENAI_API_KEY', 'LLM_PROVIDER']) delete process.env[k];
    assert.equal(loadConfig().llm.provider, 'mock');
    process.env.OPENAI_API_KEY = 'k';
    assert.equal(loadConfig().llm.provider, 'openai');
    process.env.AZURE_OPENAI_ENDPOINT = 'https://x.openai.azure.com';
    assert.equal(loadConfig().llm.provider, 'azure-openai');
    delete process.env.AZURE_OPENAI_DEPLOYMENT;
    await assert.rejects(createProvider(loadConfig()), /AZURE_OPENAI_DEPLOYMENT/);
    process.env.ROLE = 'bogus';
    assert.throws(() => loadConfig(), /ROLE must be/);
  } finally {
    process.env = saved;
  }
});
