// Password check between viewer and host, over the already-encrypted channel.
//
// The password itself is never sent, to the peer or to the server. Both sides
// prove they know it with an HMAC that also covers both DTLS certificate
// fingerprints. If a malicious server puts itself in the middle, the two sides
// see different fingerprints and the proof fails.
import { scryptAsync } from '/vendor/noble/scrypt.js';
import { hmac } from '/vendor/noble/hmac.js';
import { sha256 } from '/vendor/noble/sha2.js';

const enc = new TextEncoder();
export const toHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const fromHex = (h) => Uint8Array.from(String(h).match(/[0-9a-f]{2}/gi) || [], (x) => parseInt(x, 16));
export const randomHex = (n) => toHex(crypto.getRandomValues(new Uint8Array(n)));

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o, 1/l/i
export function randomPassword(len = 8) {
  let out = '';
  while (out.length < len) {
    const b = crypto.getRandomValues(new Uint8Array(1))[0];
    if (b < 248) out += ALPHABET[b % 31]; // 248 = 8 * 31, keeps it unbiased
  }
  return out;
}

export const deriveKey = (password, saltHex) =>
  scryptAsync(enc.encode(password.normalize('NFKC')), fromHex(saltHex), { N: 2 ** 15, r: 8, p: 1, dkLen: 32 });

export function fingerprints(sdp) {
  const found = [...sdp.matchAll(/^a=fingerprint:(\S+) (\S+)/gm)].map((m) => `${m[1].toLowerCase()} ${m[2].toUpperCase()}`);
  if (!found.length) throw new Error('No DTLS fingerprint in session description');
  return [...new Set(found)].sort().join(',');
}

export function proof(key, role, { nonceH, nonceV, fpH, fpV }) {
  return toHex(hmac(sha256, key, enc.encode(['beamdesk-v1', role, nonceH, nonceV, fpH, fpV].join('|'))));
}

export function sameProof(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Blocks password guessing: after 5 misses, lock for 1 min, doubling up to 1 h. */
export class Lockout {
  constructor(now = () => Date.now()) { this.now = now; this.fails = 0; this.until = 0; }
  remaining() { return Math.max(0, this.until - this.now()); }
  fail() {
    this.fails++;
    if (this.fails >= 5) this.until = this.now() + Math.min(3600_000, 60_000 * 2 ** (this.fails - 5));
  }
  success() { this.fails = 0; this.until = 0; }
}
