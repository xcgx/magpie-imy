// RFC 9180 HPKE Base mode, single-shot Seal only.
// Cipher suite used by IMYAI: DHKEM(X25519, HKDF-SHA256) / HKDF-SHA256 / AES-128-GCM.
// Zero dependencies: node:crypto.
import crypto from 'node:crypto';

const KEM_ID = 0x0020; // DHKEM(X25519, HKDF-SHA256)
const KDF_ID = 0x0001; // HKDF-SHA256
const AEAD_ID = 0x0001; // AES-128-GCM
const MODE_BASE = 0x00;
const HASH_LEN = 32;
const NK = 16;
const NN = 12;
const VERSION_LABEL = Buffer.from('HPKE-v1');
// SubjectPublicKeyInfo prefix for a raw 32-byte X25519 public key.
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

const u16 = (n) => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n, 0);
  return b;
};

const kemSuiteId = Buffer.concat([Buffer.from('KEM'), u16(KEM_ID)]);
const hpkeSuiteId = Buffer.concat([
  Buffer.from('HPKE'), u16(KEM_ID), u16(KDF_ID), u16(AEAD_ID),
]);

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

// RFC 5869 HKDF-Extract. An empty salt means HashLen zero bytes.
export function hkdfExtract(salt, ikm) {
  const s = salt && salt.length ? salt : Buffer.alloc(HASH_LEN);
  return hmac(s, ikm);
}

// RFC 5869 HKDF-Expand.
export function hkdfExpand(prk, info, length) {
  if (length > 255 * HASH_LEN) throw new RangeError('HKDF-Expand length too large');
  const out = [];
  let t = Buffer.alloc(0);
  for (let i = 1, produced = 0; produced < length; i++) {
    t = hmac(prk, Buffer.concat([t, info, Buffer.from([i])]));
    out.push(t);
    produced += t.length;
  }
  return Buffer.concat(out).subarray(0, length);
}

function labeledExtract(salt, suiteId, label, ikm) {
  const labeledIkm = Buffer.concat([VERSION_LABEL, suiteId, Buffer.from(label), ikm]);
  return hkdfExtract(salt, labeledIkm);
}

function labeledExpand(prk, suiteId, label, info, length) {
  const labeledInfo = Buffer.concat([
    u16(length), VERSION_LABEL, suiteId, Buffer.from(label), info,
  ]);
  return hkdfExpand(prk, labeledInfo, length);
}

// DHKEM.ExtractAndExpand (§4.1) for X25519.
function dhkemExtractAndExpand(dh, kemContext) {
  const eaePrk = labeledExtract(Buffer.alloc(0), kemSuiteId, 'eae_prk', dh);
  return labeledExpand(eaePrk, kemSuiteId, 'shared_secret', kemContext, HASH_LEN);
}

// KeySchedule_base_mode (§5.1). psk and psk_id are empty in Base mode.
function keyScheduleBase(sharedSecret, info) {
  const empty = Buffer.alloc(0);
  const pskIdHash = labeledExtract(empty, hpkeSuiteId, 'psk_id_hash', empty);
  const infoHash = labeledExtract(empty, hpkeSuiteId, 'info_hash', info);
  const ksContext = Buffer.concat([Buffer.from([MODE_BASE]), pskIdHash, infoHash]);
  const secret = labeledExtract(sharedSecret, hpkeSuiteId, 'secret', empty);
  const key = labeledExpand(secret, hpkeSuiteId, 'key', ksContext, NK);
  const baseNonce = labeledExpand(secret, hpkeSuiteId, 'base_nonce', ksContext, NN);
  const exporterSecret = labeledExpand(secret, hpkeSuiteId, 'exp', ksContext, HASH_LEN);
  return { key, baseNonce, exporterSecret };
}

function rawPublicKey(keyObject) {
  const der = keyObject.export({ format: 'der', type: 'spki' });
  if (der.length !== X25519_SPKI_PREFIX.length + 32) throw new Error('unexpected X25519 SPKI length');
  return der.subarray(X25519_SPKI_PREFIX.length);
}

function importRawX25519PublicKey(raw) {
  if (raw.length !== 32) throw new Error('X25519 public key must be 32 bytes');
  return crypto.createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki',
  });
}

function nonceForSequence(baseNonce, seq) {
  const nonce = Buffer.from(baseNonce);
  let s = BigInt(seq);
  for (let i = nonce.length - 1; i >= 0 && s > 0n; i--) {
    nonce[i] ^= Number(s & 0xffn);
    s >>= 8n;
  }
  return nonce;
}

/**
 * Single-shot HPKE Base-mode seal to a raw X25519 recipient public key.
 * @returns {{enc: Buffer, ciphertext: Buffer}} enc=32-byte ephemeral public key,
 *          ciphertext=AES-128-GCM ciphertext||16-byte tag.
 */
export function sealBase(recipientPublicKeyRaw, plaintext, aad = Buffer.alloc(0), info = Buffer.alloc(0)) {
  const recipient = recipientPublicKeyRaw instanceof crypto.KeyObject
    ? recipientPublicKeyRaw
    : importRawX25519PublicKey(recipientPublicKeyRaw);
  const recipientRaw = recipientPublicKeyRaw instanceof crypto.KeyObject
    ? rawPublicKey(recipientPublicKeyRaw)
    : recipientPublicKeyRaw;
  const eph = crypto.generateKeyPairSync('x25519');
  const enc = rawPublicKey(eph.publicKey);
  // X25519(skE, pkR). Node returns the 32-byte raw shared secret.
  const dh = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: recipient });
  const kemContext = Buffer.concat([enc, recipientRaw]);
  const sharedSecret = dhkemExtractAndExpand(dh, kemContext);
  const { key, baseNonce } = keyScheduleBase(sharedSecret, Buffer.from(info));
  const cipher = crypto.createCipheriv('aes-128-gcm', key, nonceForSequence(baseNonce, 0), { authTagLength: 16 });
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(Buffer.from(plaintext)), cipher.final()]);
  return { enc, ciphertext: Buffer.concat([body, cipher.getAuthTag()]) };
}

/**
 * Recipient-side Base-mode open. Only used by the self-test / debugging; the proxy
 * speaks to the server as a sender.
 */
export function openBase(recipientPrivateKey, enc, ciphertext, aad = Buffer.alloc(0), info = Buffer.alloc(0)) {
  const recipientRaw = rawPublicKey(crypto.createPublicKey(recipientPrivateKey));
  const epk = importRawX25519PublicKey(enc);
  const dh = crypto.diffieHellman({ privateKey: recipientPrivateKey, publicKey: epk });
  const sharedSecret = dhkemExtractAndExpand(dh, Buffer.concat([enc, recipientRaw]));
  const { key, baseNonce } = keyScheduleBase(sharedSecret, Buffer.from(info));
  const ct = ciphertext.subarray(0, ciphertext.length - 16);
  const tag = ciphertext.subarray(ciphertext.length - 16);
  const decipher = crypto.createDecipheriv('aes-128-gcm', key, nonceForSequence(baseNonce, 0), { authTagLength: 16 });
  decipher.setAuthTag(tag);
  decipher.setAAD(Buffer.from(aad));
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

export const HPKE_PARAMS = Object.freeze({ KEM_ID, KDF_ID, AEAD_ID, MODE_BASE });
