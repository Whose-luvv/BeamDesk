'use strict';
// Windows with the BeamDesk service: the link between the SYSTEM host and the
// signed-in person's window (app/link.js), and the window's view of the host
// (app/ui/remote-host.js). Both run anywhere, so they are tested here.
const test = require('node:test'); const assert = require('node:assert');
const { WebSocket } = require('ws');
const link = require('../app/link');

async function pair(t, hostHandlers = {}, faceHandlers = {}, info = {}) {
  const secret = link.newSecret(); let host = null; let got = null;
  const srv = await link.serve({ secret, handlers: hostHandlers, onPeer: (p, i) => { host = p; got = i; } });
  t.after(() => srv.close());
  const face = await link.connect({ port: srv.port, secret, info, handlers: faceHandlers });
  t.after(() => face.close());
  for (let i = 0; i < 50 && !host; i++) await new Promise((r) => setTimeout(r, 10));
  return { srv, secret, host, face, info: got };
}

test('only a window with the secret gets in, and hands over its ID', async (t) => {
  const { srv, info } = await pair(t, {}, {}, { identity: { deviceId: '123456789', token: 't'.repeat(64) } });
  assert.equal(info.identity.deviceId, '123456789');
  await assert.rejects(link.connect({ port: srv.port, secret: 'x'.repeat(64) }), /refused/);
  await assert.rejects(link.connect({ port: srv.port, secret: 'short' }), /refused/);
  // Silence is not a way in either: the host hangs up.
  const ws = new WebSocket(`ws://127.0.0.1:${srv.port}`); await new Promise((r) => ws.on('open', r));
  ws.send('{"t":"call","id":1,"name":"config:get"}');
  const code = await new Promise((r) => ws.on('close', r)); assert.equal(code, 4001);
});

test('calls go both ways, with errors and file bytes intact', async (t) => {
  const bytes = new Uint8Array([0, 1, 2, 250, 255]);
  const { host, face } = await pair(t,
    { 'config:get': () => ({ deviceId: '1', allowFiles: true }), 'config:set': (p) => ({ ...p, saved: true }), boom: () => { throw new Error('nope'); } },
    { 'files:read': (h, o, n) => Buffer.from(bytes.slice(o, o + n)), 'files:write': (h, data) => data.length, 'clipboard:read': async () => 'copied' });
  assert.deepEqual(await face.call('config:get'), { deviceId: '1', allowFiles: true });
  assert.deepEqual(await face.call('config:set', { allowControl: false }), { allowControl: false, saved: true });
  await assert.rejects(face.call('boom'), /nope/);
  await assert.rejects(face.call('missing'), /Unknown call missing/);
  const read = await host.call('files:read', 7, 1, 3);
  assert.ok(read instanceof Uint8Array); assert.deepEqual([...read], [1, 2, 250]);
  assert.equal(await host.call('files:write', 7, new Uint8Array(70000).fill(9)), 70000);
  assert.equal(await host.call('clipboard:read'), 'copied');
  const events = []; face.on('event', (n, d) => events.push([n, d]));
  host.event('state', { password: 'abc', sessions: [] });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(events, [['state', { password: 'abc', sessions: [] }]]);
});

test('a new window replaces the old one; calls to a closed window fail at once', async (t) => {
  const { srv, secret, face, host } = await pair(t, {}, { 'clipboard:read': () => 'old' });
  const closed = new Promise((r) => face.once('close', r));
  let second = null;
  const face2 = await link.connect({ port: srv.port, secret, handlers: { 'clipboard:read': () => 'new' } });
  t.after(() => face2.close());
  await closed;
  for (let i = 0; i < 50 && srv.peer() === host; i++) await new Promise((r) => setTimeout(r, 10));
  second = srv.peer();
  assert.notEqual(second, host);
  assert.equal(await second.call('clipboard:read'), 'new');
  await assert.rejects(host.call('clipboard:read'), /not running/);
});

test('the window shows the host\'s password, sessions and questions, and sends orders back', async () => {
  await import('./hooks.mjs');
  let push = null; const sent = [];
  globalThis.window.native = { onRemote: (fn) => { push = fn; }, remoteState: async () => ({ linkDown: true }), remoteCommand: async (c) => { sent.push(c); } };
  const { RemoteHost } = await import('../app/ui/remote-host.js');
  const h = new RemoteHost(); await h.init();
  const seen = []; for (const e of ['password', 'change', 'approve']) h.addEventListener(e, (ev) => seen.push(e === 'approve' ? `approve ${ev.detail.name}` : e));
  push({ online: true, password: 'pw123456', sessions: [{ sid: 'a', name: 'Lav', since: 5, chat: [{ me: false, text: 'hi' }] }], asking: [{ sid: 'b', name: 'Guest' }] });
  assert.deepEqual(seen, ['password', 'approve Guest', 'change']);
  assert.equal(h.password, 'pw123456');
  const s = h.sessions.get('a'); assert.equal(s.name, 'Lav'); assert.equal(s.chat[0].text, 'hi'); assert.equal(s.offerFile, null);
  s.say('hello'); s.close('bye'); h.newPassword();
  const q = [...h.asked.values()][0]; q.answer(true);
  // The same session object stays, so its card on screen stays too.
  push({ online: true, password: 'pw123456', sessions: [{ sid: 'a', name: 'Lav', since: 5, chat: [] }], asking: [] });
  assert.equal(h.sessions.get('a'), s); assert.equal(q.closed, true);
  push({ online: true, password: 'pw123456', sessions: [], asking: [] }); assert.equal(h.sessions.size, 0);
  assert.deepEqual(sent, [{ op: 'say', sid: 'a', text: 'hello' }, { op: 'close', sid: 'a', reason: 'bye' }, { op: 'newPassword' }, { op: 'answer', sid: 'b', yes: true }]);
});
