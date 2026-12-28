'use strict';
// "Update now" (app/updater.js): which installer is newer, and that a damaged
// download is never installed.
const test = require('node:test'); const assert = require('node:assert');
const fs = require('node:fs'); const crypto = require('node:crypto');
const updater = require('../app/updater');

const listing = (files) => async (url) => {
  if (url.endsWith('/downloads.json')) return new Response(JSON.stringify(files));
  const body = files.__bytes; return new Response(body);
};
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('reads versions from installer names and compares them', () => {
  assert.deepStrictEqual(updater.versionOf('beamdesk_1.2.0_x64.exe'), [1, 2, 0]);
  assert.deepStrictEqual(updater.versionOf('beamdesk_1.10.3_amd64.deb'), [1, 10, 3]);
  assert.deepStrictEqual(updater.versionOf('beamdesk_1.1.1.apk'), [1, 1, 1]);
  assert.strictEqual(updater.versionOf('other.exe'), null);
  assert.ok(updater.newer('1.10.0', '1.9.9')); assert.ok(!updater.newer('1.1.0', '1.1.0')); assert.ok(!updater.newer([1, 0, 5], '1.1.0'));
  assert.strictEqual(updater.httpBase('beamdesk-7v2r.onrender.com'), 'https://beamdesk-7v2r.onrender.com');
  assert.strictEqual(updater.httpBase('192.168.1.10:8420'), 'http://192.168.1.10:8420');
  assert.strictEqual(updater.httpBase('http://desk.lan:8420/'), 'http://desk.lan:8420');
  assert.strictEqual(updater.httpBase(''), null);
});

test('offers only a newer installer for this platform', async () => {
  const files = { windows: { name: 'beamdesk_1.2.0_x64.exe', size: 9, sha256: 'a'.repeat(64) }, ubuntu: { name: 'beamdesk_1.1.0_amd64.deb', size: 9, sha256: 'b'.repeat(64) } };
  const win = await updater.check({ server: 'example.com', current: '1.1.0', platform: 'win32', fetchImpl: listing(files) });
  assert.strictEqual(win.version, '1.2.0'); assert.strictEqual(win.url, 'https://example.com/downloads/beamdesk_1.2.0_x64.exe');
  assert.strictEqual(await updater.check({ server: 'example.com', current: '1.1.0', platform: 'linux', fetchImpl: listing(files) }), null);
  assert.strictEqual(await updater.check({ server: 'example.com', current: '1.1.0', platform: 'darwin', fetchImpl: listing(files) }), null);
  assert.strictEqual(await updater.check({ server: '', current: '1.0.0', platform: 'win32', fetchImpl: listing(files) }), null);
});

test('installs only what matches its checksum', async (t) => {
  const bytes = Buffer.from('new beamdesk'.repeat(1000));
  const good = { name: 'beamdesk_1.2.0_amd64.deb', size: bytes.length, sha256: sha(bytes), url: 'http://x/downloads/beamdesk_1.2.0_amd64.deb' };
  const seen = [];
  const file = await updater.download(good, (f) => seen.push(f), listing({ __bytes: bytes }));
  t.after(() => fs.rmSync(require('node:path').dirname(file), { recursive: true, force: true }));
  assert.deepStrictEqual(fs.readFileSync(file), bytes); assert.strictEqual(seen.at(-1), 1);
  await assert.rejects(updater.download({ ...good, sha256: 'c'.repeat(64) }, () => {}, listing({ __bytes: bytes })), /damaged/);
});

// Koffi refuses to run when its JavaScript and native parts differ ("Mismatched
// native Koffi modules"): on Windows that broke input and the service's link.
test('Koffi native modules match Koffi itself', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const nm = path.join(__dirname, '..', 'node_modules');
  const want = JSON.parse(fs.readFileSync(path.join(nm, 'koffi', 'package.json'), 'utf8')).version;
  const dir = path.join(nm, '@koromix');
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.startsWith('koffi-')) : []) {
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, name, 'package.json'), 'utf8')).version, want, name);
  }
});
