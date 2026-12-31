#!/usr/bin/env node
// Tiny command-line client for smoke-testing the reverse-engineered IMYAI API.
// Usage:
//   node src/cli.mjs models
//   node src/cli.mjs chat "你好" [--model 265] [--group-id 123] [--keep-group]
import { fileURLToPath } from 'node:url';
import { ImyaiClient, sendChat } from './imyaigc.mjs';

try { process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url))); } catch (e) { if (e?.code !== 'ENOENT') console.warn('[env]', e.message); }

const args = process.argv.slice(2);
const cmd = args[0] || 'help';
const opt = (name, fallback = null) => { const i = args.indexOf(`--${name}`); return i !== -1 && i + 1 < args.length ? args[i + 1] : fallback; };
const flag = (name) => args.includes(`--${name}`);

const client = new ImyaiClient({ token: process.env.IMYAI_TOKEN, model: process.env.IMYAI_MODEL || '265', debug: flag('debug') });

if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
  console.log('Usage:\n  node src/cli.mjs models\n  node src/cli.mjs signin\n  node src/cli.mjs chat "prompt" [--model 265] [--group-id ID] [--keep-group] [--raw]');
  process.exit(0);
} else if (cmd === 'models') {
  const models = await client.listModels({ refresh: true });
  const q = opt('search');
  for (const m of models) {
    if (q && !`${m.id} ${m.modelName} ${m.model}`.toLowerCase().includes(q.toLowerCase())) continue;
    console.log(`${String(m.id).padStart(4)}  ${String(m.modelName).replace(/[⭐🧠🔥✨📁]+/gu, '').trim().padEnd(34)} ${String(m.model || '').padEnd(34)} cost=${m.deduct} type=${m.deductType}`);
  }
} else if (cmd === 'signin') {
  try {
    const r = await client.signIn({ autoCaptcha: !flag('no-captcha') });
    console.log(JSON.stringify(r));
  } catch (e) { console.error('signin failed:', e.message); process.exitCode = 1; }
} else if (cmd === 'chat') {
  const prompt = args[1];
  if (!prompt || prompt.startsWith('--')) { console.error('missing prompt'); process.exit(2); }
  let groupId = opt('group-id') ? Number(opt('group-id')) : null;
  const temp = groupId == null;
  if (temp) {
    const g = await client.createGroup({ isTemp: 1 });
    groupId = Number(g.id);
    console.error(`[cli] created temp group ${groupId}`);
  }
  try {
    const r = await sendChat(client, prompt, {
      model: opt('model', client.defaultModel), groupId,
      onEvent: ({ event, data }) => {
        if (event === 'delta') { if (data.deltaReasoning) process.stderr.write(data.deltaReasoning); if (data.deltaText) process.stdout.write(data.deltaText); }
        else if (flag('raw')) console.error(`\n[event ${event}] ${JSON.stringify(data).slice(0, 300)}`);
      },
    });
    process.stdout.write('\n');
    if (flag('raw')) { const { rawCompleted, ...rest } = r; console.error(JSON.stringify(rest, null, 2)); }
    else console.error(`\n[cli] model=${r.upstreamModel} usage=${JSON.stringify(r.usage)} points=${r.deductPoints}`);
  } finally {
    if (temp && !flag('keep-group')) {
      try { await client.deleteGroup(groupId); console.error(`[cli] deleted temp group ${groupId}`); } catch (e) { console.error(`[cli] cleanup failed: ${e.message}`); }
    }
  }
} else {
  console.error(`unknown command ${cmd}`);
  process.exit(2);
}
