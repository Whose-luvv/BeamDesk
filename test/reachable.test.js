'use strict';
// Staying reachable: automatic sign-in after a restart, secrets that do not
// need the keychain, the Windows keep-alive task and the systemd unit.
const test = require('node:test'); const assert = require('node:assert'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const Module = require('node:module');
const { parse, withAutoLogin } = require('../app/autologin');
const { Config } = require('../app/config');

const UBUNTU = `# GDM configuration storage
#
# See /usr/share/gdm/gdm.schemas for a list of available options.

[daemon]
# Uncomment the line below to force the login screen to use Xorg
#WaylandEnable=false

# Enabling automatic login
#  AutomaticLoginEnable = true
#  AutomaticLogin = user1

# Enabling timed login
#  TimedLoginEnable = true

[security]

[xdmcp]

[chooser]

[debug]
# Uncomment the line below to turn on debugging
#Enable=true
`;

test('automatic sign-in is switched in GDM\'s file, leaving everything else as it was', () => {
  assert.deepEqual(parse(UBUNTU), { enabled: false, user: null });
  const on = withAutoLogin(UBUNTU, 'lav', true);
  assert.deepEqual(parse(on), { enabled: true, user: 'lav' });
  assert.ok(on.includes('[daemon]\nAutomaticLoginEnable=true\nAutomaticLogin=lav\n# Uncomment'));
  assert.ok(on.includes('#  AutomaticLogin = user1') && on.includes('#WaylandEnable=false'), 'comments kept');
  assert.equal(withAutoLogin(on, 'lav', true), on, 'twice is the same');
  assert.equal(withAutoLogin(on, 'lav', false), UBUNTU, 'off restores the original');
  // Another user's setting is replaced, and keys outside [daemon] are not touched.
  const other = UBUNTU.replace('[daemon]\n', '[daemon]\nAutomaticLoginEnable = True\nAutomaticLogin = bob\n').replace('[debug]\n', '[debug]\nAutomaticLogin=keep\n');
  assert.deepEqual(parse(other), { enabled: true, user: 'bob' });
  const mine = withAutoLogin(other, 'lav', true);
  assert.deepEqual(parse(mine), { enabled: true, user: 'lav' });
  assert.ok(mine.includes('AutomaticLogin=keep') && !mine.includes('bob'));
  // A file without [daemon] gets one.
  assert.deepEqual(parse(withAutoLogin('[security]\n', 'lav', true)), { enabled: true, user: 'lav' });
});

test('secrets move out of the keychain and back without being lost', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdc-')); t.after(() => fs.rmSync(dir, { recursive: true }));
  let asked = 0;
  const keychain = { isEncryptionAvailable: () => { asked++; return true; }, encryptString: (s) => Buffer.from(`k:${s}`), decryptString: (b) => { asked++; return b.toString().slice(2); } };
  const c = new Config(path.join(dir, 'c.json'), keychain);
  c.set({ accessKey: c.seal('secret-key'), devices: [{ id: '123456789', label: 'A', password: c.seal('pw') }, { id: '223456789', label: 'B', password: null }] });
  assert.match(c.data.accessKey, /^enc:/);
  c.reseal(true);
  assert.equal(c.data.accessKey, 'raw:secret-key'); assert.equal(c.data.devices[0].password, 'raw:pw'); assert.equal(c.data.devices[1].password, null);
  // From now on the keychain is never asked: it is locked after an automatic sign-in.
  asked = 0;
  assert.equal(c.unseal(c.data.accessKey), 'secret-key'); assert.equal(c.seal('new'), 'raw:new'); assert.equal(asked, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'c.json'), 'utf8')).plainSecrets, true, 'saved');
  assert.equal((fs.statSync(path.join(dir, 'c.json')).mode & 0o777), 0o600, 'only this user can read it');
  c.reseal(false);
  assert.match(c.data.accessKey, /^enc:/); assert.equal(c.unseal(c.data.accessKey), 'secret-key'); assert.equal(c.unseal(c.data.devices[0].password), 'pw');
});

function loadService(env = {}) {
  const old = { ...process.env }; Object.assign(process.env, env);
  const load = Module._load;
  Module._load = function (req, ...a) { return req === 'electron' ? { app: { getPath: () => os.tmpdir(), isPackaged: true, getAppPath: () => '/app' } } : load.call(this, req, ...a); };
  try { delete require.cache[require.resolve('../app/service')]; return require('../app/service'); } finally { Module._load = load; process.env = old; }
}

test('Windows: the keep-alive task starts BeamDesk at sign-in and every minute, also on battery, without a time limit', () => {
  const { taskXml } = loadService();
  const x = taskXml('C:\\Users\\A & B\\AppData\\Local\\Programs\\BeamDesk\\BeamDesk.exe', 'PC\\a<b');
  assert.ok(x.includes('<Command>C:\\Users\\A &amp; B\\AppData\\Local\\Programs\\BeamDesk\\BeamDesk.exe</Command><Arguments>--hidden</Arguments>'));
  assert.ok(x.includes('<UserId>PC\\a&lt;b</UserId>'));
  for (const s of ['<LogonTrigger>', '<Interval>PT1M</Interval>', '<DisallowStartIfOnBatteries>false', '<StopIfGoingOnBatteries>false', '<ExecutionTimeLimit>PT0S', '<LogonType>InteractiveToken', '<RunLevel>LeastPrivilege', '<MultipleInstancesPolicy>IgnoreNew']) assert.ok(x.includes(s), s);
  // Task Scheduler wants a trigger's parts in this order.
  assert.match(x, /<TimeTrigger><Repetition>.*<\/Repetition><StartBoundary>.*<\/StartBoundary><Enabled>true<\/Enabled><\/TimeTrigger>/);
});

test('a test profile gets its own systemd unit, never the real one', () => {
  assert.equal(loadService().UNIT, 'beamdesk.service');
  assert.match(loadService({ BEAMDESK_PROFILE: '/tmp/x' }).UNIT, /^beamdesk-[0-9a-f]{8}\.service$/);
});
