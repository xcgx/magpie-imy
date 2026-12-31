// OpenAI-style function calling emulated above IMYAI's plain-text chat-process.
// The web API has no native tools field, so the proxy injects a strict JSON protocol into the
// prompt and parses the model's final answer back into OpenAI `tool_calls`.
import crypto from 'node:crypto';
import { ImyaiError } from './imyaigc.mjs';

const VALID_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (typeof p === 'string' ? p : p?.type === 'text' || p?.type === 'input_text' ? p.text || '' : '')).filter(Boolean).join('\n');
  return content == null ? '' : typeof content === 'object' ? JSON.stringify(content) : String(content);
}

/** Returns null when the request defines no tools, otherwise {tools, mode, specific}. */
export function normalizeToolRequest(body) {
  let defs = [];
  if (body?.tools !== undefined) {
    if (!Array.isArray(body.tools)) throw new ImyaiError('"tools" must be an array', { status: 400, code: 'BAD_REQUEST' });
    for (const t of body.tools) {
      const f = t?.type === 'function' ? t.function : t?.function || (t?.name ? t : null);
      if (!f || typeof f !== 'object') continue;
      if (!VALID_NAME.test(String(f.name || ''))) throw new ImyaiError('each tool needs function.name matching [a-zA-Z0-9_-]{1,64}', { status: 400, code: 'BAD_REQUEST' });
      defs.push({ name: String(f.name), description: typeof f.description === 'string' ? f.description : '', parameters: f.parameters && typeof f.parameters === 'object' ? f.parameters : { type: 'object', properties: {} } });
    }
  } else if (Array.isArray(body?.functions)) {
    // Legacy functions/function_call request shape.
    for (const f of body.functions) {
      if (!f || !VALID_NAME.test(String(f.name || ''))) throw new ImyaiError('each legacy function needs a valid name', { status: 400, code: 'BAD_REQUEST' });
      defs.push({ name: String(f.name), description: typeof f.description === 'string' ? f.description : '', parameters: f.parameters && typeof f.parameters === 'object' ? f.parameters : { type: 'object', properties: {} } });
    }
  }
  if (!defs.length) return null;
  const names = new Set(defs.map((d) => d.name));
  const raw = body.tool_choice ?? body.function_call ?? 'auto';
  let mode = 'auto';
  let specific = null;
  if (raw === 'none') mode = 'none';
  else if (raw === 'required' || raw === 'any') mode = 'required';
  else if (raw && typeof raw === 'object') {
    const name = raw.function?.name || raw.name;
    if (!names.has(String(name || ''))) throw new ImyaiError(`tool_choice names unknown tool "${name}"`, { status: 400, code: 'BAD_REQUEST' });
    mode = 'specific';
    specific = String(name);
  }
  return { tools: defs, mode, specific };
}

export function hasToolHistory(messages) {
  return messages.some((m) => String(m?.role || '') === 'tool' || String(m?.role || '') === 'function' || (Array.isArray(m?.tool_calls) && m.tool_calls.length) || m?.function_call);
}

/** Render an OpenAI message history, including tool calls/results, as one plain-text prompt. */
export function buildToolPrompt(messages, toolReq) {
  const blocks = [];
  if (toolReq && toolReq.mode !== 'none') {
    blocks.push([
      '[系统指令：工具调用协议]',
      '你可以使用下面声明的工具（JSON Schema）：',
      JSON.stringify(toolReq.tools),
      '',
      '当你需要调用一个或多个工具时，只输出一个 JSON 对象，不要输出 Markdown 代码围栏、解释或其它文字。格式必须严格为：',
      '{"tool_calls":[{"name":"工具名","arguments":{参数对象}}]}',
      'arguments 必须是符合该工具 parameters 的 JSON 对象；可以一次返回多个 tool_calls。若不需要调用工具，直接用自然语言回答。',
      toolReq.mode === 'required' ? '本次回答你必须至少调用一个工具。' : '',
      toolReq.mode === 'specific' ? `本次回答你必须调用工具 "${toolReq.specific}"。` : '',
    ].filter(Boolean).join('\n'));
  } else if (hasToolHistory(messages)) {
    blocks.push('[系统指令]\n以下对话包含之前已执行的工具调用及其结果。请基于工具结果继续回答；不要编造未在结果中出现的数据。');
  }

  const nameByCallId = new Map();
  for (const m of messages) {
    if (Array.isArray(m?.tool_calls)) for (const tc of m.tool_calls) { const n = tc?.function?.name || tc?.name; if (tc?.id && n) nameByCallId.set(tc.id, n); }
  }
  const lines = [];
  for (const m of messages) {
    const role = String(m?.role || 'user');
    const text = textOf(m?.content);
    const hasAttachments = Array.isArray(m?.content) && m.content.some((p) => p && typeof p === 'object' && p.type !== 'text' && p.type !== 'input_text');
    if (role === 'system' || role === 'developer') {
      if (text.trim()) lines.push(`[系统指令]\n${text}`);
    } else if (role === 'assistant') {
      const calls = Array.isArray(m.tool_calls) ? m.tool_calls : [];
      if (calls.length) {
        const normalized = calls.map((tc) => {
          let args = tc?.function?.arguments ?? tc?.arguments ?? {};
          if (typeof args === 'string') { try { args = JSON.parse(args); } catch { /* keep raw string */ } }
          return { name: tc?.function?.name || tc?.name || 'unknown', arguments: args };
        });
        lines.push(`[助手]\n${text.trim() ? `${text.trim()}\n` : ''}${JSON.stringify({ tool_calls: normalized })}`);
      } else if (text.trim()) lines.push(`[助手]\n${text}`);
    } else if (role === 'tool' || role === 'function') {
      const name = m.name || nameByCallId.get(m.tool_call_id) || '';
      lines.push(`[工具结果${name ? ` ${name}` : ''}]\n${text}`);
    } else {
      if (text.trim()) lines.push(`[用户]\n${text}`);
      else if (hasAttachments) lines.push('[用户]\n请查看并分析所附的图片或文件。');
    }
  }
  blocks.push(lines.join('\n\n'));
  return blocks.join('\n\n');
}

/**
 * Parse a model final answer into OpenAI tool_calls. Returns null unless the whole answer
 * (optionally fenced / wrapped in <tool_call>) is a well-formed tool call object.
 */
export function parseToolOutput(raw, toolReq) {
  if (!toolReq || toolReq.mode === 'none' || typeof raw !== 'string') return null;
  let s = raw.trim();
  if (!s) return null;
  const wrapped = /^<tool_call>\s*([\s\S]*?)\s*<\/tool_call>$/i.exec(s);
  if (wrapped) s = wrapped[1].trim();
  const fence = /^```(?:json)?\s*\n?([\s\S]*?)\n?\s*```$/i.exec(s);
  if (fence) s = fence[1].trim();
  if (!(s.startsWith('{') || s.startsWith('['))) return null;
  let obj;
  try { obj = JSON.parse(s); } catch { return null; }
  let list;
  if (Array.isArray(obj)) list = obj;
  else if (obj && Array.isArray(obj.tool_calls)) list = obj.tool_calls;
  else if (obj && obj.tool_calls && typeof obj.tool_calls === 'object') list = [obj.tool_calls];
  else if (obj && (obj.name || obj.function?.name)) list = [obj];
  else return null;
  if (!list.length) return null;
  const allowed = new Set(toolReq.tools.map((t) => t.name));
  const out = [];
  for (const c of list) {
    if (!c || typeof c !== 'object') return null;
    const f = c.function && typeof c.function === 'object' ? c.function : c;
    const name = String(f.name || c.name || '');
    if (!allowed.has(name)) return null;
    let args = f.arguments ?? c.arguments ?? {};
    if (typeof args === 'string') {
      const t = args.trim();
      if (!t) args = '{}';
      else { try { args = JSON.stringify(JSON.parse(t)); } catch { args = t; } }
    } else args = JSON.stringify(args);
    out.push({ id: `call_${crypto.randomBytes(12).toString('hex')}`, type: 'function', function: { name, arguments: args } });
  }
  return out;
}
