'use strict';
const test = require('node:test'); const assert = require('node:assert');
const ui = (f) => import('./hooks.mjs').then(() => import(`../app/ui/${f}`));

test('a correct password proves itself; another password or certificate does not', async () => {
  const a = await ui('shared/auth.js');
  const salt = a.randomHex(16); const key = await a.deriveKey('secret pass', salt);
  const ctx = { nonceH: 'h', nonceV: 'v', fpH: 'A', fpV: 'B' };
  assert.ok(a.sameProof(a.proof(key, 'viewer', ctx), a.proof(await a.deriveKey('secret pass', salt), 'viewer', ctx)));
  assert.ok(!a.sameProof(a.proof(key, 'viewer', ctx), a.proof(await a.deriveKey('secret Pass', salt), 'viewer', ctx)));
  assert.ok(!a.sameProof(a.proof(key, 'viewer', ctx), a.proof(key, 'viewer', { ...ctx, fpH: 'attacker' })));
  assert.ok(!a.sameProof(a.proof(key, 'viewer', ctx), a.proof(key, 'host', ctx)), 'a proof cannot be reflected');
  assert.ok(!a.sameProof(undefined, a.proof(key, 'viewer', ctx)));
});
test('lockout starts after 5 misses, doubles, and ends', async () => {
  const { Lockout } = await ui('shared/auth.js'); let now = 0; const l = new Lockout(() => now);
  for (let i = 0; i < 4; i++) l.fail();
  assert.equal(l.remaining(), 0); l.fail(); assert.equal(l.remaining(), 60_000);
  now = 60_000; assert.equal(l.remaining(), 0); l.fail(); assert.equal(l.remaining(), 120_000);
  l.success(); assert.equal(l.remaining(), 0);
});
test('one-time passwords are random and unambiguous', async () => {
  const { randomPassword } = await ui('shared/auth.js'); const s = new Set(Array.from({ length: 500 }, () => randomPassword()));
  assert.equal(s.size, 500); for (const p of s) assert.match(p, /^[a-hjkmnp-z2-9]{8}$/);
});
test('server addresses', async () => {
  const { serverUrl: u } = await ui('shared/signaling.js');
  assert.equal(u('192.168.1.5'), 'ws://192.168.1.5:8420/ws'); assert.equal(u('localhost:99'), 'ws://localhost:99/ws');
  assert.equal(u('desk.example.com'), 'wss://desk.example.com/ws'); assert.equal(u('https://desk.example.com/'), 'wss://desk.example.com/ws');
  assert.equal(u('http://1.2.3.4:8420'), 'ws://1.2.3.4:8420/ws'); assert.equal(u(''), '');
});
test('long clipboard text survives being sent in parts', async () => {
  const { sendClipboard, ClipboardAssembler } = await ui('shared/rtc.js'); const text = 'añ😀'.repeat(30_000); const sent = [];
  assert.ok(sendClipboard({ readyState: 'open', send: (m) => sent.push(JSON.parse(m)) }, text));
  const c = new ClipboardAssembler(); assert.equal(sent.map((m) => c.add(m)).at(-1), text);
});
test('capacity grows on a clear line, backs off on delay and loss, ignores jitter', async () => {
  const { Capacity } = await ui('broadcast.js'); const run = (c, n, o) => { for (let i = 0; i < n; i++) { for (const r of o.rtt) c.addRtt(r); c.update({ sent: c.rate * 0.9, loss: 0, queued: 1, ...o }); } return c.rate; };
  const c = new Capacity(10e6, 60e6); assert.ok(run(c, 14, { rtt: [20, 22] }) > 50e6);
  assert.ok(run(c, 4, { rtt: [20, 300] }) > 50e6, 'one late reply is only jitter');
  const before = c.rate; assert.ok(run(c, 1, { rtt: [150, 160] }) < before * 0.8); const b2 = c.rate; run(c, 8, { rtt: [20], loss: 0.2 }); assert.ok(c.rate < b2 * 0.7);
  const idle = new Capacity(10e6); for (let i = 0; i < 20; i++) { idle.addRtt(20); idle.update({ sent: 1e5, loss: 0, queued: 0 }); } assert.equal(idle.rate, 10e6, 'an idle screen proves nothing');
});
test('capacity rises for a starved encoder, but stays below the rate that overfilled the line', async () => {
  const { Capacity } = await ui('broadcast.js'); const tick = (c, o = {}) => { c.addRtt(o.rtt ?? 20); return c.update({ sent: 2e6, loss: 0, queued: 0, starved: true, ...o }); };
  const c = new Capacity(10e6, 60e6); for (let i = 0; i < 8; i++) tick(c);
  assert.ok(c.rate > 25e6, 'a starved encoder that skips frames still gets more');
  tick(c, { rtt: 120, sent: 20e6 }); const cut = c.ceiling; for (let i = 0; i < 12; i++) tick(c);
  assert.ok(c.rate < cut * 0.95, 'need alone never refills the line that just overflowed');
});
test('file pacer slows down when the round trip grows', async () => {
  const { Pacer } = await ui('shared/transfer.js'); let t = 0; const p = new Pacer(() => t); const go = (rtt, n) => { for (let i = 0; i < n; i++) { t += 250; p.sample(rtt); } return p.rate; };
  const fast = go(5, 10); assert.ok(fast > 10e6); assert.ok(go(80, 4) < fast / 4);
});
