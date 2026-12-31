// Local usage ledger: per-request token + point accounting from upstream `completed` events.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export class UsageLedger {
  constructor(file = process.env.IMYAI_USAGE_LOG || path.join(ROOT, 'data', 'usage.jsonl')) {
    this.file = file;
    this.rows = [];
    this.load();
  }

  load() {
    try {
      for (const line of fs.readFileSync(this.file, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try { this.rows.push(JSON.parse(line)); } catch { /* skip a torn line */ }
      }
    } catch (e) { if (e.code !== 'ENOENT') console.error('[usage] load:', e.message); }
  }

  record(entry) {
    const row = { ts: new Date().toISOString(), ...entry };
    this.rows.push(row);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.appendFileSync(this.file, `${JSON.stringify(row)}\n`);
    } catch (e) { console.error('[usage] append:', e.message); }
    return row;
  }

  summary(limit = 50) {
    const blank = () => ({ requests: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, reasoning_tokens: 0, cached_tokens: 0, deduct_points: 0 });
    const totals = blank();
    const byModel = {};
    for (const r of this.rows) {
      const add = (bucket) => {
        bucket.requests += 1;
        for (const k of ['prompt_tokens', 'completion_tokens', 'total_tokens', 'reasoning_tokens', 'cached_tokens', 'deduct_points']) bucket[k] += Number(r[k] || 0);
      };
      add(totals);
      const name = String(r.model || 'unknown');
      byModel[name] ||= blank();
      add(byModel[name]);
    }
    const n = Math.max(0, Math.min(Number(limit) || 0, 500));
    return { object: 'usage', totals, by_model: byModel, recent: n ? this.rows.slice(-n).reverse() : [] };
  }
}
