'use strict';
// Two-factor authentication (app/totp.js): codes as authenticator apps make
// them (RFC 6238 test values), replays refused, backup codes used once.
const test = require('node:test'); const assert = require('node:assert');
const totp = require('../app/totp');

const RFC = totp.base32(Buffer.from('12345678901234567890')); // the RFC's SHA-1 key
test('makes the RFC 6238 codes', () => {
  assert.strictEqual(RFC, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  for (const [t, c] of [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']]) {
    assert.strictEqual(totp.code(RFC, Math.floor(t / 30)), c, `t=${t}`);
  }
  assert.deepStrictEqual(totp.unbase32(totp.base32(Buffer.from([1, 2, 3, 250]))), Buffer.from([1, 2, 3, 250]));
});

test('accepts the current code and one step of clock difference, once', () => {
  const s = totp.newSecret(); const now = 1_800_000_000_000; const t = totp.stepAt(now);
  assert.strictEqual(totp.verify(s, totp.code(s, t), { now }), t);
  assert.strictEqual(totp.verify(s, `${totp.code(s, t - 1).slice(0, 3)} ${totp.code(s, t - 1).slice(3)}`, { now }), t - 1);
  assert.strictEqual(totp.verify(s, totp.code(s, t + 1), { now }), t + 1);
  assert.strictEqual(totp.verify(s, totp.code(s, t - 2), { now }), 0);
  assert.strictEqual(totp.verify(s, totp.code(s, t), { now, lastUsed: t }), -1, 'replay refused');
  assert.strictEqual(totp.verify(s, '12345', { now }), 0);
  assert.strictEqual(totp.verify(null, '123456', { now }), 0);
  assert.match(totp.uri(s, 'Office PC (123456789)'), /^otpauth:\/\/totp\/BeamDesk%3AOffice%20PC%20\(123456789\)\?secret=[A-Z2-7]{32}&issuer=BeamDesk/);
});

test('backup codes work once each and only their hashes are kept', () => {
  const { codes, hashes } = totp.newBackupCodes();
  assert.strictEqual(codes.length, 8); assert.match(codes[0], /^[a-z2-9]{4}-[a-z2-9]{4}$/);
  assert.ok(!hashes.some((h) => codes.includes(h)));
  assert.strictEqual(totp.matchBackup(hashes, codes[3].toUpperCase().replace('-', ' ')), 3);
  assert.strictEqual(totp.matchBackup(hashes.filter((_, i) => i !== 3), codes[3]), -1);
  assert.strictEqual(totp.matchBackup(hashes, 'aaaa-aaaa'), -1);
});
