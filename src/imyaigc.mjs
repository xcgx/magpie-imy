// Reverse-engineered IMYAI (super.imyaigc.com) web client.
// - Authentication: long-lived HS256 JWT sent as `Authorization: Bearer <jwt>`.
// - Write requests: JSON body sealed with IMYAI's `imyai-hpke-v1` envelope.
// - Chat: POST /api/chatgpt/chat-process returns Server-Sent Events.
import crypto from 'node:crypto';
import { sealBase } from './hpke.mjs';
import { makeFetch } from './transport.mjs';
import { solveBlockPuzzle } from './captcha.mjs';

export class ImyaiError extends Error {
  constructor(message, { status = 0, code = null, errorCode = null, body = null } = {}) {
    super(message);
    this.name = 'ImyaiError';
    this.status = status;
    this.code = code;
    this.errorCode = errorCode;
    this.body = body;
  }
}

const HPKE_VERSION = 'imyai-hpke-v1';
const HPKE_INFO = Buffer.from(HPKE_VERSION, 'utf8');
const DEFAULT_BASE_URL = 'https://api.daka.today/api';
const DEFAULT_SITE_ORIGIN = 'https://super.imyaigc.com';

export class ImyaiClient {
  constructor(options = {}) {
    this.baseUrl = new URL(options.baseUrl || process.env.IMYAI_BASE_URL || DEFAULT_BASE_URL);
    // Normalise to .../api without a trailing slash.
    this.baseUrl.pathname = this.baseUrl.pathname.replace(/\/+$/, '');
    this.basePath = this.baseUrl.pathname; // usually "/api"
    this.siteOrigin = options.siteOrigin || DEFAULT_SITE_ORIGIN;
    const rawToken = options.token ?? process.env.IMYAI_TOKEN ?? '';
    this.token = String(rawToken).replace(/^Bearer\s+/i, '').trim();
    this.defaultModel = String(options.model ?? process.env.IMYAI_MODEL ?? '265');
    this.timeoutMs = Number(options.timeoutMs ?? process.env.IMYAI_TIMEOUT_MS ?? 300000);
    this.debug = options.debug ?? /^(1|true|yes)$/i.test(process.env.IMYAI_DEBUG || '');
    this.autoCaptcha = options.autoCaptcha ?? !/^(0|false|no)$/i.test(process.env.IMYAI_AUTO_CAPTCHA || '1');
    // Optional outbound proxy. In Magpie/Bun this supports authenticated SOCKS5 URLs.
    this.proxyUrl = options.proxyUrl ?? process.env.IMYAI_SOCKS_PROXY ?? '';
    if (options.fetch) this.fetchImpl = options.fetch;
    else if (this.proxyUrl) this.fetchImpl = makeFetch({ proxyUrl: this.proxyUrl });
    else this.fetchImpl = (...args) => fetch(...args);
    this.clockOffsetMs = 0;
    this._keyPromise = null;
    this._models = null;
  }

  _log(...args) {
    if (this.debug) console.error('[imyaigc]', ...args);
  }

  _apiPath(path) {
    return `${this.basePath}${path.startsWith('/') ? path : `/${path}`}`;
  }

  _url(path) {
    return `${this.baseUrl.origin}${this._apiPath(path)}`;
  }

  _authHeaders(extra = {}) {
    if (!this.token) {
      throw new ImyaiError('IMYAI_TOKEN is not configured. Copy the JWT from the logged-in web session (localStorage SECRET_TOKEN.data).', { code: 'NO_TOKEN' });
    }
    return {
      Accept: 'application/json, text/event-stream, */*',
      Referer: `${this.siteOrigin}/`,
      Origin: this.siteOrigin,
      'User-Agent': 'imyaigc-openai-proxy/0.1',
      ...extra,
      Authorization: `Bearer ${this.token}`,
    };
  }

  async _fetch(path, init = {}, timeoutMs = this.timeoutMs) {
    const url = path.startsWith('http') ? path : this._url(path);
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    try {
      return await this.fetchImpl(url, { ...init, signal });
    } catch (err) {
      if (init.signal?.aborted) throw new ImyaiError('request aborted by caller', { code: 'ABORTED' });
      const msg = err?.cause?.code || err?.name || err?.message || String(err);
      throw new ImyaiError(`network error calling IMYAI: ${msg}`, { code: 'NETWORK' });
    }
  }

  static _parseJson(text) {
    if (!text) return null;
    try { return JSON.parse(text); } catch { return null; }
  }

  static _errorFrom(status, json, text) {
    const code = json?.code ?? status;
    const errorCode = json?.errorCode ?? null;
    const serverMsg = json?.message || json?.msg || (text ? text.slice(0, 300) : '') || `HTTP ${status}`;
    if (status === 401 || code === 401) return new ImyaiError(`IMYAI authentication failed (${serverMsg}). The JWT may have expired or been revoked; log in again and update IMYAI_TOKEN.`, { status, code, errorCode, body: json });
    if (status === 429 || code === 429) return new ImyaiError(`IMYAI rate/points limit: ${serverMsg}`, { status, code, errorCode, body: json });
    return new ImyaiError(`IMYAI error (HTTP ${status}, code ${code}${errorCode ? `, ${errorCode}` : ''}): ${serverMsg}`, { status, code, errorCode, body: json });
  }

  async _json(path, init = {}) {
    const res = await this._fetch(path, init);
    const text = await res.text();
    const json = ImyaiClient._parseJson(text);
    if (!res.ok) throw ImyaiClient._errorFrom(res.status, json, text);
    if (json && json.success === false) throw ImyaiClient._errorFrom(res.status, json, text);
    if (json && typeof json.code === 'number' && json.code !== 200 && json.code !== 0 && json.success !== true) {
      throw ImyaiClient._errorFrom(res.status, json, text);
    }
    return json;
  }

  // ---------------------------------------------------------------- auth / info

  async getInfo() {
    const json = await this._json('/auth/get-info', { headers: this._authHeaders() });
    return json.data;
  }

  async listModels({ refresh = false } = {}) {
    if (this._models && !refresh) return this._models;
    const json = await this._json('/models/list', { headers: this._authHeaders() });
    this._models = Array.isArray(json.data) ? json.data : [];
    return this._models;
  }

  async resolveModel(model) {
    const wanted = String(model ?? this.defaultModel ?? '').trim();
    // Accept raw numeric ids ("265"), Magpie's order-preserving key ("m265"), or upstream slug/display name.
    if (/^\d+$/.test(wanted)) return Number(wanted);
    if (/^m\d+$/.test(wanted)) return Number(wanted.slice(1));
    const displayKey = (s) => String(s || '').normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/[⭐🧠🔥✨📁▶️😎😊🔮🔬]/gu, '').replace(/\s+/g, ' ').trim()
      .replace(/[\/\\?#%&]+/g, '-').replace(/\s+/g, '-').toLowerCase();
    const find = (models) => {
      const byDisplay = models.find((m) => displayKey(m.modelName) === displayKey(wanted))
        || models.find((m) => `${displayKey(m.modelName)}-${m.id}` === displayKey(wanted));
      if (byDisplay) return byDisplay;
      const lowered = wanted.toLowerCase().replace(/[⭐🧠🔥✨📁]+/gu, '').trim();
      return models.find((m) => m.model === wanted || m.modelName === wanted)
        || models.find((m) => m.model === lowered || String(m.modelName || '').replace(/[^a-zA-Z0-9.-]+/g, '').toLowerCase() === lowered.replace(/[^a-z0-9.-]+/g, '').toLowerCase())
        || models.find((m) => String(m.id) === wanted);
    };
    let models;
    try { models = await this.listModels(); } catch { models = []; }
    let hit = find(models);
    if (!hit) {
      // Long-running embedded adapter: catalog may have gained/renamed a model since last fetch.
      try { models = await this.listModels({ refresh: true }); hit = find(models); } catch { /* keep miss */ }
    }
    if (hit) return Number(hit.id);
    throw new ImyaiError(`unknown IMYAI model "${wanted}". Refresh the provider model list in Magpie, or use a numeric model id from GET /v1/models.`, { code: 'UNKNOWN_MODEL' });
  }

  async getModelDetail(modelId) {
    const models = await this.listModels();
    return models.find((m) => Number(m.id) === Number(modelId)) || null;
  }

  static reasoningLevelsOf(modelDetail) {
    let raw = modelDetail?.reasoningLevels;
    if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { raw = []; } }
    return Array.isArray(raw) ? raw.filter((x) => x && x.id) : [];
  }

  /**
   * Native multipart upload (NOT HPKE-encrypted). Captured from the web client:
   *   POST /api/upload/file  multipart fields: file=<binary>, modelTypeId=<id>
   * Response data: {url, filename, hash:"sha256:...", mimeType, documentParseEstimate?}
   * Images and documents share this endpoint; COS paths differ (images/ vs document/).
   */
  async uploadFile(bytes, filename, mimeType, { modelTypeId = this.defaultModel, signal } = {}) {
    if (!this.token) throw new ImyaiError('IMYAI_TOKEN is not configured', { code: 'NO_TOKEN' });
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: mimeType || 'application/octet-stream' }), filename);
    form.append('modelTypeId', String(modelTypeId));
    const res = await this._fetch('/upload/file', {
      method: 'POST',
      headers: {
        Accept: 'application/json, text/plain, */*',
        Referer: `${this.siteOrigin}/`,
        Origin: this.siteOrigin,
        'User-Agent': 'imyaigc-openai-proxy/0.1',
        Authorization: `Bearer ${this.token}`,
      },
      body: form,
      signal,
    }, 180000);
    const text = await res.text();
    const json = ImyaiClient._parseJson(text);
    if (!res.ok || !json || json.success === false) throw ImyaiClient._errorFrom(res.status, json, text);
    const data = json.data || {};
    if (!data.url || !data.hash) throw new ImyaiError('unexpected upload response from IMYAI', { code: 'BAD_UPLOAD_RESPONSE', body: json });
    return data;
  }

  async getBalance() {
    const info = await this.getInfo();
    const b = info?.userBalance || {};
    const ui = info?.userInfo || {};
    const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => k in obj).map((k) => [k, obj[k]]));
    const kinds = ['BasicPoints', 'AdvancedPoints', 'DrawingPoints', 'AgentPoints', 'SuperPoints', 'ExtensionPackagePoints'];
    const lower = (k) => k[0].toLowerCase() + k.slice(1);
    const group = (prefix) => Object.fromEntries(kinds.map((k) => {
      const name = lower(k).replace(/Points$/, '').replace('extensionPackage', 'extension_package');
      const rawKey = prefix ? `${prefix}${k}` : lower(k); // basicPoints / memberBasicPoints / useBasicPoints / sumBasicPoints
      return [name, b[rawKey] ?? null];
    }));
    return {
      object: 'balance',
      currency: 'IMYAI points',
      membership: {
        is_active: !!ui.isActiveMember,
        is_agent_super: !!ui.isAgentSuperMember,
        packages: Array.isArray(ui.memberPackages) ? ui.memberPackages.map((p) => ({ package_id: p.packageId, name: p.packageName, expires_at: p.expirationTime || null })) : [],
      },
      // wallet buckets as shown in the site's point breakdown
      available: group(''),
      member_quota_remaining: group('member'),
      used_this_period: group('use'),
      sums: group('sum'),
      frozen: pick(b, ['frozenDrawingPoints', 'frozenAdvancedPoints', 'frozenAgentPoints', 'frozenSuperPoints', 'frozenExtensionPackagePoints']),
      daily_used: pick(b, ['dailyBasicUsed', 'dailyAdvancedUsed', 'dailyDrawingUsed', 'dailyAgentUsed', 'dailySuperUsed', 'dailyExtensionUsed']),
      upstream_raw: b,
    };
  }

  // ---------------------------------------------------------------- HPKE envelope

  async getEncryptionKey({ force = false } = {}) {
    if (force) this._keyPromise = null;
    if (!this._keyPromise) {
      this._keyPromise = (async () => {
        // Captured frontend: fetch(`${bi}/security/encryption-key`, {cache:"no-store"}) — no auth header.
        const json = await this._json('/security/encryption-key', {
          headers: { Accept: 'application/json', Referer: `${this.siteOrigin}/`, 'X-Website-Domain': this.baseUrl.hostname === 'api.daka.today' ? 'super.imyaigc.com' : this.baseUrl.hostname },
          cache: 'no-store',
        });
        const key = json?.data || json;
        if (!key || key.version !== HPKE_VERSION || !key.keyId || !key.publicKey) {
          throw new ImyaiError('unexpected encryption-key payload from IMYAI', { code: 'BAD_KEY_PAYLOAD', body: json });
        }
        if (Number.isFinite(Number(key.serverTime))) this.clockOffsetMs = Number(key.serverTime) - Date.now();
        this._log('encryption key loaded', { keyId: key.keyId, clockOffsetMs: this.clockOffsetMs });
        return key;
      })().catch((err) => { this._keyPromise = null; throw err; });
    }
    return this._keyPromise;
  }

  /**
   * Build the exact envelope produced by the site's ip(e,{method,path}).
   * AAD is bound to version, uppercase method, full /api/... path, timestamp and nonce.
   */
  async encryptEnvelope(payload, { method, path, key }) {
    const k = key || await this.getEncryptionKey();
    const apiPath = this._apiPath(path);
    const timestamp = Date.now() + this.clockOffsetMs;
    const nonce = crypto.randomUUID();
    const aad = Buffer.from(`${HPKE_VERSION}\n${method.toUpperCase()}\n${apiPath}\n${timestamp}\n${nonce}`, 'utf8');
    const plaintext = Buffer.from(JSON.stringify(payload ?? {}), 'utf8');
    const recipientPublicKey = Buffer.from(k.publicKey, 'base64');
    const { enc, ciphertext } = sealBase(recipientPublicKey, plaintext, aad, HPKE_INFO);
    return {
      version: HPKE_VERSION,
      keyId: k.keyId,
      enc: enc.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      timestamp,
      nonce,
    };
  }

  /** Encrypted POST. Returns the raw fetch Response (JSON or SSE). */
  async postEncrypted(path, payload, { signal } = {}) {
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      const key = await this.getEncryptionKey({ force: attempt > 0 });
      const envelope = await this.encryptEnvelope(payload, { method: 'POST', path, key });
      let res;
      try {
        res = await this._fetch(path, {
          method: 'POST',
          headers: this._authHeaders({ 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream, */*' }),
          body: JSON.stringify(envelope),
          signal,
        });
      } catch (err) {
        // Transient DNS/TLS/socket failures: fresh ephemeral HPKE envelope + bounded backoff.
        if (err?.code === 'NETWORK' && attempt < 2) {
          lastErr = err;
          this._log(`network retry ${attempt + 1}/2:`, err.message);
          await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
          continue;
        }
        throw err;
      }
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && (contentType.includes('event-stream') || contentType.includes('json'))) return res;
      const text = await res.text();
      const json = ImyaiClient._parseJson(text);
      const err = ImyaiClient._errorFrom(res.status, json, text);
      const errorCode = String(err.errorCode || json?.errorCode || '');
      // Server-clock drift and server key rotation are recoverable: refetch the key
      // (which also resyncs serverTime) and retry with a fresh ephemeral key + nonce.
      const recoverable = res.status === 428
        ? false
        : [500, 502, 503, 504, 520, 521, 522, 523, 524].includes(res.status)
          || /REQUEST_EXPIRED|ENCRYPT|DECRYPT|HPKE|NONCE|REPLAY|KEY/i.test(errorCode)
          || /REQUEST_EXPIRED/i.test(text.slice(0, 400));
      if (recoverable && attempt < 2) {
        lastErr = err;
        this._log('retrying encrypted POST after', errorCode || res.status);
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
        continue;
      }
      // Some error bodies are JSON with errorCode inside data or plain message. Keep raw for callers.
      throw err;
    }
    throw lastErr || new ImyaiError('encrypted POST failed');
  }

  // ---------------------------------------------------------------- chat

  /**
   * Low-level: POST /chatgpt/chat-process. `payload` is the plaintext the browser sends:
   * {prompt, appId:0, options:{groupId, modelTypeId, parentMessageId?}, ...flags}
   */
  async chatProcessRaw(payload, { signal } = {}) {
    let body = payload;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.postEncrypted('/chatgpt/chat-process', body, { signal });
      } catch (err) {
        const captchaRequired = err?.status === 428 || err?.errorCode === 'CAPTCHA_REQUIRED' || err?.code === 428;
        if (!captchaRequired || !this.autoCaptcha || attempt >= 1) throw err;
        console.error('[captcha] CAPTCHA_REQUIRED from chat-process — solving blockPuzzle automatically…');
        const solved = await this.solveCaptcha();
        body = { ...payload, captchaVerification: solved.verificationToken };
      }
    }
  }

  /** Solve an IMYAI blockPuzzle slider and return {verificationToken,x,token}. */
  async solveCaptcha({ attempts = 4 } = {}) {
    return solveBlockPuzzle(this, { attempts, log: (m) => console.error(`[captcha] ${m}`) });
  }

  /**
   * Daily check-in. The web dialog solves the same blockPuzzle slider before POST /signin/sign,
   * which carries {verificationToken}. Auto-solves (and re-solves once if the token is rejected).
   */
  async signIn({ verificationToken, autoCaptcha = this.autoCaptcha } = {}) {
    let vt = verificationToken || '';
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (!vt) {
          if (!autoCaptcha) throw new ImyaiError('sign-in requires captchaVerification (autoCaptcha disabled)', { code: 'CAPTCHA_REQUIRED' });
          const solved = await this.solveCaptcha();
          vt = solved.verificationToken;
        }
        return await this._jsonEncrypted('/signin/sign', vt ? { verificationToken: vt } : {});
      } catch (err) {
        lastErr = err;
        if (/已签到|已经签到|明日再来|改天再来/.test(String(err?.message || ''))) {
          return { code: err.status || 400, success: false, alreadySignedIn: true, message: err.message };
        }
        const captchaIssue = err?.status === 428 || err?.errorCode === 'CAPTCHA_REQUIRED' || err?.code === 428 || err?.status === 400 || /验证|captcha|过期|失效/i.test(String(err?.message || ''));
        vt = '';
        if (!autoCaptcha || !captchaIssue || attempt >= 2) throw err;
        console.error(`[captcha] sign-in token rejected (${err.message}); retrying with a fresh slider…`);
      }
    }
    throw lastErr;
  }

  async signInLog() {
    return this._json('/signin/signin-log', { headers: this._authHeaders() });
  }

  async createGroup({ appId = 0, isTemp } = {}) {
    // The site calls this with {appId:0} for a normal conversation or {isTemp:1} for a temporary one.
    const payload = isTemp !== undefined ? { isTemp } : { appId };
    const json = await this._jsonEncrypted('/group/create', payload);
    return json.data;
  }

  async deleteGroup(groupId) {
    return this._jsonEncrypted('/group/delete', { groupId });
  }

  async _jsonEncrypted(path, payload) {
    const res = await this.postEncrypted(path, payload);
    const text = await res.text();
    const json = ImyaiClient._parseJson(text);
    if (!json) throw new ImyaiError('expected JSON response from IMYAI', { status: res.status, code: 'BAD_RESPONSE' });
    if (json.success === false) throw ImyaiClient._errorFrom(res.status, json, text);
    return json;
  }

  async getGroupDetail(groupId) {
    const json = await this._json(`/group/detail?groupId=${encodeURIComponent(groupId)}`, { headers: this._authHeaders() });
    return json.data;
  }
}

/** Incremental parser for the `event:`/`id:`/`data:` SSE stream used by chat-process. */
export async function* parseSse(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const flush = function* (block) {
    if (!block.trim()) return;
    let event = 'message';
    let id = null;
    const data = [];
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      const idx = line.indexOf(':');
      const field = idx === -1 ? line : line.slice(0, idx);
      let value = idx === -1 ? '' : line.slice(idx + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
      else if (field === 'id') id = value;
    }
    if (!data.length) return;
    const raw = data.join('\n');
    let json = null;
    try { json = JSON.parse(raw); } catch { /* keep raw */ }
    yield { event, id, raw, json };
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf = (buf + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
      let idx;
      while ((idx = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        yield* flush(block);
      }
    }
    buf += decoder.decode();
    if (buf.trim()) yield* flush(buf.replace(/\r\n/g, '\n'));
  } finally {
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}

/**
 * High-level helper for CLI/tests: seals and sends one prompt, invokes onEvent for each SSE event.
 * Returns {text, reasoning, usage, finishReason, upstreamModel, chatId, parentMessageId, groupId}.
 */
export async function sendChat(client, prompt, { model, groupId, parentMessageId, onEvent, signal, extra = {} } = {}) {
  const modelTypeId = await client.resolveModel(model);
  const options = { groupId, modelTypeId };
  if (parentMessageId) options.parentMessageId = parentMessageId;
  const payload = { prompt, appId: 0, options, ...extra };
  const res = await client.chatProcessRaw(payload, { signal });
  let text = '';
  let reasoning = '';
  let completed = null;
  for await (const ev of parseSse(res)) {
    const d = ev.json ?? {};
    if (onEvent) onEvent({ event: ev.event, data: d });
    if (ev.event === 'delta' || d.type === 'delta') {
      if (d.deltaText) text += d.deltaText;
      if (d.deltaReasoning) reasoning += d.deltaReasoning;
    } else if (ev.event === 'completed' || d.type === 'completed') {
      completed = d;
      if (d.text) text = d.text;
      if (d.reasoningContent) reasoning = d.reasoningContent;
    } else if (ev.event === 'error' || d.type === 'error') {
      throw new ImyaiError(`IMYAI stream error: ${d.message || d.error || ev.raw}`, { code: d.code || d.errorCode || 'STREAM_ERROR', body: d });
    }
  }
  return {
    text: completed?.text ?? text,
    reasoning: completed?.reasoningContent ?? reasoning,
    usage: completed?.usage || completed?.detail?.usage || null,
    finishReason: completed?.finishReason || completed?.detail?.choices?.[0]?.finish_reason || 'stop',
    upstreamModel: completed?.detail?.model || null,
    messageId: completed?.id || completed?.detail?.id || null,
    chatId: completed?.chatId ?? null,
    parentMessageId: completed?.id || null,
    groupId,
    deductPoints: completed?.deductPoints ?? null,
    rawCompleted: completed,
  };
}
