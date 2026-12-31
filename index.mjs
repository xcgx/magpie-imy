// Magpie / OpenCode v1 provider plugin for IMYAI (super.imyaigc.com).
// Magpie loads this file as the package `main`. It signs in with the IMYAI web JWT and runs the
// reverse-engineered adapter (src/server.mjs, OpenAI-compatible) as a private loopback child
// process, one per account configuration, so Magpie agents can use IMYAI models directly.
import { spawn } from 'node:child_process';
import net from 'node:net';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ImyaiClient } from './src/imyaigc.mjs';

export const PROVIDER = 'imyaigc';
const SERVER_PATH = fileURLToPath(new URL('./src/server.mjs', import.meta.url));
const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const backends = new Map();

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

const cleanName = (s) => String(s || '').replace(/[⭐🧠🔥✨📁▶️😎😊🔮🔬]/gu, '').replace(/\s+/g, ' ').trim();
// Curated order so Magpie's first-24 default list shows flagship/cheap models first.
const PINNED_FIRST = [265, 228, 3, 310, 299, 300, 283, 249, 271, 276, 247, 248, 225, 210, 293, 241, 318, 306, 307, 284, 289, 259, 242, 258];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Retry transient upstream/CDN failures (HTTP 429/5xx, network errors). */
async function withRetry(fn, { attempts = 3, baseMs = 600 } = {}) {
  let last;
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      const status = Number(e?.status || e?.code || 0);
      const retryable = !status || status === 429 || status >= 500 || /network|timed? ?out|ECONN|ETIMEDOUT|522/i.test(String(e?.message || ''));
      if (!retryable || i === attempts - 1) throw e;
      await sleep(baseMs * (2 ** i));
    }
  }
  throw last;
}

function modelCacheFile(opts) { return path.join(opts.dataDir || path.join(PLUGIN_DIR, 'data'), 'models.cache.json'); }
function readModelCache(opts) { try { const j = JSON.parse(fs.readFileSync(modelCacheFile(opts), 'utf8')); return Array.isArray(j.models) ? j.models : []; } catch { return []; } }
function writeModelCache(opts, models) { try { fs.mkdirSync(path.dirname(modelCacheFile(opts)), { recursive: true }); fs.writeFileSync(modelCacheFile(opts), JSON.stringify({ savedAt: new Date().toISOString(), models })); } catch { /* cache is best effort */ } }
function balanceCacheFile(opts) { return path.join(opts.dataDir || path.join(PLUGIN_DIR, 'data'), 'balance.cache.json'); }
function readBalanceCache(opts) { try { const j = JSON.parse(fs.readFileSync(balanceCacheFile(opts), 'utf8')); return j && Array.isArray(j.windows) ? j : null; } catch { return null; } }
function writeBalanceCache(opts, data) { try { fs.mkdirSync(path.dirname(balanceCacheFile(opts)), { recursive: true }); fs.writeFileSync(balanceCacheFile(opts), JSON.stringify({ savedAt: new Date().toISOString(), ...data })); } catch { /* cache is best effort */ } }
function debugLog(opts, msg) { if (!/^(1|true|yes)$/i.test(process.env.IMYAIGC_DEBUG || '')) return; try { const f = path.join(opts.dataDir || path.join(PLUGIN_DIR, 'data'), 'debug.log'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, `${new Date().toISOString()} ${msg}\n`); } catch { /* ignore */ } }

function jwtClaims(token) {
  try {
    const part = String(token).split('.')[1];
    if (!part) return {};
    return JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  } catch { return {}; }
}

/** Magpie names an API-key account "API key …tail" unless the sign-in carries an accountId.
 * Derive a friendly account name from the JWT (username, else email local part) and persist it. */
async function enrichAccountIdentity(input, auth, opts) {
  if (auth?.type !== 'api' || !auth.key) return;
  const claims = jwtClaims(auth.key);
  const username = String(claims.username || '').trim();
  const email = String(claims.email || '').trim();
  const accountId = username || (email ? email.split('@')[0] : '');
  if (!accountId) return;
  const current = auth.metadata || {};
  if (auth.accountId === accountId && current.username === username && current.email === email) return;
  try {
    const set = input?.client?.auth?.set;
    if (typeof set !== 'function') return;
    await set.call(input.client.auth, {
      path: { id: PROVIDER },
      body: { ...auth, type: 'api', accountId, metadata: { ...current, username: username || accountId, email: email || undefined } },
    });
    debugLog(opts, `account identity saved as ${accountId}`);
  } catch (e) { debugLog(opts, `account identity update failed: ${e?.message || e}`); }
}

async function startBackend(auth, opts = {}) {
  const token = String(auth?.key || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) throw new Error('IMYAI JWT is empty');
  const autoDelete = opts.autoDeleteConversation !== false;
  const includeReasoning = opts.includeReasoning !== false;
  const autoCaptcha = opts.autoCaptcha !== false;
  const key = crypto.createHash('sha256').update(JSON.stringify([token, autoDelete, includeReasoning, autoCaptcha, opts.socksProxyUrl || ''])).digest('hex').slice(0, 16);
  if (backends.has(key)) return backends.get(key);
  const port = await freePort();
  const localKey = crypto.randomBytes(24).toString('hex');
  const dataDir = opts.dataDir || path.join(PLUGIN_DIR, 'data');
  const env = {
    ...process.env,
    PORT: String(port), HOST: '127.0.0.1', IMYAI_API_KEY: localKey, IMYAI_TOKEN: token,
    // checked option: delete the upstream conversation right after each completed request (stateless).
    // unchecked: keep native multi-turn context in hidden temp groups, cleaned by TTL/shutdown.
    IMYAI_CONTEXT_MODE: autoDelete ? 'stateless' : 'native',
    IMYAI_INCLUDE_REASONING: includeReasoning ? '1' : '0',
    IMYAI_AUTO_CAPTCHA: autoCaptcha ? '1' : '0',
    IMYAI_USAGE_LOG: path.join(dataDir, 'usage.jsonl'),
    IMYAI_CONVERSATION_STORE: path.join(dataDir, 'conversations.json'),
  };
  // Explicit upstream proxy (SOCKS5 with username/password is passed through to the child).
  if (opts.socksProxyUrl) env.IMYAI_SOCKS_PROXY = opts.socksProxyUrl;
  const child = spawn(process.execPath, [SERVER_PATH], { cwd: PLUGIN_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-4000); });
  child.stdout.on('data', () => {});
  const backend = { child, port, base: `http://127.0.0.1:${port}`, localKey, key };
  backends.set(key, backend);
  child.once('exit', (code) => {
    backends.delete(key);
    if (code && code !== 0) console.error(`[imyaigc] adapter child exited (${code}): ${stderr.slice(-500)}`);
  });
  const deadline = Date.now() + 12000;
  for (;;) {
    if (child.exitCode !== null) { backends.delete(key); throw new Error(`IMYAI adapter failed to start: ${stderr.slice(-400)}`); }
    try {
      const r = await fetch(`${backend.base}/health`);
      if (r.ok) break;
    } catch { /* not listening yet */ }
    if (Date.now() > deadline) { try { child.kill(); } catch { /* ignore */ } backends.delete(key); throw new Error(`IMYAI adapter start timed out: ${stderr.slice(-400)}`); }
    await new Promise((r) => setTimeout(r, 120));
  }
  return backend;
}

function stopBackends() { for (const b of backends.values()) { try { b.child.kill('SIGTERM'); } catch { /* ignore */ } } backends.clear(); }
process.once('exit', stopBackends);

/**
 * OpenCode v1 plugin function. Magpie calls it with `{ client, directory, magpie, ... }`.
 * The second argument is the optional entry `options` from plugins.json.
 */
const ImyaiAuthPlugin = async (input = {}, options = {}) => {
  const readOption = (name, fallback = false) => {
    try { if (typeof input?.magpie?.option === 'function') return input.magpie.option(PROVIDER, name); } catch { /* older host */ }
    if (options && name in options) return options[name];
    return fallback;
  };
  const currentOpts = () => ({
    autoDeleteConversation: readOption('autoDeleteConversation', true) !== false,
    includeReasoning: readOption('includeReasoning', true) !== false,
    autoCaptcha: readOption('autoSolveCaptcha', true) !== false,
    showDisabledModels: readOption('showDisabledModels', false) === true,
    dataDir: options?.dataDir || (input?.directory ? path.join(input.directory, 'imyaigc-data') : undefined),
    socksProxyUrl: options?.socksProxyUrl || process.env.IMYAI_SOCKS_PROXY || '',
  });

  return {
    config: async (cfg) => {
      cfg.provider ??= {};
      cfg.provider[PROVIDER] ??= {
        name: 'IMYAI',
        npm: '@ai-sdk/openai-compatible', // Magpie gateway -> OpenAI chat completions -> our adapter
        api: 'http://127.0.0.1:1/v1',       // replaced per account by loader.baseURL
        models: {
          '265': { name: 'DeepSeek-V4.1-Flash-1214', limit: { context: 1048576, output: 393216 }, reasoning: true, tool_call: true, modalities: { input: ['text', 'image', 'file'], output: ['text'] } },
        },
      };
    },

    auth: {
      provider: PROVIDER,
      // Magpie draws these as Off/On switches in the provider editor (Plugin options).
      options: [
        {
          key: 'autoDeleteConversation',
          label: 'Auto-delete conversation',
          labels: { zh: '自动删除对话' },
          description: 'Delete the upstream IMYAI conversation immediately after every completed request. Off keeps native multi-turn context in hidden temp groups.',
          descriptions: { zh: '每次请求完成后立即删除上游 IMYAI 会话（隐私优先，不保留多轮上下文）。关闭则使用隐藏临时会话保留原生多轮上下文，并按 TTL/退出时清理。' },
          default: true,
          placement: 'top',
        },
        {
          key: 'includeReasoning',
          label: 'Include reasoning content',
          labels: { zh: '包含思考内容' },
          description: 'Return streamed model reasoning as reasoning_content (DeepSeek/OpenRouter style). Turn off to hide thinking from agents and save client-side tokens.',
          descriptions: { zh: '把上游 deltaReasoning 作为 reasoning_content 返回。关闭后不向 Agent 暴露思考过程。' },
          default: true,
          placement: 'top',
        },
        {
          key: 'showDisabledModels',
          label: 'Show unavailable models',
          labels: { zh: '显示维护中模型' },
          description: 'Also list IMYAI models whose upstream status is not enabled. They may fail or be under maintenance.',
          descriptions: { zh: '同时列出上游标记为停用/维护中的模型；这些模型调用可能失败。' },
        },
        {
          key: 'autoSolveCaptcha',
          label: 'Auto-solve slider captcha',
          labels: { zh: '自动过滑块验证' },
          description: 'When IMYAI requires its blockPuzzle slider (daily generation limit or check-in), solve it locally and retry automatically. Off = report HTTP 429 CAPTCHA_REQUIRED.',
          descriptions: { zh: '聊天或签到时遇到 IMYAI 滑块验证，自动识别缺口并换取验证令牌后重试。关闭则直接返回 429 CAPTCHA_REQUIRED。' },
          default: true,
          placement: 'top',
        },
      ],
      methods: [
        { type: 'api', label: 'IMYAI web JWT', placeholder: 'eyJhbGciOiJIUzI1NiIs…（localStorage SECRET_TOKEN.data）' },
      ],
      async loader(getAuth) {
        const auth = await getAuth();
        if (auth?.type !== 'api' || !auth.key) return {};
        const opts = currentOpts();
        await enrichAccountIdentity(input, auth, opts);
        const first = await startBackend(auth, opts);
        return {
          baseURL: `${first.base}/v1`,
          apiKey: first.localKey,
          headers: {},
          // Re-resolve the checked option on each request, so toggling it takes effect without login.
          async fetch(url, init) {
            const cur = await startBackend(auth, currentOpts());
            const target = String(url).startsWith(first.base) ? String(url).replace(first.base, cur.base) : String(url);
            return fetch(target, init);
          },
        };
      },
      // Show the IMYAI point balance in the account usage card.
      async usage(getAuth) {
        const auth = await getAuth();
        if (auth?.type !== 'api' || !auth.key) return { windows: [] };
        const opts = currentOpts();
        // Magpie gives a usage hook only a short deadline. Bound each upstream attempt and keep
        // one retry, so the hook always answers before the host's context deadline.
        const c = new ImyaiClient({ token: auth.key, proxyUrl: opts.socksProxyUrl, timeoutMs: 3500 });
        try {
          const b = await withRetry(() => c.getBalance(), { attempts: 2, baseMs: 250 });
          const names = b.membership.packages.map((p) => p.name).filter(Boolean);
          const buckets = [
            ['普通积分', b.sums.basic],
            ['高级积分', b.sums.advanced],
          ];
          // Magpie prepaid-wallet windows: numeric balance + unit, no invented used/limit percentage.
          const windows = buckets
            .filter(([, v]) => Number.isFinite(Number(v)))
            .map(([name, v]) => ({ name, balance: Number(v), unit: '积分' }));
          const result = {
            kind: 'balance',
            plan: names.length ? names.join(' + ') : (b.membership.is_active ? 'IMYAI member' : 'IMYAI free'),
            windows,
          };
          writeBalanceCache(opts, result);
          return result;
        } catch (e) {
          const cached = readBalanceCache(opts);
          if (cached) {
            const kept = cached.windows.filter((w) => ['普通积分', '高级积分'].includes(w.name));
            return {
              ...cached,
              plan: `${cached.plan || 'IMYAI'}（缓存于 ${cached.savedAt || '上次成功读取'}）`,
              windows: kept,
            };
          }
          const status = Number(e?.status || e?.code || 0);
          const transient = status === 429 || status >= 500 || /522|network|timed? ?out|ECONN|ETIMEDOUT/i.test(String(e?.message || ''));
          return {
            error: transient
              ? `IMYAI 上游暂时不可用（${status || 'network'}，源站响应超时）；额度请求已限时重试，请稍后刷新，成功读取后会自动缓存。`
              : `IMYAI balance: ${e.message}`,
            windows: [],
          };
        }
      },
      // Magpie's daily check-in runner calls this once per signed-in account per Beijing day.
      async checkin(getAuth) {
        const auth = await getAuth();
        if (auth?.type !== 'api' || !auth.key) return { outcome: 'inactive', message: '请先登录 IMYAI' };
        const opts = currentOpts();
        const c = new ImyaiClient({ token: auth.key, proxyUrl: opts.socksProxyUrl, timeoutMs: 7000, autoCaptcha: opts.autoCaptcha });
        try {
          // signIn solves the blockPuzzle slider itself (fresh token per attempt) before /signin/sign.
          const r = await c.signIn({ autoCaptcha: opts.autoCaptcha });
          if (r?.alreadySignedIn) return { outcome: 'done', message: r.message || '今日已签到' };
          if (r?.code === 200 || r?.success) {
            let streak;
            try { streak = Number((await c.getInfo())?.userInfo?.consecutiveDays) || undefined; } catch { /* optional */ }
            return { outcome: 'claimed', ...(streak !== undefined ? { streak } : {}), message: 'IMYAI 签到成功' };
          }
          return { outcome: 'failed', message: String(r?.message || 'IMYAI 签到未成功').slice(0, 300) };
        } catch (e) {
          const msg = String(e?.message || e);
          if (e?.status === 428 || e?.errorCode === 'CAPTCHA_REQUIRED' || /滑块|验证码|captcha/i.test(msg)) return { outcome: 'captcha', message: msg.slice(0, 300) };
          return { outcome: 'failed', message: msg.slice(0, 300) };
        }
      },
    },

    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        if (auth?.type !== 'api' || !auth.key) return provider.models;
        const opts = currentOpts();
        const build = (list) => {
          const order = new Map(PINNED_FIRST.map((id, i) => [id, i]));
          const sorted = [...list].sort((a, b) => {
            const ai = order.get(Number(a.id)), bi = order.get(Number(b.id));
            if (ai !== undefined || bi !== undefined) return (ai ?? 1e6) - (bi ?? 1e6);
            return (Number(a.order) || 1e6) - (Number(b.order) || 1e6) || Number(a.id) - Number(b.id);
          });
          const out = {};
          for (const m of sorted) {
            if (m.status !== undefined && Number(m.status) !== 1 && !opts.showDisabledModels) continue;
            if (!opts.showDisabledModels && /维护中|已下线|停用/.test(String(m.modelName || ''))) continue;
            const levels = ImyaiClient.reasoningLevelsOf(m);
            const uploads = Array.isArray(m.uploadCategories) ? m.uploadCategories : [];
            // Some models (notably DeepSeek-V4.1-Flash, id 265) always reason and stream
            // reasoning_content, yet expose no adjustable reasoningLevels in the web catalog.
            // Mark them as reasoning so Magpie/agents show the thinking capability instead of
            // treating them as plain models. Only truly configurable models get effort variants.
            const displayName = `${m.modelName || ''} ${m.model || ''}`;
            const reasonsByDefault = /deepseek|thinking|reasoner|\bqwq\b|推理/i.test(displayName);
            const reasons = levels.length > 0 || reasonsByDefault;
            const input = ['text'];
            if (uploads.includes('image')) input.push('image');
            if (uploads.includes('document') || uploads.includes('code')) input.push('file');
            const modelName = Number(m.id) === 265 ? 'DeepSeek-V4.1-Flash-1214' : (cleanName(m.modelName) || String(m.model || m.id));
            // Public Magpie model id = standard display name (spaces become hyphens), e.g.
            // "DeepSeek-V4.1-Flash-1214" -> route "imyaigc/DeepSeek-V4.1-Flash-1214".
            const baseKey = modelName.replace(/[\/\\?#%&]+/g, '-').replace(/\s+/g, '-').replace(/^-+|-+$/g, '');
            let modelKey = baseKey;
            // Future-proof: upstream may add two entries with the same display name.
            if (Object.prototype.hasOwnProperty.call(out, modelKey)) modelKey = `${baseKey}-${m.id}`;
            const model = {
              id: String(m.id),
              name: modelName,
              limit: { context: Number(m.maxTokens) || 128000, output: Number(m.maxResponseTokens) || 8192 },
              reasoning: reasons,
              tool_call: true,
              attachment: uploads.length > 0,
              capabilities: { reasoning: reasons, toolcall: true, attachment: uploads.length > 0, input: { text: true, image: uploads.includes('image'), file: uploads.includes('document') || uploads.includes('code') }, output: { text: true } },
              modalities: { input, output: ['text'] },
              tag: `IMYAI #${m.id}`,
            };
            if (levels.length) model.variants = Object.fromEntries(levels.map((l) => [String(l.id).toLowerCase(), {}]));
            // Non-integer keys preserve curated insertion order (integer-like keys sort ascending).
            out[modelKey] = model;
          }
          return out;
        };
        const markFallback = (list, why) => { list[Symbol.for('magpie.fellBack')] = true; list[Symbol.for('magpie.fellBackWhy')] = why; return list; };
        try {
          const c = new ImyaiClient({ token: auth.key, proxyUrl: opts.socksProxyUrl, timeoutMs: 6500 });
          const list = await withRetry(() => c.listModels({ refresh: true }), { attempts: 2, baseMs: 300 });
          debugLog(opts, `models fetched=${list.length} enabled=${list.filter((m) => Number(m.status) === 1).length} showDisabled=${opts.showDisabledModels}`);
          if (list.length) writeModelCache(opts, list);
          const out = build(list);
          debugLog(opts, `models built=${Object.keys(out).length} first=${Object.keys(out).slice(0, 6).join(',')}`);
          if (Object.keys(out).length) return out;
          return markFallback({ ...provider.models }, 'IMYAI returned an empty model catalog');
        } catch (e) {
          debugLog(opts, `models ERROR ${e?.stack || e}`);
          console.error('[imyaigc] model list failed after retries:', e.message);
          const why = `IMYAI /models/list unavailable after 2 time-bounded attempts: ${e.message}`;
          const cached = build(readModelCache(opts));
          if (Object.keys(cached).length) return markFallback(cached, `${why} — showing last successfully cached catalog`);
          return markFallback({ ...provider.models }, `${why} — showing built-in minimal fallback (only model 265)`);
        }
      },
    },
  };
};

export const _internal = { startBackend, stopBackends, cleanName, freePort, withRetry };
export default { id: 'imyaigc', server: ImyaiAuthPlugin };
