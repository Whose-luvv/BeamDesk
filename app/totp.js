'use strict';
// Two-factor authentication: the 6-digit codes of authenticator apps (TOTP,
// RFC 6238: HMAC-SHA1, 30-second steps), and one-use backup codes. The phone
// makes its codes offline from the secret it scanned plus the time; this
// computer checks them the same way, with its own clock.
const crypto = require('node:crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP = 30;

function base32(buf) {
  let bits = 0; let value = 0; let out = '';
  for (const b of buf) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
function unbase32(text) {
  const clean = String(text).toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0; let value = 0; const out = [];
  for (const ch of clean) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) throw new Error('Not a base32 secret');
    value = (value << 5) | v; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

/** A new secret: 160 random bits, base32 as authenticator apps take it. */
const newSecret = () => base32(crypto.randomBytes(20));

/** The 6-digit code for time step `counter`. */
function code(secret, counter) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
const stepAt = (ms) => Math.floor(ms / 1000 / STEP);

/** Checks a code, allowing one step of clock difference either way. A code
 *  (step) already used is refused, so nobody can replay one seen in use.
 *  Returns the step it matched, -1 for a code already used, or 0. */
function verify(secret, input, { now = Date.now(), lastUsed = 0 } = {}) {
  const c = String(input || '').replace(/\D/g, '');
  if (!secret || c.length !== 6) return 0;
  const t = stepAt(now); let used = false;
  for (const s of [t, t - 1, t + 1]) {
    if (!crypto.timingSafeEqual(Buffer.from(code(secret, s)), Buffer.from(c))) continue;
    if (s > lastUsed) return s;
    used = true;
  }
  return used ? -1 : 0;
}

/** otpauth:// address for the QR code. */
function uri(secret, account) {
  const label = encodeURIComponent(`BeamDesk:${String(account || 'BeamDesk').replace(/:/g, ' ')}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=BeamDesk&algorithm=SHA1&digits=6&period=${STEP}`;
}

// --- backup codes: 8 of them, each used once; only their hashes are kept ---
const hash = (c) => crypto.createHash('sha256').update(`beamdesk-backup:${String(c).toLowerCase().replace(/[^a-z0-9]/g, '')}`).digest('hex');
function newBackupCodes(n = 8) {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o, 1/l/i
  const one = () => Array.from(crypto.randomBytes(8), (b) => chars[b % chars.length]).join('').replace(/^(.{4})/, '$1-');
  const codes = Array.from({ length: n }, one);
  return { codes, hashes: codes.map(hash) };
}
/** The index of a matching unused backup code, or -1. */
function matchBackup(hashes, input) {
  const h = hash(input);
  return (hashes || []).findIndex((x) => x.length === h.length && crypto.timingSafeEqual(Buffer.from(x), Buffer.from(h)));
}

module.exports = { newSecret, code, verify, uri, newBackupCodes, matchBackup, base32, unbase32, stepAt, STEP };
