'use strict';
const test = require('node:test'); const assert = require('node:assert'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path'); const { WebSocket } = require('ws');
const { startServer, releaseFiles } = require('../server');

async function client(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`); const inbox = []; const waiting = [];
  ws.on('message', (d) => { const m = JSON.parse(d); const i = waiting.findIndex((w) => w.t === m.t); if (i >= 0) waiting.splice(i, 1)[0].r(m); else inbox.push(m); });
  await new Promise((r) => ws.on('open', r));
  return { ws, send: (m) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)), next: (t) => { const i = inbox.findIndex((m) => m.t === t); return i >= 0 ? Promise.resolve(inbox.splice(i, 1)[0]) : new Promise((r, j) => { waiting.push({ t, r }); setTimeout(() => j(new Error(`no ${t}`)), 2000).unref(); }); } };
}
const token = (c) => c.repeat(64);
async function setup(t, o) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bds-')); const s = await startServer({ port: 0, dataFile: path.join(dir, 'd.json'), downloadsDir: dir, ...o }); t.after(async () => { await s.close(); fs.rmSync(dir, { recursive: true }); }); return { ...s, dir }; }

test('an ID belongs to its token', async (t) => {
  const s = await setup(t); const a = await client(s.port); a.send({ t: 'register', token: token('a') }); const { id } = await a.next('registered'); assert.match(id, /^\d{9}$/);
  const thief = await client(s.port); thief.send({ t: 'register', id, token: token('b') }); assert.notEqual((await thief.next('registered')).id, id);
  const again = await client(s.port); again.send({ t: 'register', id, token: token('a') }); assert.equal((await again.next('registered')).id, id); await a.next('replaced');
});
test('signals reach only the two sides; resume needs the key; strangers are ignored', async (t) => {
  const s = await setup(t, { turnUrls: 'turn:x:3478', turnSecret: 's' }); const h = await client(s.port); h.send({ t: 'register', token: token('a') }); const { id } = await h.next('registered');
  const v = await client(s.port); v.send({ t: 'connect', to: id }); const ses = await v.next('session'); await h.next('incoming'); assert.ok(ses.ice.find((i) => i.credential && /^\d+:/.test(i.username)));
  v.send({ t: 'signal', sid: ses.sid, data: 1 }); assert.equal((await h.next('signal')).data, 1); h.send({ t: 'signal', sid: ses.sid, data: 2 }); assert.equal((await v.next('signal')).data, 2);
  const x = await client(s.port); x.send({ t: 'signal', sid: ses.sid, data: 'evil' }); x.send({ t: 'end', sid: ses.sid }); x.send({ t: 'resume', sid: ses.sid, key: 'guess' }); assert.equal((await x.next('error')).code, 'no-session');
  v.ws.terminate(); const v2 = await client(s.port); v2.send({ t: 'resume', sid: ses.sid, key: ses.key }); await v2.next('resumed'); v2.send({ t: 'signal', sid: ses.sid, data: 3 }); assert.equal((await h.next('signal')).data, 3);
  v2.send({ t: 'end', sid: ses.sid }); assert.equal((await h.next('ended')).reason, 'closed');
});
test('offline IDs, junk and floods', async (t) => {
  const s = await setup(t); const c = await client(s.port); c.send({ t: 'connect', to: '123456789' }); assert.equal((await c.next('error')).code, 'offline');
  for (const junk of ['{', '[]', 'null', '{"t":"__proto__"}', '{"t":"toString"}']) { c.send(junk); assert.equal((await c.next('error')).code, 'bad-request'); }
  for (let i = 0; i < 200; i++) c.send({ t: 'connect', to: '1' }); let code; do code = (await c.next('error')).code; while (code === 'offline'); assert.equal(code, 'rate-limited');
});
test('website and downloads, and nothing else', async (t) => {
  const s = await setup(t); fs.writeFileSync(path.join(s.dir, 'beamdesk_1_amd64.deb'), 'deb!'); const get = (p) => fetch(`http://127.0.0.1:${s.port}${p}`);
  for (const p of ['/', '/viewer.html', '/vendor/noble/scrypt.js', '/icon.png', '/site/site.js', '/manifest.webmanifest']) assert.equal((await get(p)).status, 200, p);
  const list = await (await get('/downloads.json')).json(); assert.equal(list.ubuntu.name, 'beamdesk_1_amd64.deb'); assert.equal(await (await get('/downloads/beamdesk_1_amd64.deb')).text(), 'deb!');
  fs.writeFileSync(path.join(s.dir, 'b.exe'), 'version https://git-lfs.github.com/spec/v1\n'); assert.equal((await (await get('/downloads.json')).json()).windows, undefined);
  for (const p of ['/downloads/d.json', '/downloads/..%2fd.json', '/..%2f..%2fpackage.json', '/%2e%2e/main.js', '/main.js', '/config.js', '/site/..%2findex.js']) assert.equal((await get(p)).status, 404, p);
});
test('GitHub refuses the release list: installers still come from GitHub, not from this server', async (t) => {
  const real = globalThis.fetch;
  globalThis.fetch = (url, o) => (String(url).startsWith('https://api.github.com/') ? Promise.resolve(new Response('{}', { status: 403 })) : real(url, o));
  t.after(() => { globalThis.fetch = real; });
  const version = require('../package.json').version;
  const s = await startServer({ port: 0, releaseRepo: 'Whose-luvv/BeamDesk', downloadsDir: '/nonexistent' });
  t.after(() => s.close());
  const files = await (await real(`http://127.0.0.1:${s.port}/downloads.json`)).json();
  for (const kind of ['windows', 'ubuntu', 'android']) {
    assert.ok(files[kind].name.startsWith(`beamdesk_${version}`), 'server/release.json names the current version');
    assert.match(files[kind].sha256, /^[0-9a-f]{64}$/);
    const r = await real(`http://127.0.0.1:${s.port}/downloads/${files[kind].name}`, { redirect: 'manual' });
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), `https://github.com/Whose-luvv/BeamDesk/releases/download/v${version}/${files[kind].name}`);
  }
});

test('installers of a GitHub release, fixed relay login, client address header', async (t) => {
  const f = releaseFiles({ assets: [{ name: 'b_1.exe', size: 5, updated_at: '2026-01-01T00:00:00Z', digest: 'sha256:' + 'a'.repeat(64), browser_download_url: 'https://x/b_1.exe', url: 'https://api/x' }, { name: 'notes.txt' }, { name: 'bad name.deb' }] });
  assert.deepEqual(Object.keys(f), ['windows']); assert.equal(f.windows.sha256, 'a'.repeat(64));
  const s = await setup(t, { turnUrls: 'turn:x', turnUsername: 'u', turnPassword: 'p' }); const h = await client(s.port); h.send({ t: 'register', token: token('a') }); const { id } = await h.next('registered');
  h.send({ t: 'ping' }); const v = await client(s.port); v.send({ t: 'connect', to: id }); const i = (await v.next('session')).ice.at(-1); assert.deepEqual([i.username, i.credential], ['u', 'p']);
});
test('a browser tab shares under a short-lived ID', async (t) => {
  const s = await setup(t); const tab = await client(s.port);
  tab.send({ t: 'share', token: 'x' }); assert.equal((await tab.next('error')).code, 'bad-request');
  tab.send({ t: 'share', token: token('t') }); const { id } = await tab.next('shared'); assert.match(id, /^\d{9}$/);
  await new Promise((r) => setTimeout(r, 400)); assert.ok(!fs.existsSync(path.join(s.dir, 'd.json')) || !(id in JSON.parse(fs.readFileSync(path.join(s.dir, 'd.json'), 'utf8')))); // never saved
  const v = await client(s.port); v.send({ t: 'connect', to: id }); const ses = await v.next('session'); await tab.next('incoming');
  // A network drop: the same tab gets its ID back; another token does not.
  tab.ws.terminate(); const back = await client(s.port); back.send({ t: 'share', token: token('t'), id }); assert.equal((await back.next('shared')).id, id);
  const thief = await client(s.port); thief.send({ t: 'share', token: token('u'), id }); assert.notEqual((await thief.next('shared')).id, id);
  back.send({ t: 'signal', sid: ses.sid, data: 1 }); assert.equal((await v.next('signal')).data, 1);
  // A desktop device cannot become a share, nor take a share's ID.
  const dev = await client(s.port); dev.send({ t: 'register', id, token: token('d') }); assert.notEqual((await dev.next('registered')).id, id);
  dev.send({ t: 'share', token: token('d') }); assert.equal((await dev.next('error')).code, 'bad-request');
  // A new ID: the old one is gone at once, and its session with it.
  back.send({ t: 'share', token: token('t') }); const next = (await back.next('shared')).id; assert.notEqual(next, id);
  assert.equal((await v.next('ended')).reason, 'closed');
  const late = await client(s.port); late.send({ t: 'connect', to: id }); assert.equal((await late.next('error')).code, 'offline');
  late.send({ t: 'connect', to: next }); await late.next('session');
  back.send({ t: 'unshare' }); await back.next('ended'); late.send({ t: 'connect', to: next }); assert.equal((await late.next('error')).code, 'offline');
});
test('viewers of a shared screen pass the picture on, only as the host sets it up', async (t) => {
  const s = await setup(t); const tab = await client(s.port); tab.send({ t: 'share', token: token('t') }); const { id } = await tab.next('shared');
  const join = async () => { const v = await client(s.port); v.send({ t: 'connect', to: id }); const ses = await v.next('session'); await tab.next('incoming'); return { ...v, sid: ses.sid }; };
  const a = await join(); const b = await join(); const c = await join();
  // only the host can link its viewers
  a.send({ t: 'link', parent: a.sid, child: b.sid }); assert.equal((await a.next('error')).code, 'bad-request');
  const other = await client(s.port); other.send({ t: 'share', token: token('o') }); await other.next('shared');
  other.send({ t: 'link', parent: a.sid, child: b.sid }); assert.equal((await other.next('error')).code, 'bad-request');
  tab.send({ t: 'link', parent: a.sid, child: a.sid }); assert.equal((await tab.next('error')).code, 'bad-request');
  tab.send({ t: 'link', parent: a.sid, child: b.sid });
  const give = await a.next('link'); const take = await b.next('link'); assert.equal(give.give, true); assert.equal(take.give, false); assert.equal(give.lid, take.lid);
  a.send({ t: 'lsignal', lid: give.lid, data: 'offer' }); assert.equal((await b.next('lsignal')).data, 'offer');
  b.send({ t: 'lsignal', lid: give.lid, data: 'answer' }); assert.equal((await a.next('lsignal')).data, 'answer');
  c.send({ t: 'lsignal', lid: give.lid, data: 'evil' }); a.send({ t: 'lsignal', lid: give.lid, data: 'next' });
  assert.equal((await b.next('lsignal')).data, 'next'); // the outsider's message was dropped
  // a viewer has one source: a new link replaces the old one
  tab.send({ t: 'link', parent: c.sid, child: b.sid }); assert.equal((await a.next('unlinked')).lid, give.lid); assert.equal((await b.next('unlinked')).lid, give.lid);
  const l2 = await b.next('link'); await c.next('link');
  // the host takes it back, or the giver leaves: both ends hear of it
  tab.send({ t: 'unlink', child: b.sid }); assert.equal((await c.next('unlinked')).lid, l2.lid); await b.next('unlinked');
  tab.send({ t: 'link', parent: c.sid, child: a.sid }); const l3 = (await a.next('link')).lid; await c.next('link');
  c.send({ t: 'end', sid: c.sid }); assert.equal((await a.next('unlinked')).lid, l3);
  // a full host says so, with its limit; only the host can say it
  const d = await join(); d.send({ t: 'end', sid: d.sid, reason: 'full', max: 5 }); assert.equal((await tab.next('ended')).reason, 'closed');
  const e = await join(); tab.send({ t: 'end', sid: e.sid, reason: 'full', max: 150 }); const m = await e.next('ended'); assert.equal(m.reason, 'full'); assert.equal(m.max, 150);
  const f = await join(); tab.send({ t: 'end', sid: f.sid, reason: 'full', max: 'lots' }); const n = await f.next('ended'); assert.equal(n.reason, 'full'); assert.equal(n.max, undefined);
});
test('feedback from the website is checked, limited and handed on', async (t) => {
  const got = []; const s = await setup(t, { onFeedback: (f) => { got.push(f); } });
  const post = (body, type = 'application/json') => fetch(`http://127.0.0.1:${s.port}/feedback`, { method: 'POST', headers: { 'content-type': type }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  assert.equal((await post({ message: 'hi there' }, 'text/plain')).status, 415);
  assert.equal((await post('{nope')).status, 400);
  assert.equal((await post({ message: ' ' })).status, 400);
  assert.equal((await post({ message: 'works great', email: 'not an address' })).status, 400);
  const r = await post({ message: 'Works great!', topic: 'praise', rating: 5, name: 'Ana', email: 'ana@example.com', page: '/share', extra: 'x' });
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
  assert.equal(got.length, 1); assert.equal(got[0].message, 'Works great!'); assert.equal(got[0].rating, 5); assert.equal(got[0].topic, 'praise'); assert.equal(got[0].extra, undefined);
  assert.equal((await post({ message: 'spam spam', website: 'http://x' })).status, 200); assert.equal(got.length, 1); // the hidden field: dropped quietly
  assert.equal((await post({ message: 'x'.repeat(20000) })).status, 413);
  for (let i = 0; i < 4; i++) assert.equal((await post({ message: `more ${i}` })).status, 200);
  assert.equal((await post({ message: 'one too many' })).status, 429); assert.equal(got.length, 5); // 5 an hour from one address
  assert.equal((await fetch(`http://127.0.0.1:${s.port}/site/footer.js`)).status, 200);
});
test('the share page is served', async (t) => {
  const s = await setup(t); const get = (p) => fetch(`http://127.0.0.1:${s.port}${p}`);
  for (const p of ['/share', '/site/share.js', '/shared/transfer.js']) assert.equal((await get(p)).status, 200, p);
});
test('saved computers show online or offline, and change as hosts come and go', async (t) => {
  const s = await setup(t); const h = await client(s.port); h.send({ t: 'register', token: token('a') }); const { id } = await h.next('registered');
  const w = await client(s.port);
  w.send({ t: 'watch', ids: [id, '123456789', 'junk', id] });
  assert.deepEqual((await w.next('presence')).states, { [id]: true, 123456789: false });
  // The host goes away (closed, restarted, network gone) and comes back.
  h.ws.terminate(); assert.deepEqual((await w.next('presence')).states, { [id]: false });
  const back = await client(s.port); back.send({ t: 'register', id, token: token('a') }); await back.next('registered');
  assert.deepEqual((await w.next('presence')).states, { [id]: true });
  // A second copy taking over the same ID is not "offline" in between.
  const copy = await client(s.port); copy.send({ t: 'register', id, token: token('a') }); await copy.next('registered'); await back.next('replaced');
  // A new list replaces the old one: no more news about this ID.
  w.send({ t: 'watch', ids: ['123456789'] }); assert.deepEqual((await w.next('presence')).states, { 123456789: false });
  copy.ws.terminate(); await new Promise((r) => setTimeout(r, 200));
  // Shares count too (and the first news is about the share, not the old ID); bad lists and floods are refused.
  const tab = await client(s.port); tab.send({ t: 'share', token: token('t') }); const share = (await tab.next('shared')).id;
  w.send({ t: 'watch', ids: [share] }); assert.deepEqual((await w.next('presence')).states, { [share]: true });
  tab.send({ t: 'unshare' }); assert.deepEqual((await w.next('presence')).states, { [share]: false });
  for (const ids of [null, 'x', Array(101).fill('123456789')]) { w.send({ t: 'watch', ids }); assert.equal((await w.next('error')).code, 'bad-request'); }
  for (let i = 0; i < 40; i++) w.send({ t: 'watch', ids: [] }); let code; do code = (await w.next('error').catch(() => ({}))).code; while (code && code !== 'rate-limited'); assert.equal(code, 'rate-limited');
});
