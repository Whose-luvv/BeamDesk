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
  for (const s of ['<LogonTrigger>', '<Interval>PT5M</Interval>', '<DisallowStartIfOnBatteries>false', '<StopIfGoingOnBatteries>false', '<ExecutionTimeLimit>PT0S', '<LogonType>InteractiveToken', '<RunLevel>LeastPrivilege', '<MultipleInstancesPolicy>IgnoreNew']) assert.ok(x.includes(s), s);
  // Task Scheduler wants a trigger's parts in this order.
  assert.match(x, /<TimeTrigger><Repetition>.*<\/Repetition><StartBoundary>.*<\/StartBoundary><Enabled>true<\/Enabled><\/TimeTrigger>/);
});

test('a test profile gets its own systemd unit, never the real one', () => {
  assert.equal(loadService().UNIT, 'beamdesk.service');
  assert.match(loadService({ BEAMDESK_PROFILE: '/tmp/x' }).UNIT, /^beamdesk-[0-9a-f]{8}\.service$/);
});

test('Linux: the root host goes to the display in front, the login screen included', () => {
  const { frontSession, parseShow, target } = require('../app/linux-supervisor');
  const show = (o) => parseShow(Object.entries(o).map(([k, v]) => `${k}=${v}`).join('\n'));
  const greeter = show({ Id: 'c1', User: '128', Seat: 'seat0', State: 'active', Remote: 'no', Class: 'greeter', Type: 'x11', Display: ':0' });
  const ssh = show({ Id: '5', User: '1000', Seat: '', State: 'active', Remote: 'yes', Class: 'user', Type: 'tty', Display: '' });
  const user = show({ Id: '7', User: '1000', Seat: 'seat0', State: 'active', Remote: 'no', Class: 'user', Type: 'x11', Display: ':1' });
  // GDM does not tell logind the display: it is read from the session's processes.
  const proc = fs.mkdtempSync(path.join(os.tmpdir(), 'bdp-'));
  fs.mkdirSync(path.join(proc, '42')); fs.writeFileSync(path.join(proc, '42', 'environ'), 'USER=lav\0XDG_SESSION_ID=7\0DISPLAY=:1\0XAUTHORITY=/run/user/1000/gdm/Xauthority\0');
  fs.mkdirSync(path.join(proc, 'self'));
  const { sessionX } = require('../app/linux-supervisor');
  assert.deepEqual(sessionX('7', proc), { display: ':1', xauth: '/run/user/1000/gdm/Xauthority' }); assert.equal(sessionX('8', proc), null);
  const t0 = target(frontSession([{ ...user, Display: '' }]), (id) => sessionX(id, proc));
  assert.equal(t0.env.DISPLAY, ':1'); assert.equal(t0.env.XAUTHORITY, '/run/user/1000/gdm/Xauthority');
  fs.rmSync(proc, { recursive: true });
  const none = () => null;
  const t1 = target(frontSession([ssh, greeter]), none);
  assert.equal(t1.env.DISPLAY, ':0'); assert.equal(t1.env.BEAMDESK_SESSION_UID, '', 'nobody signed in');
  const t2 = target(frontSession([ssh, { ...greeter, State: 'online' }, user]), none);
  assert.equal(t2.env.DISPLAY, ':1'); assert.equal(t2.env.BEAMDESK_SESSION_UID, '1000'); assert.notEqual(t1.key, t2.key, 'signing in moves the host');
  assert.match(target(frontSession([{ ...greeter, Type: 'wayland', Display: '' }]), none).why, /Xorg/);
  assert.match(target(frontSession([ssh])).why, /nobody/);
});

test('Linux: the login screen is switched to Xorg, and the link file is for one person only', (t) => {
  const { withXorg } = require('../app/linuxhost');
  const out = withXorg('[daemon]\n#WaylandEnable=false\nWaylandEnable=true\n\n[security]\n');
  assert.equal(out, '[daemon]\nWaylandEnable=false\n#WaylandEnable=false\n\n[security]\n');
  assert.equal(withXorg(out), out, 'twice is the same');
  assert.match(withXorg('[security]\n'), /^\[daemon\]\nWaylandEnable=false\n/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bdl-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const old = process.env.BEAMDESK_LINK_DIR; process.env.BEAMDESK_LINK_DIR = dir;
  try {
    delete require.cache[require.resolve('../app/linuxhost')];
    const lh = require('../app/linuxhost');
    assert.equal(lh.serviceState(), 'running', 'test mode');
    fs.symlinkSync('/etc/passwd', path.join(dir, `.link-${process.getuid()}.${process.pid}.tmp`)); // planted: removed, never followed
    lh.writeLink({ port: 1234, secret: 's'.repeat(64) }, String(process.getuid()));
    assert.equal(fs.statSync(lh.linkFile(process.getuid())).mode & 0o777, 0o400);
    assert.deepEqual(lh.readLink(), { port: 1234, secret: 's'.repeat(64) });
    lh.writeLink({ port: 1, secret: 'x' }, ''); // login screen: nobody to tell
    assert.equal(lh.readLink().port, 1234);
  } finally { if (old === undefined) delete process.env.BEAMDESK_LINK_DIR; else process.env.BEAMDESK_LINK_DIR = old; delete require.cache[require.resolve('../app/linuxhost')]; }
});
