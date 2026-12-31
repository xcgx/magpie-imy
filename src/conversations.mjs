// Native multi-turn context bookkeeping.
// IMYAI keeps conversation state server-side per groupId; a follow-up turn sends only the new
// user message plus options.parentMessageId (the previous assistant message id).
// This store maps a stateless OpenAI client's message history to that upstream chain.
// Only SHA-256 fingerprints are persisted, never prompt text.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function canonicalPart(p) {
  if (typeof p === 'string') return { type: 'text', text: p };
  if (!p || typeof p !== 'object') return { type: 'unknown' };
  if (p.type === 'text' || p.type === 'input_text') return { type: 'text', text: p.text || '' };
  if (p.type === 'image_url' || p.type === 'input_image') return { type: 'image', url: typeof p.image_url === 'string' ? p.image_url : p.image_url?.url || p.url || '' };
  if (p.type === 'file' || p.type === 'input_file') {
    const f = p.file && typeof p.file === 'object' ? p.file : p;
    return { type: 'file', filename: f.filename || p.filename || '', data: f.file_data || f.data || f.file_data || '' };
  }
  return p;
}

export function fingerprintMessage(msg) {
  const role = String(msg?.role || 'user');
  if (role === 'assistant') {
    const text = typeof msg.content === 'string' ? msg.content : Array.isArray(msg.content) ? msg.content.map((p) => (typeof p === 'string' ? p : p?.type === 'text' ? p.text || '' : '')).join('') : msg.content == null ? '' : String(msg.content);
    return sha(`assistant\u0000${text}`);
  }
  let canon;
  if (typeof msg?.content === 'string') canon = msg.content;
  else if (Array.isArray(msg?.content)) canon = msg.content.map(canonicalPart);
  else canon = msg?.content == null ? '' : msg.content;
  return sha(`${role}\u0000${JSON.stringify(canon)}`);
}

export function fingerprintAssistant(text) {
  return sha(`assistant\u0000${text ?? ''}`);
}

export class ConversationStore {
  constructor({ file = process.env.IMYAI_CONVERSATION_STORE || path.join(ROOT, 'data', 'conversations.json'), ttlMs = Number(process.env.IMYAI_CONTEXT_TTL_MS || 30 * 60 * 1000), maxEntries = 500 } = {}) {
    this.file = file;
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.states = new Map();
    this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const [k, v] of Object.entries(raw || {})) if (v && v.groupId && v.wire) this.states.set(k, v);
    } catch (e) { if (e.code !== 'ENOENT') console.error('[conversations] load:', e.message); }
  }

  persist() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.states)), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (e) { console.error('[conversations] persist:', e.message); }
  }

  /** Stable key from leading system messages + first user message. */
  static keyForMessages(messages) {
    const prefix = [];
    for (const m of messages) {
      prefix.push(fingerprintMessage(m));
      if (String(m?.role || 'user') === 'user') break;
    }
    return `h:${sha(prefix.join('|'))}`;
  }

  static keyForId(id) { return `id:${sha(String(id))}`; }

  get(key) {
    const st = this.states.get(key);
    if (!st) return undefined;
    if (Date.now() - st.updatedAt > this.ttlMs) return undefined;
    return st;
  }

  /**
   * Returns {state, newMessages} when `messages` continues a known upstream chain.
   * explicit=true also accepts a bare single new user message for this key.
   */
  matchContinuation(key, messages, explicit = false) {
    const state = this.get(key);
    if (!state) return null;
    const incoming = messages.map(fingerprintMessage);
    const saved = state.wire || [];
    if (incoming.length > saved.length && saved.every((h, i) => incoming[i] === h)) {
      const suffix = messages.slice(saved.length);
      if (suffix.length === 1 && String(suffix[0]?.role || '') === 'user') return { state, newMessages: suffix };
    }
    if (explicit && messages.length === 1 && String(messages[0]?.role || '') === 'user') return { state, newMessages: messages };
    return null;
  }

  save(key, state) {
    this.states.set(key, { ...state, updatedAt: Date.now() });
    // Evict oldest beyond cap (groups are cleaned by their callers/sweeper).
    if (this.states.size > this.maxEntries) {
      const sorted = [...this.states.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt);
      for (const [k] of sorted.slice(0, this.states.size - this.maxEntries)) this.states.delete(k);
    }
    this.persist();
  }

  remove(key) { if (this.states.delete(key)) this.persist(); }

  touch(key, patch = {}) { const st = this.states.get(key); if (st) { Object.assign(st, patch, { updatedAt: Date.now() }); this.persist(); } }

  expired(now = Date.now()) { return [...this.states.entries()].filter(([, s]) => now - s.updatedAt > this.ttlMs); }

  all() { return [...this.states.entries()]; }

  clear() { this.states.clear(); this.persist(); }
}
