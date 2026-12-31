// Outbound transport selection for IMYAI requests.
// Magpie runs plugins inside Bun. Bun's fetch accepts a per-request `proxy` URL, including
// authenticated SOCKS5: socks5://user:password@host:port (also socks5h, http, https).
// Credentials may contain URL-encoded characters, e.g. p@ss -> p%40ss.

export function normalizeProxyUrl(raw) {
  if (!raw) return '';
  let u;
  try { u = new URL(String(raw).trim()); } catch { throw new Error('invalid proxy URL'); }
  const allowed = new Set(['socks5:', 'socks5h:', 'socks:', 'http:', 'https:']);
  if (!allowed.has(u.protocol)) throw new Error(`unsupported proxy protocol ${u.protocol}; use socks5://user:password@host:port`);
  if (!u.hostname) throw new Error('proxy URL has no host');
  if (!u.port) u.port = u.protocol.startsWith('socks') ? '1080' : u.protocol === 'https:' ? '443' : '8080';
  u.hash = '';
  return u.toString();
}

/**
 * Returns a fetch-compatible function. Without a proxy it is the given fetch untouched.
 * With a proxy on Bun it injects `proxy`; on plain Node it fails closed with a clear error
 * instead of silently leaking a direct request outside the proxy.
 */
export function makeFetch({ proxyUrl = '', baseFetch = globalThis.fetch, runtime = globalThis } = {}) {
  if (!proxyUrl) return (...args) => baseFetch(...args);
  const proxy = normalizeProxyUrl(proxyUrl);
  const isBun = typeof runtime.Bun !== 'undefined' || /bun/i.test(String(runtime.process?.versions?.bun || ''));
  if (!isBun) {
    return async () => { throw new Error('IMYAI_SOCKS_PROXY is set, but authenticated SOCKS5 transport needs the Bun runtime that Magpie uses for plugins. Run the adapter inside Magpie/Bun or unset the proxy.'); };
  }
  return (input, init = {}) => baseFetch(input, { ...init, proxy });
}

/** Mask credentials for logs/errors. */
export function redactProxy(raw) {
  try { const u = new URL(String(raw)); if (u.password) u.password = '***'; if (u.username) u.username = u.username; return u.toString(); } catch { return '<invalid>'; }
}

/** Parse common socks5://user:pass@host:port forms for diagnostics (never logs the password). */
export function describeProxy(raw) {
  try {
    const u = new URL(String(raw));
    return { protocol: u.protocol, host: u.hostname, port: u.port || '1080', username: decodeURIComponent(u.username || ''), hasPassword: !!u.password };
  } catch { return null; }
}
