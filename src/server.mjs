#!/usr/bin/env node
// OpenAI-compatible facade over IMYAI (super.imyaigc.com) chat-process SSE.
// Zero runtime dependencies: node:http + global fetch (Node >= 20.12; developed on Node 24).
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ImyaiClient, ImyaiError, parseSse, sendChat } from './imyaigc.mjs';
import { UsageLedger } from './usage.mjs';
import { ConversationStore, fingerprintMessage, fingerprintAssistant } from './conversations.mjs';
import { normalizeToolRequest, hasToolHistory, buildToolPrompt, parseToolOutput } from './tools.mjs';
import { makeFetch, describeProxy } from './transport.mjs';
import { responsesToChat, chatToResponse, streamChatAsResponses } from './responses.mjs';

try { process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url))); } catch (e) { if (e?.code !== 'ENOENT') console.warn('[env]', e.message); }

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const API_KEY = process.env.IMYAI_API_KEY || '';
const DEFAULT_MODEL = process.env.IMYAI_MODEL || '265';
const INCLUDE_REASONING = !/^(0|false|no)$/i.test(process.env.IMYAI_INCLUDE_REASONING || '1');
const USE_TEMP_GROUP = !/^(0|false|no)$/i.test(process.env.IMYAI_USE_TEMP_GROUP || '1');
// native: reuse one temp group + parentMessageId per OpenAI message history (真·上游上下文).
// stateless: fresh temp group for every request, deleted immediately (全量历史拍平成一条 prompt).
const CONTEXT_NATIVE = !/^(0|off|false|stateless)$/i.test(process.env.IMYAI_CONTEXT_MODE || 'native');
const DOC_ENGINE = process.env.IMYAI_DOCUMENT_PARSE_ENGINE || 'lite';
const MAX_UPLOAD_BYTES = Number(process.env.IMYAI_MAX_UPLOAD_MB || 30) * 1024 * 1024;
const MAX_BODY = 8 * 1024 * 1024;
// Auto compaction (proxy-side rolling summary). 0 disables it.
const AUTO_COMPACT_TOKENS = Number(process.env.IMYAI_AUTO_COMPACT_TOKENS ?? 64000);
const COMPACT_KEEP_MESSAGES = Math.max(1, Number(process.env.IMYAI_COMPACT_KEEP_MESSAGES || 4));
const SUMMARY_MODEL = process.env.IMYAI_SUMMARY_MODEL || ''; // defaults to the model serving the request
const SUMMARY_MAX_CHARS = Math.max(120, Number(process.env.IMYAI_SUMMARY_MAX_CHARS || 600));

const PROXY_URL = process.env.IMYAI_SOCKS_PROXY || '';
const outboundFetch = makeFetch({ proxyUrl: PROXY_URL });
const client = new ImyaiClient({ token: process.env.IMYAI_TOKEN || '', model: DEFAULT_MODEL, proxyUrl: PROXY_URL });
const ledger = new UsageLedger();
const convos = new ConversationStore();

// ------------------------------------------------------------------ HTTP helpers

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Conversation-Id');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
}
function sendJson(res, status, obj, extraHeaders = {}) {
  if (res.headersSent) { try { res.end(); } catch { /* ignore */ } return; }
  const body = JSON.stringify(obj);
  cors(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', ...extraHeaders });
  res.end(body);
}
function oaiError(res, status, message, type = 'invalid_request_error', code = null) {
  sendJson(res, status, { error: { message, type, param: null, code } });
}
function checkLocalAuth(req) {
  if (!API_KEY) return true;
  const got = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const a = crypto.createHash('sha256').update(got).digest();
  const b = crypto.createHash('sha256').update(API_KEY).digest();
  return crypto.timingSafeEqual(a, b);
}
async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new ImyaiError('request body too large', { status: 413, code: 'BODY_TOO_LARGE' });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  try { return JSON.parse(text); } catch { throw new ImyaiError('request body is not valid JSON', { status: 400, code: 'INVALID_JSON' }); }
}
function errorInfo(err) {
  if (err instanceof ImyaiError) {
    const status = ['UNKNOWN_MODEL', 'INVALID_JSON', 'BAD_REQUEST'].includes(err.code) ? 400
      : err.code === 'BODY_TOO_LARGE' ? 413
      : err.status === 429 || err.status === 428 || err.errorCode === 'CAPTCHA_REQUIRED' ? 429
      : err.status === 401 ? 502 // bad upstream credential is an upstream failure for this proxy's clients
      : err.status === 400 ? 400
      : 502;
    return { status, type: status === 400 ? 'invalid_request_error' : status === 429 ? 'rate_limit_error' : 'upstream_error', code: err.errorCode || err.code || String(err.status || 'upstream_error'), message: err.message };
  }
  return { status: 500, type: 'server_error', code: 'INTERNAL', message: err?.message || String(err) };
}

// ------------------------------------------------------------------ message / attachment conversion

function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && (part.type === 'text' || part.type === 'input_text')) return part.text || '';
      return '';
    }).filter(Boolean).join('\n');
  }
  if (content == null) return '';
  return typeof content === 'object' ? JSON.stringify(content) : String(content);
}

function extractAttachments(content) {
  const out = [];
  if (!Array.isArray(content)) return out;
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'image_url' || part.type === 'input_image') {
      const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url || part.url || '';
      if (url) out.push({ kind: 'image', url, filename: part.filename || '' });
    } else if (part.type === 'file' || part.type === 'input_file') {
      const f = part.file && typeof part.file === 'object' ? part.file : part;
      out.push({ kind: 'file', filename: f.filename || part.filename || '', data: f.file_data || f.data || part.file_data || part.data || '', mime: f.mime_type || part.mime_type || '' });
    }
  }
  return out;
}
function hasNonTextParts(content) {
  return Array.isArray(content) && content.some((p) => p && typeof p === 'object' && p.type !== 'text' && p.type !== 'input_text');
}
function promptTextOf(content) {
  const t = contentText(content);
  if (t.trim()) return t;
  const att = extractAttachments(content);
  if (att.some((a) => a.kind === 'image')) return '请描述并分析这张图片。';
  if (att.length) return '请阅读并分析所附文件。';
  return '';
}

const ROLE_LABEL = { system: '系统指令', developer: '系统指令', user: '用户', assistant: '助手', tool: '工具' };
function buildPrompt(messages) {
  const norm = messages.map((m) => ({ role: String(m?.role || 'user'), content: m?.content }))
    .filter((m) => contentText(m.content).trim() !== '' || hasNonTextParts(m.content));
  if (!norm.length) throw new ImyaiError('messages contain no text or supported attachment content', { status: 400, code: 'BAD_REQUEST' });
  if (norm.length === 1 && norm[0].role === 'user') return promptTextOf(norm[0].content);
  return norm.map((m) => `[${ROLE_LABEL[m.role] || m.role}]\n${promptTextOf(m.content)}`).join('\n\n');
}

const MIME_BY_EXT = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', heic: 'image/heic', heif: 'image/heif',
  txt: 'text/plain', text: 'text/plain', md: 'text/markdown', markdown: 'text/markdown', csv: 'text/csv', json: 'application/json', xml: 'application/xml', yaml: 'application/yaml', yml: 'application/yaml', log: 'text/plain',
  pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', zip: 'application/zip',
  js: 'text/javascript', mjs: 'text/javascript', ts: 'text/plain', py: 'text/x-python', html: 'text/html', css: 'text/css', java: 'text/plain', go: 'text/plain', rs: 'text/plain', c: 'text/plain', cpp: 'text/plain', sh: 'text/x-shellscript', sql: 'text/plain',
};
const extOf = (name) => { const m = /\.([a-zA-Z0-9]{1,8})$/.exec(String(name || '')); return m ? m[1].toLowerCase() : ''; };
const mimeFromName = (name) => MIME_BY_EXT[extOf(name)] || 'application/octet-stream';
const extFromMime = (mime) => { const hit = Object.entries(MIME_BY_EXT).find(([, v]) => v === mime); return hit ? hit[0] : 'bin'; };

function decodeDataUrl(value) {
  const m = /^data:([^;,]*)(;base64)?,([\s\S]*)$/i.exec(value);
  if (!m) return null;
  const mime = m[1] || 'application/octet-stream';
  try {
    const bytes = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8');
    return { mime, bytes };
  } catch { throw new ImyaiError('invalid data URL attachment', { status: 400, code: 'BAD_ATTACHMENT' }); }
}

async function downloadUrl(url) {
  if (!/^https?:\/\//i.test(url)) throw new ImyaiError('only http(s), data: and base64 attachments are supported', { status: 400, code: 'BAD_ATTACHMENT' });
  let res;
  try { res = await outboundFetch(url, { redirect: 'follow', signal: AbortSignal.timeout(45000), headers: { 'User-Agent': 'imyaigc-openai-proxy/0.1' } }); }
  catch (e) { throw new ImyaiError(`failed to download attachment: ${e?.message || e}`, { status: 400, code: 'BAD_ATTACHMENT' }); }
  if (!res.ok) throw new ImyaiError(`failed to download attachment: HTTP ${res.status}`, { status: 400, code: 'BAD_ATTACHMENT' });
  if (Number(res.headers.get('content-length') || 0) > MAX_UPLOAD_BYTES) throw new ImyaiError('attachment exceeds IMYAI_MAX_UPLOAD_MB', { status: 413, code: 'ATTACHMENT_TOO_LARGE' });
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > MAX_UPLOAD_BYTES) throw new ImyaiError('attachment exceeds IMYAI_MAX_UPLOAD_MB', { status: 413, code: 'ATTACHMENT_TOO_LARGE' });
  if (!bytes.length) throw new ImyaiError('attachment is empty', { status: 400, code: 'BAD_ATTACHMENT' });
  const mime = String(res.headers.get('content-type') || '').split(';')[0].trim() || 'application/octet-stream';
  let base = 'download';
  try { base = path.basename(new URL(res.url || url).pathname) || 'download'; } catch { /* ignore */ }
  if (!extOf(base)) base = `${base}.${extFromMime(mime)}`;
  return { bytes, mime, filename: base };
}

async function loadAttachment(att, index) {
  if (att.kind === 'image') {
    const u = String(att.url || '');
    const data = decodeDataUrl(u);
    if (data) {
      if (!data.bytes.length) throw new ImyaiError('empty image attachment', { status: 400, code: 'BAD_ATTACHMENT' });
      let mime = data.mime === 'application/octet-stream' ? 'image/png' : data.mime;
      return { bytes: data.bytes, mime, filename: att.filename || `image-${index}.${extFromMime(mime)}` };
    }
    const got = await downloadUrl(u);
    let mime = got.mime.startsWith('image/') ? got.mime : mimeFromName(got.filename);
    return { bytes: got.bytes, mime, filename: att.filename || got.filename };
  }
  // Generic file part: data URL, URL, or raw base64 in file_data / data.
  const raw = String(att.data || '');
  if (!raw) throw new ImyaiError('file part is missing file_data (file_id inputs are not supported by the web API)', { status: 400, code: 'BAD_ATTACHMENT' });
  let got;
  const data = decodeDataUrl(raw);
  if (data) got = data;
  else if (/^https?:\/\//i.test(raw)) got = await downloadUrl(raw);
  else {
    const bytes = Buffer.from(raw.replace(/\s+/g, ''), 'base64');
    if (!bytes.length) throw new ImyaiError('invalid base64 file_data', { status: 400, code: 'BAD_ATTACHMENT' });
    got = { bytes, mime: att.mime || '' };
  }
  const filename = path.basename(att.filename || got.filename || `file-${index}.${extFromMime(got.mime)}`);
  const mime = att.mime || (got.mime && got.mime !== 'application/octet-stream' ? got.mime : mimeFromName(filename));
  if (got.bytes.length > MAX_UPLOAD_BYTES) throw new ImyaiError('attachment exceeds IMYAI_MAX_UPLOAD_MB', { status: 413, code: 'ATTACHMENT_TOO_LARGE' });
  return { bytes: got.bytes, mime, filename };
}

async function uploadAttachments(attachments, modelTypeId, signal) {
  const files = [];
  let hasDocument = false;
  let index = 0;
  for (const att of attachments) {
    index += 1;
    const loaded = await loadAttachment(att, index);
    const up = await client.uploadFile(loaded.bytes, loaded.filename, loaded.mime, { modelTypeId, signal });
    files.push({ url: up.url, filename: loaded.filename, hash: up.hash });
    if (!String(loaded.mime || '').toLowerCase().startsWith('image/')) hasDocument = true;
    console.error(`[upload] #${index} ${loaded.filename} ${loaded.bytes.length}B -> ${hasDocument ? 'document' : 'image'} ok`);
  }
  return { files, hasDocument };
}

// ------------------------------------------------------------------ reasoning / usage

function pickReasoningLevel(body, modelDetail, modelTypeId) {
  const raw = body.reasoning_effort ?? body.reasoning?.effort ?? body.imyaigc?.reasoning_level ?? body.imyaigc?.reasoning_effort ?? body.reasoning_level;
  if (raw === undefined || raw === null) return null;
  const wanted = String(raw).trim();
  if (!wanted || /^(none|off|disabled|default|auto)$/i.test(wanted)) return null;
  const levels = ImyaiClient.reasoningLevelsOf(modelDetail);
  if (!levels.length) return null; // the model has no configurable grades; ignore like the web UI does
  let hit = levels.find((l) => String(l.id).toLowerCase() === wanted.toLowerCase());
  if (!hit && /^(minimal|lowest)$/i.test(wanted)) hit = levels[0];
  if (!hit) throw new ImyaiError(`reasoning_effort "${wanted}" is not supported by IMYAI model ${modelTypeId}; valid values: ${levels.map((l) => l.id).join(', ')}`, { status: 400, code: 'BAD_REQUEST' });
  return hit.id;
}

function normalizeUsage(u, detailUsage) {
  const raw = { ...(detailUsage || {}), ...(u || {}) };
  const prompt = Number(raw.prompt_tokens ?? raw.promptTokens ?? 0) || 0;
  const completion = Number(raw.completion_tokens ?? raw.completionTokens ?? 0) || 0;
  const total = Number(raw.total_tokens ?? raw.totalTokens ?? (prompt + completion)) || 0;
  const usage = { prompt_tokens: prompt, completion_tokens: completion, total_tokens: total };
  const cached = raw.prompt_tokens_details?.cached_tokens ?? raw.promptTokensDetails?.cachedTokens;
  const reasoning = raw.completion_tokens_details?.reasoning_tokens ?? raw.completionTokensDetails?.reasoningTokens;
  if (cached !== undefined || reasoning !== undefined) {
    usage.prompt_tokens_details = { cached_tokens: Number(cached || 0) };
    usage.completion_tokens_details = { reasoning_tokens: Number(reasoning || 0) };
  }
  return usage;
}
function mapFinish(reason) {
  return ['stop', 'length', 'tool_calls', 'content_filter', 'function_call'].includes(reason) ? reason : 'stop';
}
function cleanDisplayName(name) {
  return String(name || '').replace(/[⭐🧠🔥✨📁▶️😎😊🔮🔬]/gu, '').replace(/\s+/g, ' ').trim();
}
function recordUsage({ cmplId, requestedModel, completed, usage, stream, started, finishReason, compacted = false, toolCallCount = 0 }) {
  const d = completed?.detail || {};
  ledger.record({
    kind: 'chat',
    request_id: cmplId, model: String(requestedModel), upstream_model: d.model || null,
    prompt_tokens: usage.prompt_tokens, completion_tokens: usage.completion_tokens, total_tokens: usage.total_tokens,
    cached_tokens: usage.prompt_tokens_details?.cached_tokens || 0, reasoning_tokens: usage.completion_tokens_details?.reasoning_tokens || 0,
    deduct_points: Number(completed?.deductPoints || 0), deduct_key: completed?.deductKey || null,
    upstream_request_id: completed?.requestId || null, finish_reason: finishReason || mapFinish(completed?.finishReason || d.choices?.[0]?.finish_reason),
    upstream_chat_id: completed?.chatId ?? null, stream: !!stream, duration_ms: Date.now() - started, temp_group: USE_TEMP_GROUP,
    compacted: !!compacted, tool_call_count: toolCallCount || 0,
  });
}

// ------------------------------------------------------------------ auto compaction helpers

function estimatePromptTokens(messages) {
  let cjk = 0, other = 0;
  for (const m of messages) {
    const parts = [String(m?.role || ''), contentText(m?.content)];
    if (Array.isArray(m?.tool_calls)) parts.push(JSON.stringify(m.tool_calls));
    for (const ch of parts.join('\n')) {
      const code = ch.codePointAt(0);
      if (code >= 0x2e80) cjk += 1; else other += 1;
    }
  }
  return Math.ceil(cjk + other / 3.5 + messages.length * 4);
}

function compactRenderMessage(m) {
  const role = String(m?.role || 'user');
  const text = contentText(m?.content);
  if (role === 'assistant') {
    if (Array.isArray(m.tool_calls) && m.tool_calls.length) return `助手(调用工具): ${JSON.stringify(m.tool_calls)}`;
    return `助手: ${text}`;
  }
  if (role === 'tool' || role === 'function') return `工具结果: ${text}`;
  return `${ROLE_LABEL[role] || role}: ${text}`;
}

function buildCompactedPrompt(summary, recent, originalMessages) {
  const systemTexts = originalMessages.filter((m) => ['system', 'developer'].includes(String(m?.role || ''))).map((m) => contentText(m.content)).filter((s) => s.trim());
  const parts = [];
  if (systemTexts.length) parts.push(`[原始系统指令]\n${systemTexts.join('\n\n')}`);
  parts.push(`[系统指令：上下文压缩摘要]\n以下摘要由本次对话更早的原始消息压缩而来，请把它当作已经发生的事实继续对话；若摘要与最近原文冲突，以最近原文为准。\n<摘要>\n${summary}\n</摘要>`);
  parts.push(buildPrompt(recent));
  return parts.join('\n\n');
}

/**
 * Generate a rolling summary of older turns with one extra upstream completion in an isolated
 * temp group (deleted immediately). Its token/point cost is recorded in the usage ledger.
 */
async function summarizeConversation(olderMessages, modelTypeId, signal) {
  const summaryModelId = SUMMARY_MODEL ? await client.resolveModel(SUMMARY_MODEL) : modelTypeId;
  const transcript = olderMessages.map(compactRenderMessage).filter((s) => s.trim()).join('\n\n');
  const prompt = [
    '你是一名对话压缩器。请把下面这段较早的对话压缩成一份可供后续对话继续使用的摘要。',
    '要求：用中文客观陈述；保留所有关键事实、数字、名称、代号、暗号、日期、结论、用户偏好、已做决定、未完成事项以及工具结果中的关键信息；不要编造或添加评价；不要输出 Markdown 代码块；',
    `输出纯文本摘要，不超过 ${SUMMARY_MAX_CHARS} 字。`,
    '',
    '<较早的对话>',
    transcript,
    '</较早的对话>',
    '',
    '摘要：',
  ].join('\n');
  const started = Date.now();
  const group = await client.createGroup({ isTemp: 1 });
  const groupId = Number(group?.id);
  if (!groupId) throw new ImyaiError('summary group creation failed', { code: 'GROUP_CREATE_FAILED' });
  try {
    const r = await sendChat(client, prompt, { model: summaryModelId, groupId, signal });
    const text = String(r.text || '').trim();
    if (!text) throw new ImyaiError('summary model returned empty text', { code: 'COMPACT_EMPTY' });
    const u = normalizeUsage(r.usage, null);
    ledger.record({
      kind: 'compaction', request_id: `compact-${crypto.randomUUID()}`, model: String(summaryModelId), upstream_model: r.upstreamModel || null,
      prompt_tokens: u.prompt_tokens, completion_tokens: u.completion_tokens, total_tokens: u.total_tokens,
      reasoning_tokens: u.completion_tokens_details?.reasoning_tokens || 0, cached_tokens: 0,
      deduct_points: Number(r.deductPoints || 0), finish_reason: mapFinish(r.finishReason), stream: false, duration_ms: Date.now() - started, compacted: false, tool_call_count: 0,
    });
    return text;
  } finally {
    try { await client.deleteGroup(groupId); } catch (e) { console.error(`[compact] summary group cleanup ${groupId}: ${e.message}`); }
  }
}

function splitForStreaming(text, size = 24) {
  const chars = Array.from(String(text || ''));
  const out = [];
  for (let i = 0; i < chars.length; i += size) out.push(chars.slice(i, i + size).join(''));
  return out;
}

// ------------------------------------------------------------------ chat route

async function handleChat(req, res) {
  const started = Date.now();
  const body = await readJsonBody(req);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ImyaiError('request body must be a JSON object', { status: 400, code: 'BAD_REQUEST' });
  if (!Array.isArray(body.messages) || !body.messages.length) throw new ImyaiError('"messages" must be a non-empty array', { status: 400, code: 'BAD_REQUEST' });
  const messages = body.messages;
  const requestedModel = body.model ?? DEFAULT_MODEL;
  const stream = body.stream === true;
  const modelTypeId = await client.resolveModel(requestedModel);
  const modelDetail = await client.getModelDetail(modelTypeId);
  const reasoningLevel = pickReasoningLevel(body, modelDetail, modelTypeId);

  // ---- tool calling emulation (proxy layer; upstream has no native tools field)
  const toolReq = normalizeToolRequest(body);
  const toolHistory = hasToolHistory(messages);
  const toolMode = !!(toolReq || toolHistory);
  const activeTools = !!(toolReq && toolReq.mode !== 'none');
  // Tool rounds are stateless at the proxy: every round is flattened (including tool_calls/tool results) into a fresh temp group.
  const nativeEligible = CONTEXT_NATIVE && !toolMode;

  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });

  // ---- resolve upstream conversation chain
  const explicitRaw = req.headers['x-conversation-id'] || body.conversation_id;
  const explicit = explicitRaw !== undefined && explicitRaw !== null && String(explicitRaw).trim() !== '';
  const stateKey = explicit ? ConversationStore.keyForId(explicitRaw) : ConversationStore.keyForMessages(messages);
  let cont = nativeEligible ? convos.matchContinuation(stateKey, messages, explicit) : null;

  // ---- auto compaction decision (text chats only; skipped for tool mode)
  let compacted = false;
  let compactionOldState = null;
  let promptOverride = null;
  let sourceOverride = null;
  if (nativeEligible && AUTO_COMPACT_TOKENS > 0 && messages.length > COMPACT_KEEP_MESSAGES) {
    const estimated = estimatePromptTokens(messages);
    let shouldCompact = false;
    if (cont) {
      const st = cont.state;
      const grewEnough = (st.wire?.length || 0) >= (st.compactedAtWireLength ?? -1) + 2;
      shouldCompact = Number(st.lastPromptTokens || 0) >= AUTO_COMPACT_TOKENS && grewEnough;
    } else {
      shouldCompact = estimated >= AUTO_COMPACT_TOKENS;
    }
    if (shouldCompact) {
      const older = messages.slice(0, -COMPACT_KEEP_MESSAGES);
      const recent = messages.slice(-COMPACT_KEEP_MESSAGES);
      try {
        const summary = await summarizeConversation(older, modelTypeId, ac.signal);
        promptOverride = buildCompactedPrompt(summary, recent, messages);
        sourceOverride = recent;
        compacted = true;
        compactionOldState = cont?.state || null;
        console.error(`[compact] ${older.length} older msg(s) -> summary ${summary.length} chars (threshold ${AUTO_COMPACT_TOKENS}, keep ${COMPACT_KEEP_MESSAGES})`);
        cont = null;
      } catch (e) {
        if (e?.code === 'ABORTED') throw e;
        console.error(`[compact] failed, continuing without compression: ${e.message}`);
      }
    }
  }

  if (nativeEligible && !cont) {
    // stale state for this key (edited history, different system prompt, expired): retire the old chain.
    // When compaction is about to replace the chain, keep the old group until the new turn succeeds.
    const old = convos.states.get(stateKey);
    if (old && old !== compactionOldState) {
      convos.remove(stateKey);
      try { await client.deleteGroup(old.groupId); } catch (e) { console.error(`[context] retire group ${old.groupId}: ${e.message}`); }
    }
  }

  let groupId = null;
  let createdGroup = false;
  let committed = false;
  let parentMessageId = null;
  let wireBefore = [];
  let prompt = '';
  let sourceMessages = messages;
  try {
    if (cont) {
      groupId = Number(cont.state.groupId);
      parentMessageId = cont.state.parentMessageId || null;
      wireBefore = [...(cont.state.wire || []), ...cont.newMessages.map(fingerprintMessage)];
      sourceMessages = cont.newMessages;
      prompt = promptTextOf(sourceMessages[0].content);
      console.error(`[context] continue group ${groupId} parent=${parentMessageId}`);
    } else {
      const group = await client.createGroup({ isTemp: USE_TEMP_GROUP ? 1 : undefined });
      groupId = Number(group?.id ?? group?.uuid);
      if (!groupId) throw new ImyaiError('IMYAI did not return a group id from /group/create', { code: 'GROUP_CREATE_FAILED' });
      createdGroup = true;
      wireBefore = messages.map(fingerprintMessage);
      sourceMessages = sourceOverride || messages;
      prompt = promptOverride || (toolMode ? buildToolPrompt(messages, toolReq) : buildPrompt(messages));
      console.error(`[context] new ${USE_TEMP_GROUP ? 'temp ' : ''}group ${groupId}${toolMode ? ' (tools: emulated)' : ''}`);
    }
    if (!prompt.trim()) throw new ImyaiError('no prompt text', { status: 400, code: 'BAD_REQUEST' });

    // ---- native image / document uploads (images -> vision, others -> document parser)
    const attachments = [];
    for (const m of sourceMessages) if (String(m?.role || '') === 'user') attachments.push(...extractAttachments(m.content));
    const { files, hasDocument } = await uploadAttachments(attachments, modelTypeId, ac.signal);

    // Exact plaintext shape the web client seals: {prompt, appId:0, options:{groupId,file?,modelTypeId,parentMessageId?,reasoningLevel?}, documentParseEngine?}
    const options = { groupId };
    if (files.length) options.file = files;
    options.modelTypeId = modelTypeId;
    if (parentMessageId) options.parentMessageId = parentMessageId;
    if (reasoningLevel) options.reasoningLevel = reasoningLevel;
    const payload = { prompt, appId: 0, options };
    if (hasDocument) payload.documentParseEngine = String(body.document_parse_engine || body.imyaigc?.document_parse_engine || DOC_ENGINE);

    const upstream = await client.chatProcessRaw(payload, { signal: ac.signal });
    const cmplId = `chatcmpl-${crypto.randomUUID().replace(/-/g, '')}`;
    const created = Math.floor(Date.now() / 1000);
    // Unified public model name: clean IMYAI display name (e.g. DeepSeek-V4.1-Flash-1214),
    // never internal aliases such as "265"/"m265" or upstream slugs.
    const displayModel = cleanDisplayName(modelDetail?.modelName);
    const responseModel = displayModel || String(modelDetail?.model || requestedModel);
    const priorState = cont?.state || compactionOldState || null;
    const extraHeaders = compacted ? { 'X-Imyai-Compacted': '1' } : {};

    const commit = (finalText, completed, usage) => {
      if (!nativeEligible || !completed?.id) return false;
      const wire = [...wireBefore, fingerprintAssistant(finalText)];
      convos.save(stateKey, {
        groupId, parentMessageId: completed.id, wire, modelTypeId,
        createdAt: priorState?.createdAt || Date.now(),
        lastPromptTokens: Number(usage?.prompt_tokens || 0),
        compactedAtWireLength: compacted ? wire.length : priorState?.compactedAtWireLength,
        autoCompactions: Number(priorState?.autoCompactions || 0) + (compacted ? 1 : 0),
      });
      committed = true;
      if (compactionOldState && Number(compactionOldState.groupId) !== Number(groupId)) {
        const oldId = compactionOldState.groupId;
        client.deleteGroup(oldId).then(() => console.error(`[compact] old group ${oldId} deleted`)).catch((e) => console.error(`[compact] old group ${oldId} cleanup: ${e.message}`));
      }
      return true;
    };

    if (!stream) {
      let text = '', reasoning = '', completed = null;
      for await (const ev of parseSse(upstream)) {
        const d = ev.json ?? {};
        if (ev.event === 'delta' || d.type === 'delta') {
          if (d.deltaText) text += d.deltaText;
          if (d.deltaReasoning) reasoning += d.deltaReasoning;
        } else if (ev.event === 'completed' || d.type === 'completed') completed = d;
        else if (ev.event === 'error' || d.type === 'error') throw new ImyaiError(`IMYAI stream error: ${d.message || d.error || ev.raw}`, { code: d.code || d.errorCode || 'STREAM_ERROR', body: d });
      }
      if (!completed) throw new ImyaiError('IMYAI stream ended without a completed event', { code: 'INCOMPLETE_STREAM' });
      const finalText = completed.text ?? text;
      const finalReasoning = completed.reasoningContent ?? reasoning;
      const usage = normalizeUsage(completed.usage, completed.detail?.usage);
      const toolCalls = activeTools ? parseToolOutput(finalText, toolReq) : null;
      const finishReason = toolCalls ? 'tool_calls' : mapFinish(completed.finishReason || completed.detail?.choices?.[0]?.finish_reason);
      commit(finalText, completed, usage);
      recordUsage({ cmplId, requestedModel: responseModel, completed, usage, stream: false, started, finishReason, compacted, toolCallCount: toolCalls?.length || 0 });
      let message;
      if (toolCalls) message = { role: 'assistant', content: null, tool_calls: toolCalls };
      else message = { role: 'assistant', content: finalText };
      if (INCLUDE_REASONING && finalReasoning) message.reasoning_content = finalReasoning;
      sendJson(res, 200, {
        id: cmplId, object: 'chat.completion', created, model: responseModel,
        choices: [{ index: 0, message, logprobs: null, finish_reason: finishReason }],
        usage,
      }, extraHeaders);
      return;
    }

    // ---- streaming: OpenAI chat.completion.chunk over SSE
    cors(res);
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', 'X-Imyai-Conversation-Group': String(groupId), ...extraHeaders });
    const send = async (obj) => { if (!res.write(`data: ${JSON.stringify(obj)}\n\n`)) await new Promise((r) => res.once('drain', r)); };
    const chunk = (delta, finish = null, extra = {}) => ({ id: cmplId, object: 'chat.completion.chunk', created, model: responseModel, choices: [{ index: 0, delta, logprobs: null, finish_reason: finish }], ...extra });

    if (!toolMode) {
      await send(chunk({ role: 'assistant', content: '' }));
      let text = '', reasoning = '', completed = null;
      for await (const ev of parseSse(upstream)) {
        const d = ev.json ?? {};
        if (ev.event === 'delta' || d.type === 'delta') {
          const delta = {};
          if (d.deltaReasoning) { reasoning += d.deltaReasoning; if (INCLUDE_REASONING) delta.reasoning_content = d.deltaReasoning; }
          if (d.deltaText) { text += d.deltaText; delta.content = d.deltaText; }
          if (Object.keys(delta).length) await send(chunk(delta));
        } else if (ev.event === 'completed' || d.type === 'completed') completed = d;
        else if (ev.event === 'error' || d.type === 'error') throw new ImyaiError(`IMYAI stream error: ${d.message || d.error || ev.raw}`, { code: d.code || d.errorCode || 'STREAM_ERROR', body: d });
      }
      if (!completed) throw new ImyaiError('IMYAI stream ended without a completed event', { code: 'INCOMPLETE_STREAM' });
      const finalText = completed.text ?? text;
      const finalReasoning = completed.reasoningContent ?? reasoning;
      const tail = {};
      if (INCLUDE_REASONING && finalReasoning && finalReasoning.length > reasoning.length && finalReasoning.startsWith(reasoning)) tail.reasoning_content = finalReasoning.slice(reasoning.length);
      if (finalText && finalText.length > text.length && finalText.startsWith(text)) tail.content = finalText.slice(text.length);
      if (Object.keys(tail).length) await send(chunk(tail));
      const usage = normalizeUsage(completed.usage, completed.detail?.usage);
      const finishReason = mapFinish(completed.finishReason || completed.detail?.choices?.[0]?.finish_reason);
      commit(finalText, completed, usage);
      recordUsage({ cmplId, requestedModel: responseModel, completed, usage, stream: true, started, finishReason, compacted });
      await send(chunk({}, finishReason, { usage }));
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    // Tools are emulated, so the upstream answer is buffered before we know whether it is
    // natural-language content or a machine-readable tool call. Reasoning may still stream live.
    await send(chunk({ role: 'assistant', content: null }));
    let text = '', reasoning = '', reasoningSent = '', completed = null;
    for await (const ev of parseSse(upstream)) {
      const d = ev.json ?? {};
      if (ev.event === 'delta' || d.type === 'delta') {
        if (d.deltaReasoning) {
          reasoning += d.deltaReasoning;
          if (INCLUDE_REASONING) { reasoningSent += d.deltaReasoning; await send(chunk({ reasoning_content: d.deltaReasoning })); }
        }
        if (d.deltaText) text += d.deltaText;
      } else if (ev.event === 'completed' || d.type === 'completed') completed = d;
      else if (ev.event === 'error' || d.type === 'error') throw new ImyaiError(`IMYAI stream error: ${d.message || d.error || ev.raw}`, { code: d.code || d.errorCode || 'STREAM_ERROR', body: d });
    }
    if (!completed) throw new ImyaiError('IMYAI stream ended without a completed event', { code: 'INCOMPLETE_STREAM' });
    const finalText = completed.text ?? text;
    const finalReasoning = completed.reasoningContent ?? reasoning;
    if (INCLUDE_REASONING && finalReasoning && finalReasoning.length > reasoningSent.length && finalReasoning.startsWith(reasoningSent)) {
      await send(chunk({ reasoning_content: finalReasoning.slice(reasoningSent.length) }));
    }
    const usage = normalizeUsage(completed.usage, completed.detail?.usage);
    const toolCalls = activeTools ? parseToolOutput(finalText, toolReq) : null;
    let finishReason;
    if (toolCalls) {
      finishReason = 'tool_calls';
      for (let i = 0; i < toolCalls.length; i++) {
        const c = toolCalls[i];
        await send(chunk({ tool_calls: [{ index: i, id: c.id, type: 'function', function: c.function }] }));
      }
    } else {
      finishReason = mapFinish(completed.finishReason || completed.detail?.choices?.[0]?.finish_reason);
      for (const piece of splitForStreaming(finalText)) await send(chunk({ content: piece }));
    }
    commit(finalText, completed, usage);
    recordUsage({ cmplId, requestedModel: responseModel, completed, usage, stream: true, started, finishReason, compacted, toolCallCount: toolCalls?.length || 0 });
    await send(chunk({}, finishReason, { usage }));
    res.write('data: [DONE]\n\n');
    res.end();
  } finally {
    if (!committed && createdGroup && groupId != null) {
      try { await client.deleteGroup(groupId); } catch (e) { console.error(`[cleanup] group ${groupId}: ${e.message}`); }
    }
  }
}

// ------------------------------------------------------------------ other routes

async function handleResponses(req, res) {
  const body = await readJsonBody(req);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ImyaiError('request body must be a JSON object', { status: 400, code: 'BAD_REQUEST' });
  let chat;
  try { chat = responsesToChat(body); } catch (e) { throw new ImyaiError(e.message, { status: 400, code: 'BAD_REQUEST' }); }
  if (!chat.messages.length) throw new ImyaiError('"input" contains no usable messages', { status: 400, code: 'BAD_REQUEST' });
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  // Reuse the full chat pipeline (tools, reasoning, vision, files, context, compaction, balance).
  const headers = { 'Content-Type': 'application/json' };
  if (req.headers.authorization) headers.Authorization = req.headers.authorization;
  let upstream;
  try {
    upstream = await fetch(`http://127.0.0.1:${PORT}/v1/chat/completions`, { method: 'POST', headers, body: JSON.stringify(chat), signal: ac.signal });
  } catch (e) { throw new ImyaiError(`chat pipeline unreachable: ${e.message}`, { code: 'UPSTREAM_PIPELINE' }); }
  if (!upstream.ok) {
    const text = await upstream.text();
    let j = null; try { j = JSON.parse(text); } catch { /* plain */ }
    sendJson(res, upstream.status, j || { error: { message: text || `HTTP ${upstream.status}`, type: 'upstream_error', code: String(upstream.status) } });
    return;
  }
  if (chat.stream) {
    cors(res);
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', 'X-Imyai-Responses-Translator': '1' });
    await streamChatAsResponses(upstream.body, res, body);
    res.end();
    return;
  }
  const chatJson = await upstream.json();
  sendJson(res, 200, chatToResponse(chatJson, body));
}

async function handleModels(req, res) {
  const models = await client.listModels({ refresh: true });
  sendJson(res, 200, {
    object: 'list',
    data: models.map((m) => ({
      id: (cleanDisplayName(m.modelName) || String(m.model || m.id)).replace(/\s+/g, '-'), object: 'model', created: Math.floor(new Date(m.createdAt || 0).getTime() / 1000) || 0, owned_by: 'imyaigc',
      display_name: cleanDisplayName(m.modelName),
      numeric_id: String(m.id),
      upstream_model: m.model || null,
      deduct: m.deduct ?? null, deduct_type: m.deductType ?? null,
      reasoning_levels: ImyaiClient.reasoningLevelsOf(m).map((l) => ({ id: l.id, label: l.label, extra_deduct: l.extraDeduct || 0 })),
      upload_categories: Array.isArray(m.uploadCategories) ? m.uploadCategories : [],
      max_tokens: m.maxTokens ?? null, max_response_tokens: m.maxResponseTokens ?? null, max_rounds: m.maxRounds ?? null,
    })),
  });
}

const sweeper = setInterval(async () => {
  for (const [key, state] of convos.expired()) {
    convos.remove(key);
    try { await client.deleteGroup(state.groupId); console.error(`[context] expired group ${state.groupId} deleted`); } catch (e) { console.error(`[context] expire cleanup ${state.groupId}: ${e.message}`); }
  }
}, Math.min(60000, Math.max(5000, convos.ttlMs)));

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'OPTIONS') { cors(res); res.writeHead(204); res.end(); return; }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health' || url.pathname === '/v1/health')) {
      sendJson(res, 200, { ok: true, service: 'imyaigc-openai-proxy', default_model: DEFAULT_MODEL, context_mode: CONTEXT_NATIVE ? 'native' : 'stateless', include_reasoning: INCLUDE_REASONING, auto_compact_tokens: AUTO_COMPACT_TOKENS, proxy_configured: !!PROXY_URL, auto_captcha: !!client.autoCaptcha, features: ['chat', 'stream', 'responses_api', 'reasoning_effort', 'models', 'images', 'files', 'native_context', 'tool_calls_emulated', 'auto_compaction', 'usage', 'balance', 'captcha_solver', 'signin'] });
      return;
    }
    const openPath = url.pathname === '/v1/models' || url.pathname === '/models' || url.pathname === '/v1/balance' || url.pathname === '/v1/usage';
    if (!url.pathname.startsWith('/v1/') && url.pathname !== '/models') { oaiError(res, 404, `unknown route ${req.method} ${url.pathname}`, 'not_found_error', 'not_found'); return; }
    if (!checkLocalAuth(req)) { oaiError(res, 401, 'invalid or missing local API key', 'authentication_error', 'invalid_api_key'); return; }
    if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models')) { await handleModels(req, res); return; }
    if (req.method === 'GET' && url.pathname === '/v1/balance') { sendJson(res, 200, await client.getBalance()); return; }
    if (req.method === 'GET' && url.pathname === '/v1/usage') { sendJson(res, 200, ledger.summary(url.searchParams.get('limit') || 50)); return; }
    if (req.method === 'POST' && url.pathname === '/v1/signin') {
      const r = await client.signIn();
      sendJson(res, 200, { ok: true, already_signed_in: !!r?.alreadySignedIn, result: r });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') { await handleChat(req, res); return; }
    if (req.method === 'POST' && url.pathname === '/v1/responses') { await handleResponses(req, res); return; }
    oaiError(res, 404, `unknown route ${req.method} ${url.pathname}`, 'not_found_error', 'not_found');
    void openPath;
  } catch (err) {
    const info = errorInfo(err);
    if (res.headersSent) {
      try {
        res.write(`data: ${JSON.stringify({ error: { message: info.message, type: info.type, code: info.code } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      } catch { try { res.end(); } catch { /* ignore */ } }
    } else {
      sendJson(res, info.status, { error: { message: info.message, type: info.type, param: null, code: info.code } });
    }
    if (info.status >= 500) console.error('[error]', err?.message || err);
  }
});

if (!process.env.IMYAI_TOKEN) console.error('[warn] IMYAI_TOKEN is empty — set it in .env or the environment before calling /v1/*.');
server.listen(PORT, HOST, () => console.log(`imyaigc-openai-proxy listening on http://${HOST}:${PORT}/v1  (default model ${DEFAULT_MODEL}, context ${CONTEXT_NATIVE ? 'native' : 'stateless'})`));

let shuttingDown = false;
async function shutdown(sig) {
  if (shuttingDown) return; shuttingDown = true;
  console.error(`\n[shutdown] ${sig}: closing and deleting ${convos.states.size} temp upstream group(s)…`);
  clearInterval(sweeper);
  server.close();
  for (const [key, st] of convos.all()) {
    try { await client.deleteGroup(st.groupId); } catch (e) { console.error(`[shutdown] cleanup ${st.groupId}: ${e.message}`); }
    convos.remove(key);
  }
  process.exit(0);
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { shutdown(sig); });
