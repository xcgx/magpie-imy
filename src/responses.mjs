// OpenAI Responses API (/v1/responses) -> Chat Completions translation.
// Lets Codex/Magpie's Responses-API clients use the existing chat adapter.
import crypto from 'node:crypto';

const rid = (p) => `${p}_${crypto.randomBytes(12).toString('hex')}`;

function convertContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return content == null ? '' : content;
  const parts = [];
  for (const p of content) {
    if (typeof p === 'string') { parts.push({ type: 'text', text: p }); continue; }
    if (!p || typeof p !== 'object') continue;
    if (p.type === 'input_text' || p.type === 'output_text' || p.type === 'text') parts.push({ type: 'text', text: p.text || '' });
    else if (p.type === 'input_image' || p.type === 'image_url') {
      const url = typeof p.image_url === 'string' ? p.image_url : p.image_url?.url || p.url;
      if (url) parts.push({ type: 'image_url', image_url: { url } });
    } else if (p.type === 'input_file' || p.type === 'file') {
      const f = p.file && typeof p.file === 'object' ? p.file : p;
      parts.push({ type: 'file', file: { filename: f.filename || p.filename || '', file_data: f.file_data || f.data || p.file_data || p.data || '' } });
    }
  }
  return parts;
}

function convertTools(tools) {
  if (!Array.isArray(tools)) return undefined;
  const out = [];
  for (const t of tools) {
    if (!t || typeof t !== 'object') continue;
    const isFunction = t.type === 'function' || (t.type === 'custom' && t.name);
    if (!isFunction) continue;
    const f = t.function && typeof t.function === 'object' ? t.function : t;
    if (!f.name) continue;
    out.push({ type: 'function', function: { name: f.name, description: f.description || '', parameters: f.parameters || f.input_schema || { type: 'object', properties: {} } } });
  }
  return out.length ? out : undefined;
}

/** Responses request body -> OpenAI Chat Completions body. */
export function responsesToChat(body) {
  if (!body || typeof body !== 'object') throw new Error('request body must be an object');
  const messages = [];
  if (typeof body.instructions === 'string' && body.instructions.trim()) messages.push({ role: 'developer', content: body.instructions });
  const input = body.input;
  if (typeof input === 'string') messages.push({ role: 'user', content: input });
  else if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === 'string') { messages.push({ role: 'user', content: item }); continue; }
      if (!item || typeof item !== 'object') continue;
      if (item.type === 'function_call' || (item.type === 'function_call_item')) {
        const tc = { id: item.call_id || item.id || rid('call'), type: 'function', function: { name: item.name || '', arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments || {}) } };
        const last = messages[messages.length - 1];
        if (last && last.role === 'assistant' && Array.isArray(last.tool_calls)) last.tool_calls.push(tc);
        else messages.push({ role: 'assistant', content: null, tool_calls: [tc] });
      } else if (item.type === 'function_call_output') {
        const out = typeof item.output === 'string' ? item.output : JSON.stringify(item.output ?? '');
        messages.push({ role: 'tool', tool_call_id: item.call_id || item.id || '', content: out });
      } else if (item.type === 'reasoning') {
        // Previous reasoning is not replayed to the upstream model.
      } else if (item.role) {
        const role = item.role === 'developer' ? 'developer' : item.role;
        messages.push({ role: String(role), content: convertContent(item.content ?? item.text ?? '') });
      } else if (typeof item.text === 'string') {
        messages.push({ role: 'user', content: item.text });
      }
    }
  } else if (input && typeof input === 'object') {
    messages.push({ role: 'user', content: convertContent(input.content ?? input.text ?? input) });
  } else messages.push({ role: 'user', content: '' });

  const chat = { model: body.model, messages, stream: body.stream === true };
  if (chat.stream) chat.stream_options = { include_usage: true };
  const tools = convertTools(body.tools);
  if (tools) chat.tools = tools;
  const tc = body.tool_choice;
  if (typeof tc === 'string') chat.tool_choice = tc === 'any' ? 'required' : tc;
  else if (tc && typeof tc === 'object') {
    const name = tc.name || tc.function?.name;
    if (name) chat.tool_choice = { type: 'function', function: { name } };
  }
  const effort = body.reasoning?.effort || body.reasoning_effort;
  if (effort) chat.reasoning_effort = effort;
  if (body.parallel_tool_calls !== undefined) chat.parallel_tool_calls = body.parallel_tool_calls;
  return chat;
}

function mapUsage(u) {
  if (!u) return null;
  const input = Number(u.prompt_tokens ?? u.input_tokens ?? 0) || 0;
  const output = Number(u.completion_tokens ?? u.output_tokens ?? 0) || 0;
  return {
    input_tokens: input, input_tokens_details: { cached_tokens: u.prompt_tokens_details?.cached_tokens || 0 },
    output_tokens: output, output_tokens_details: { reasoning_tokens: u.completion_tokens_details?.reasoning_tokens || 0 },
    total_tokens: Number(u.total_tokens || input + output),
  };
}

function responseEnvelope({ id, createdAt, model, status, body, output, usage, finishReason }) {
  const text = output.filter((o) => o.type === 'message').flatMap((o) => o.content || []).map((c) => c.text || '').join('');
  return {
    id, object: 'response', created_at: createdAt, status,
    error: null,
    incomplete_details: finishReason === 'length' ? { reason: 'max_output_tokens' } : null,
    instructions: body.instructions ?? null,
    model, output, output_text: text,
    parallel_tool_calls: body.parallel_tool_calls ?? true,
    store: false, usage,
  };
}

/** Chat Completions non-stream response -> Responses object. */
export function chatToResponse(chat, body) {
  const id = rid('resp'), createdAt = chat.created || Math.floor(Date.now() / 1000), model = chat.model || body.model;
  const choice = chat.choices?.[0] || {}; const msg = choice.message || {};
  const output = [];
  if (msg.content !== null && msg.content !== undefined && msg.content !== '') {
    output.push({ type: 'message', id: rid('msg'), status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: String(msg.content), annotations: [], logprobs: [] }] });
  }
  for (const tc of msg.tool_calls || []) output.push({ type: 'function_call', id: rid('fc'), call_id: tc.id, name: tc.function?.name || '', arguments: tc.function?.arguments || '{}', status: 'completed' });
  return responseEnvelope({ id, createdAt, model, status: choice.finish_reason === 'length' ? 'incomplete' : 'completed', body, output, usage: mapUsage(chat.usage), finishReason: choice.finish_reason });
}

/** Translate Chat Completions SSE stream into Responses API SSE events. */
export async function streamChatAsResponses(completionStream, res, body) {
  let seq = 0;
  const send = (type, payload) => { res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: seq++, ...payload })}\n\n`); };
  const id = rid('resp'), created = Math.floor(Date.now() / 1000);
  let model = body.model, status = 'in_progress', usage = null, finishReason = null;
  const output = [];
  let msgItem = null, text = '', textIndex = -1, textClosed = false;
  const toolItems = new Map();

  const initial = responseEnvelope({ id, createdAt: created, model, status, body, output: [], usage: null });
  send('response.created', { response: initial });
  send('response.in_progress', { response: initial });
  const decoder = new TextDecoder(); let buf = '';
  for await (const chunk of completionStream) {
    buf += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) !== -1) {
      const block = buf.slice(0, idx); buf = buf.slice(idx + 2);
      let data = '';
      for (const line of block.split('\n')) if (line.startsWith('data:')) data += line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      let j; try { j = JSON.parse(data); } catch { continue; }
      if (j.error) { send('response.failed', { response: responseEnvelope({ id, createdAt: created, model, status: 'failed', body, output, usage: null, finishReason: 'error' }) }); return; }
      if (j.model) model = j.model;
      if (j.usage) usage = mapUsage(j.usage);
      const choice = j.choices?.[0]; if (!choice) continue;
      const d = choice.delta || {};
      if (choice.finish_reason) finishReason = choice.finish_reason;
      if (typeof d.content === 'string' && d.content.length) {
        if (!msgItem) {
          msgItem = { type: 'message', id: rid('msg'), status: 'in_progress', role: 'assistant', content: [] };
          textIndex = output.length; output.push(msgItem);
          send('response.output_item.added', { output_index: textIndex, item: msgItem });
          send('response.content_part.added', { item_id: msgItem.id, output_index: textIndex, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
        }
        text += d.content;
        send('response.output_text.delta', { item_id: msgItem.id, output_index: textIndex, content_index: 0, delta: d.content });
      }
      for (const tc of d.tool_calls || []) {
        const ti = tc.index ?? 0;
        let st = toolItems.get(ti);
        if (!st) {
          st = { item: { type: 'function_call', id: rid('fc'), call_id: tc.id || rid('call'), name: tc.function?.name || '', arguments: '', status: 'in_progress' }, outputIndex: output.length, args: '' };
          toolItems.set(ti, st); output.push(st.item);
          send('response.output_item.added', { output_index: st.outputIndex, item: st.item });
        }
        if (tc.id) st.item.call_id = tc.id;
        if (tc.function?.name) st.item.name = tc.function.name;
        if (tc.function?.arguments) { st.args += tc.function.arguments; st.item.arguments = st.args; send('response.function_call_arguments.delta', { item_id: st.item.id, output_index: st.outputIndex, delta: tc.function.arguments }); }
      }
    }
  }
  if (msgItem) {
    msgItem.status = 'completed'; msgItem.content.push({ type: 'output_text', text, annotations: [], logprobs: [] });
    send('response.output_text.done', { item_id: msgItem.id, output_index: textIndex, content_index: 0, text });
    send('response.content_part.done', { item_id: msgItem.id, output_index: textIndex, content_index: 0, part: { type: 'output_text', text, annotations: [] } });
    send('response.output_item.done', { output_index: textIndex, item: msgItem });
  }
  for (const st of toolItems.values()) {
    st.item.status = 'completed';
    send('response.function_call_arguments.done', { item_id: st.item.id, output_index: st.outputIndex, name: st.item.name, arguments: st.args });
    send('response.output_item.done', { output_index: st.outputIndex, item: st.item });
  }
  status = finishReason === 'length' ? 'incomplete' : 'completed';
  const final = responseEnvelope({ id, createdAt: created, model, status, body, output, usage, finishReason });
  send('response.completed', { response: final });
}
