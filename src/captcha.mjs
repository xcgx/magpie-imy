// IMYAI blockPuzzle slider solver (pure JS + node:zlib).
// Captcha flow (reverse-engineered from web bundle):
//   POST /api/captcha/get   {captchaType:"blockPuzzle"} (HPKE encrypted like other writes)
//     -> {token,bgImage,puzzleImage,puzzleY,pieceSize,width}
//   POST /api/captcha/check {token,x} (HPKE encrypted)
//     -> {verified:true,verificationToken}
//   POST /api/chatgpt/chat-process {...payload, captchaVerification: verificationToken}
// The background's gap is the original piece texture darkened by ~0.66; the returned piece is the
// original texture. Fit bgPatch ~= k * piece over opaque piece pixels and prefer k near 0.66.
import zlib from 'node:zlib';

function paeth(a, b, c) {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Minimal PNG decoder for the captcha images (8-bit RGB/RGBA, non-interlaced). */
export function decodePng(buffer) {
  if (!buffer || buffer.length < 8 || buffer.readUInt32BE(0) !== 0x89504e47) throw new Error('captcha image is not PNG');
  let pos = 8, width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat = [];
  while (pos + 8 <= buffer.length) {
    const len = buffer.readUInt32BE(pos); const type = buffer.toString('latin1', pos + 4, pos + 8); const data = buffer.subarray(pos + 8, pos + 8 + len); pos += 12 + len;
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); bitDepth = data[8]; colorType = data[9]; interlace = data[12]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 6 && colorType !== 2)) throw new Error(`unsupported captcha PNG (depth ${bitDepth}, color ${colorType}, interlace ${interlace})`);
  const channels = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(width * height * 4);
  let prev = Buffer.alloc(stride);
  let rp = 0;
  for (let y = 0; y < height; y++) {
    const ft = raw[rp++];
    const cur = Buffer.alloc(stride);
    for (let i = 0; i < stride; i++) {
      const x = raw[rp++];
      const a = i >= channels ? cur[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      cur[i] = ft === 0 ? x : ft === 1 ? (x + a) & 255 : ft === 2 ? (x + b) & 255 : ft === 3 ? (x + ((a + b) >> 1)) & 255 : (x + paeth(a, b, c)) & 255;
    }
    for (let px = 0; px < width; px++) {
      const o = (y * width + px) * 4, s = px * channels;
      out[o] = cur[s]; out[o + 1] = cur[s + 1]; out[o + 2] = cur[s + 2]; out[o + 3] = channels === 4 ? cur[s + 3] : 255;
    }
    prev = cur;
  }
  return { width, height, data: out };
}

/** Locate the darkened gap's left x coordinate in original image pixels. */
export function findGapX(bg, piece, puzzleY, targetK = 0.66) {
  const pw = piece.width, ph = piece.height;
  const mask = [];
  for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
    const o = (y * pw + x) * 4;
    if (piece.data[o + 3] < 250) continue;
    const lum = (piece.data[o] + piece.data[o + 1] + piece.data[o + 2]) / 3;
    if (lum < 8) continue;
    mask.push([x, y, o]);
  }
  if (mask.length < 50) throw new Error('captcha piece has too few opaque pixels');
  let best = null;
  for (let cx = 0; cx <= bg.width - pw; cx++) {
    let aa = 0, ab = 0, bb = 0, sumB = 0, n = 0;
    for (const [x, y, po] of mask) {
      const bo = ((puzzleY + y) * bg.width + (cx + x)) * 4;
      for (let c = 0; c < 3; c++) {
        const a = piece.data[po + c], b = bg.data[bo + c];
        aa += a * a; ab += a * b; bb += b * b; sumB += b; n++;
      }
    }
    if (!aa) continue;
    const k = ab / aa;
    // residual of bg ≈ k*piece, normalized by mean background channel
    const mse = Math.max(0, bb - 2 * k * ab + k * k * aa) / n;
    const relErr = Math.sqrt(mse) / Math.max(1, sumB / n);
    const score = relErr + Math.abs(k - targetK) * 0.6 + (k < 0.25 || k > 0.9 ? 1 : 0);
    if (!best || score < best.score) best = { x: cx, k, relErr, score };
  }
  if (!best) throw new Error('captcha gap not found');
  return best;
}

/**
 * Fetch + solve + check a blockPuzzle captcha using an ImyaiClient (HPKE encrypted POSTs).
 * Returns {verificationToken, x, token, score}.
 */
export async function solveBlockPuzzle(client, { attempts = 4, log = () => {} } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const j = await client._jsonEncrypted('/captcha/get', { captchaType: 'blockPuzzle' });
      const d = j.data || j;
      if (!d?.token || !d.bgImage || !d.puzzleImage) throw new Error('captcha/get returned no puzzle');
      const bg = decodePng(Buffer.from(d.bgImage, 'base64'));
      const piece = decodePng(Buffer.from(d.puzzleImage, 'base64'));
      const best = findGapX(bg, piece, Number(d.puzzleY) || 0);
      log(`captcha try ${attempt}: x=${best.x} k=${best.k.toFixed(3)} relErr=${best.relErr.toFixed(3)}`);
      const chk = await client._jsonEncrypted('/captcha/check', { token: d.token, x: best.x });
      if (chk?.data?.verified && chk.data.verificationToken) {
        return { verificationToken: chk.data.verificationToken, x: best.x, token: d.token, score: best };
      }
      lastErr = new Error('captcha/check rejected the solved position');
    } catch (e) { lastErr = e; log(`captcha try ${attempt} failed: ${e.message}`); }
  }
  throw lastErr || new Error('captcha solving failed');
}
