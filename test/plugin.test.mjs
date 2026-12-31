// Simulates the Magpie plugin host: loads the OpenCode v1 export, checks declared hooks/options
// and starts the embedded adapter with a fake JWT (no upstream call is made).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import mod, { _internal, PROVIDER } from '../index.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imyaigc-plugin-test-'));
const opts = { autoDeleteConversation: true, includeReasoning: true, showDisabledModels: false };
const input = { directory: dir, magpie: { option: (provider, key) => (provider === PROVIDER ? opts[key] : undefined) } };
try {
  assert.equal(mod.id, 'imyaigc');
  assert.equal(typeof mod.server, 'function');
  const hooks = await mod.server(input, {});
  assert.equal(typeof hooks.config, 'function');
  assert.equal(typeof hooks.auth.loader, 'function');
  assert.equal(typeof hooks.auth.usage, 'function');
  assert.equal(typeof hooks.provider.models, 'function');
  assert.equal(hooks.auth.provider, PROVIDER);
  assert.equal(hooks.auth.methods[0].type, 'api');

  const cfg = {};
  await hooks.config(cfg);
  assert.equal(cfg.provider[PROVIDER].npm, '@ai-sdk/openai-compatible');
  assert.ok(cfg.provider[PROVIDER].models['265']);

  const decl = Object.fromEntries(hooks.auth.options.map((o) => [o.key, o]));
  assert.deepEqual(Object.keys(decl), ['autoDeleteConversation', 'includeReasoning', 'showDisabledModels', 'autoSolveCaptcha']);
  assert.equal(decl.autoDeleteConversation.default, true);
  assert.equal(decl.autoDeleteConversation.labels.zh, '自动删除对话');
  assert.equal(decl.autoDeleteConversation.placement, 'top');
  assert.equal(decl.includeReasoning.default, true);
  assert.equal(decl.includeReasoning.labels.zh, '包含思考内容');
  assert.equal(decl.includeReasoning.placement, 'top');
  assert.equal(decl.showDisabledModels.default, undefined); // Magpie only accepts default:true; omitted means off
  assert.equal(decl.showDisabledModels.labels.zh, '显示维护中模型');
  assert.equal(decl.autoSolveCaptcha.default, true);
  assert.equal(decl.autoSolveCaptcha.labels.zh, '自动过滑块验证');
  assert.equal(typeof hooks.auth.checkin, 'function');

  // Unauthenticated calls do not spawn anything.
  const fallback = await hooks.provider.models({ models: { '265': { name: 'fallback' } } }, { auth: { type: 'api', key: '' } });
  assert.equal(fallback['265'].name, 'fallback');
  assert.deepEqual(await hooks.auth.usage(async () => ({ type: 'api', key: '' })), { windows: [] });

  // Loader with a fake key: child only needs to answer /health, no IMYAI network request.
  const loader = await hooks.auth.loader(async () => ({ type: 'api', key: 'fake.jwt.for.local.health' }));
  const root = loader.baseURL.replace(/\/v1$/, '');
  const h1 = await (await loader.fetch(`${root}/health`)).json();
  assert.equal(h1.ok, true);
  assert.equal(h1.context_mode, 'stateless');
  assert.equal(h1.include_reasoning, true);
  assert.equal(loader.baseURL.endsWith('/v1'), true);
  assert.ok(loader.apiKey.length >= 32);

  // Toggling Modifier options in the host changes the embedded adapter without re-login.
  opts.autoDeleteConversation = false;
  opts.includeReasoning = false;
  const h2 = await (await loader.fetch(`${root}/health`)).json();
  assert.equal(h2.context_mode, 'native');
  assert.equal(h2.include_reasoning, false);
  opts.autoDeleteConversation = true;
  opts.includeReasoning = true;
  const h3 = await (await loader.fetch(`${root}/v1/health`)).json();
  assert.equal(h3.context_mode, 'stateless');
  assert.equal(h3.include_reasoning, true);

  // Transient CDN failures (Cloudflare 522 etc.) are retried; permanent errors are not.
  let calls = 0;
  const ok = await _internal.withRetry(async () => {
    calls += 1;
    if (calls < 3) throw Object.assign(new Error('HTTP 522'), { status: 522 });
    return 'recovered';
  }, { attempts: 3, baseMs: 5 });
  assert.equal(ok, 'recovered');
  assert.equal(calls, 3);
  let authCalls = 0;
  await assert.rejects(() => _internal.withRetry(async () => { authCalls += 1; throw Object.assign(new Error('bad jwt'), { status: 401 }); }, { attempts: 3, baseMs: 5 }));
  assert.equal(authCalls, 1); // 401 is not retried
  console.log('plugin test: all checks passed');
} finally {
  _internal.stopBackends();
  await new Promise((r) => setTimeout(r, 600));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'data'), { recursive: true, force: true });
}
