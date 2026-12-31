// Offline checks for the HPKE implementation and SSE parser.
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { sealBase, openBase, hkdfExtract, hkdfExpand } from '../src/hpke.mjs';
import { ImyaiClient } from '../src/imyaigc.mjs';
import { normalizeToolRequest, hasToolHistory, buildToolPrompt, parseToolOutput } from '../src/tools.mjs';
import { normalizeProxyUrl, makeFetch, describeProxy } from '../src/transport.mjs';

// 1. HKDF-SHA256 against RFC 5869 Test Case 1.
{
  const ikm = Buffer.alloc(22, 0x0b);
  const salt = Buffer.from('000102030405060708090a0b0c', 'hex');
  const info = Buffer.from('f0f1f2f3f4f5f6f7f8f9', 'hex');
  const prk = hkdfExtract(salt, ikm);
  assert.equal(prk.toString('hex'), '077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5');
  const okm = hkdfExpand(prk, info, 42);
  assert.equal(okm.toString('hex'), '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865');
}

// 2. HPKE Base-mode round trip with the exact ciphersuite used by IMYAI.
{
  const recipient = crypto.generateKeyPairSync('x25519');
  const spki = recipient.publicKey.export({ format: 'der', type: 'spki' });
  const rawPub = spki.subarray(spki.length - 32);
  const aad = Buffer.from('imyai-hpke-v1\nPOST\n/api/chatgpt/chat-process\n1798732959884\nf7424c3d-65a1-432c-8f5d-030960a12e6f');
  const info = Buffer.from('imyai-hpke-v1');
  const plaintext = Buffer.from('{"prompt":"你好，请只回复：测试成功","appId":0,"options":{"groupId":1386564,"modelTypeId":265}}');
  const { enc, ciphertext } = sealBase(rawPub, plaintext, aad, info);
  assert.equal(enc.length, 32);
  assert.equal(ciphertext.length, plaintext.length + 16);
  const opened = openBase(recipient.privateKey, enc, ciphertext, aad, info);
  assert.deepEqual(opened, plaintext);
  // Tampered AAD must fail authentication.
  assert.throws(() => openBase(recipient.privateKey, enc, ciphertext, Buffer.concat([aad, Buffer.from('x')]), info));
  // Two seals to the same recipient must use fresh ephemeral keys.
  const second = sealBase(rawPub, plaintext, aad, info);
  assert.notEqual(second.enc.toString('hex'), enc.toString('hex'));
  assert.notEqual(second.ciphertext.toString('hex'), ciphertext.toString('hex'));
}

// 3. SSE parser handles split chunks, multi-line data and CRLF.
{
  const enc = new TextEncoder();
  const chunks = ['event: status\r\nid: 0\r\ndata: {"type":"connecting"}\r\n\r\n', 'event: delta\ndata: {"deltaText":"你"}\n\ndata: {"type":"completed"', ',"text":"你好"}\n\n'];
  const stream = new ReadableStream({ start(c) { for (const ch of chunks) c.enqueue(enc.encode(ch)); c.close(); } });
  const { parseSse } = await import('../src/imyaigc.mjs');
  const out = [];
  for await (const ev of parseSse(new Response(stream))) out.push([ev.event, ev.json]);
  assert.deepEqual(out, [
    ['status', { type: 'connecting' }],
    ['delta', { deltaText: '你' }],
    ['message', { type: 'completed', text: '你好' }],
  ]);
}

// 4. Envelope shape (offline, injected server key).
{
  const c = new ImyaiClient({ token: 'x', baseUrl: 'https://api.example.test/api' });
  const k = { version: 'imyai-hpke-v1', keyId: 'default', publicKey: Buffer.alloc(32, 7).toString('base64') };
  // A raw all-0x07 buffer is not guaranteed to be a valid X25519 point; use a real key instead.
  const recipient = crypto.generateKeyPairSync('x25519');
  k.publicKey = recipient.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
  const env = await c.encryptEnvelope({ a: 1 }, { method: 'POST', path: '/group/create', key: k });
  assert.deepEqual(Object.keys(env), ['version', 'keyId', 'enc', 'ciphertext', 'timestamp', 'nonce']);
  assert.equal(Buffer.from(env.enc, 'base64').length, 32);
  assert.equal(Buffer.from(env.ciphertext, 'base64').length, Buffer.byteLength('{"a":1}') + 16);
  assert.equal(c._apiPath('/chatgpt/chat-process'), '/api/chatgpt/chat-process');
}

// 5. Tool-calling emulation: request normalization, prompt rendering and output parsing.
{
  const weather = { type: 'function', function: { name: 'get_weather', description: 'Look up weather', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } } };
  const req = normalizeToolRequest({ tools: [weather], tool_choice: 'auto' });
  assert.equal(req.mode, 'auto');
  assert.deepEqual(req.tools.map((t) => t.name), ['get_weather']);
  assert.equal(normalizeToolRequest({ tools: [], tool_choice: 'required' }), null);
  assert.equal(normalizeToolRequest({ tools: [weather], tool_choice: 'none' }).mode, 'none');
  assert.equal(normalizeToolRequest({ tools: [weather], tool_choice: { type: 'function', function: { name: 'get_weather' } } }).specific, 'get_weather');
  assert.throws(() => normalizeToolRequest({ tools: [weather], tool_choice: { type: 'function', function: { name: 'nope' } } }));
  assert.throws(() => normalizeToolRequest({ tools: [{ type: 'function', function: { name: 'bad name!' } }] }));
  assert.equal(normalizeToolRequest({ functions: [{ name: 'f', parameters: {} }], function_call: 'auto' }).tools[0].name, 'f');

  // clean object, fenced JSON, <tool_call> wrapper and stringified arguments
  const call = parseToolOutput('{"tool_calls":[{"name":"get_weather","arguments":{"city":"Paris"}}]}', req);
  assert.equal(call.length, 1);
  assert.equal(call[0].type, 'function');
  assert.match(call[0].id, /^call_[0-9a-f]{24}$/);
  assert.equal(call[0].function.name, 'get_weather');
  assert.equal(call[0].function.arguments, '{"city":"Paris"}');
  assert.equal(parseToolOutput('```json\n{"name":"get_weather","arguments":"{\\"city\\":\\"Tokyo\\"}"}\n```', req)[0].function.arguments, '{"city":"Tokyo"}');
  assert.equal(parseToolOutput('<tool_call>{"tool_calls":[{"name":"get_weather","arguments":{"city":"Oslo"}}]}</tool_call>', req)[0].function.name, 'get_weather');
  // plain prose, malformed JSON, unknown tools and tool_choice:none are never treated as calls
  assert.equal(parseToolOutput('I will check the weather for you.', req), null);
  assert.equal(parseToolOutput('{"tool_calls":[{"name":"get_weather","arguments":', req), null);
  assert.equal(parseToolOutput('{"tool_calls":[{"name":"delete_everything","arguments":{}}]}', req), null);
  assert.equal(parseToolOutput('{"tool_calls":[{"name":"get_weather","arguments":{}}]}', normalizeToolRequest({ tools: [weather], tool_choice: 'none' })), null);

  const history = [
    { role: 'user', content: 'Weather in Paris?' },
    { role: 'assistant', content: null, tool_calls: call },
    { role: 'tool', tool_call_id: call[0].id, content: '{"temp_c":21,"sky":"clear"}' },
  ];
  assert.equal(hasToolHistory(history), true);
  const prompt = buildToolPrompt(history, req);
  assert.ok(prompt.includes('get_weather') && prompt.includes('tool_calls') && prompt.includes('"temp_c":21'));
  assert.ok(prompt.includes('[工具结果 get_weather]'));
  const requiredPrompt = buildToolPrompt([{ role: 'user', content: 'hi' }], normalizeToolRequest({ tools: [weather], tool_choice: 'required' }));
  assert.ok(requiredPrompt.includes('必须至少调用一个工具'));
}

// 6. Authenticated SOCKS5 proxy transport (Bun/Magpie fetch.proxy injection; fail closed on Node).
{
  const raw = 'socks5://alice:p%40ss%3Aword@proxy.example:1080';
  const norm = normalizeProxyUrl(raw);
  assert.ok(norm.startsWith('socks5://alice:p%40ss%3Aword@proxy.example:1080'));
  assert.deepEqual(describeProxy(raw), { protocol: 'socks5:', host: 'proxy.example', port: '1080', username: 'alice', hasPassword: true });
  assert.throws(() => normalizeProxyUrl('ftp://x'));
  let seen = null;
  const fake = async (url, init) => { seen = { url, init }; return new Response('ok'); };
  const plain = makeFetch({ baseFetch: fake, runtime: {} });
  await plain('https://api.example/x', { method: 'GET' });
  assert.equal('proxy' in seen.init, false);
  const bunFetch = makeFetch({ proxyUrl: raw, baseFetch: fake, runtime: { Bun: {} } });
  const init = { method: 'POST', body: 'x' };
  await bunFetch('https://api.example/x', init);
  assert.equal(seen.init.proxy, norm);
  assert.equal(init.proxy, undefined); // caller init is not mutated
  const nodeFetch = makeFetch({ proxyUrl: raw, baseFetch: fake, runtime: {} });
  await assert.rejects(() => nodeFetch('https://api.example/x'), /needs the Bun runtime/);
}

console.log('selftest: all checks passed');
