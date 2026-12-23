'use strict';
// Runs as root under beamdesk-system.service, as plain Node inside the
// BeamDesk binary (ELECTRON_RUN_AS_NODE). Keeps one "beamdesk --system-host"
// running on the display that is in front of the computer: GDM's login
// screen, or the Xorg session of whoever is signed in. When that changes
// (someone signs in, out, or switches user) the host moves to the new display;
// a viewer then reconnects with one click (its password is remembered).
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

/** The session in front, from `loginctl show-session` blocks: { id, uid,
 *  display, greeter, type } or null. */
function frontSession(sessions) {
  const s = sessions.find((x) => x.Seat === 'seat0' && x.State === 'active' && x.Remote !== 'yes' && (x.Class === 'user' || x.Class === 'greeter'));
  if (!s) return null;
  return { id: s.Id, uid: s.User, display: s.Display || '', greeter: s.Class === 'greeter', type: s.Type };
}
const parseShow = (text) => Object.fromEntries(String(text).split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));

function sessions() {
  const ids = execFileSync('loginctl', ['list-sessions', '--no-legend'], { timeout: 8000 }).toString().split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(Boolean);
  return ids.map((id) => parseShow(execFileSync('loginctl', ['show-session', id, '-p', 'Id', '-p', 'User', '-p', 'Seat', '-p', 'State', '-p', 'Remote', '-p', 'Class', '-p', 'Type', '-p', 'Display'], { timeout: 8000 }).toString()));
}

/** DISPLAY and XAUTHORITY of a session, from its own processes (GDM does not
 *  tell logind the display of the sessions it starts). */
function sessionX(id, procDir = '/proc') {
  for (const pid of fs.readdirSync(procDir)) {
    if (!/^\d+$/.test(pid)) continue;
    let env;
    try { env = fs.readFileSync(path.join(procDir, pid, 'environ'), 'utf8').split('\0'); } catch { continue; }
    if (!env.includes(`XDG_SESSION_ID=${id}`)) continue;
    const get = (k) => env.find((e) => e.startsWith(`${k}=`))?.slice(k.length + 1) || '';
    if (get('DISPLAY')) return { display: get('DISPLAY'), xauth: get('XAUTHORITY') };
  }
  return null;
}

/** Where the host can run for this session, or why not. */
function target(s, find = sessionX) {
  if (!s) return { why: 'nobody in front of the computer' };
  if (s.type !== 'x11') return { why: `session ${s.id} is ${s.type || 'not graphical'}: BeamDesk needs Xorg (WaylandEnable=false for the login screen)` };
  const x = find(s.id) || { display: s.display, xauth: '' };
  if (!x.display) return { why: `session ${s.id}: its display is not known yet` };
  const xauth = x.xauth || [`/run/user/${s.uid}/gdm/Xauthority`].find((f) => fs.existsSync(f)) || '';
  return { key: `${s.id}:${x.display}`, env: { DISPLAY: x.display, XAUTHORITY: xauth, BEAMDESK_SESSION_UID: s.greeter ? '' : String(s.uid) } };
}

module.exports = { frontSession, parseShow, target, sessionX };

if (require.main === module) {
  const app = path.resolve(__dirname, '..', '..', '..', 'beamdesk'); // /opt/BeamDesk/resources/app.asar.unpacked/app -> /opt/BeamDesk/beamdesk
  let child = null; let current = null; let started = 0; let pause = 1000; let lastWhy = '';
  const log = (...a) => console.log(new Date().toISOString(), ...a);
  const stop = () => { if (child) { child.kill('SIGTERM'); const c = child; setTimeout(() => c.kill('SIGKILL'), 5000).unref(); } };
  const tick = () => {
    let t;
    try { t = target(frontSession(sessions())); } catch (e) { t = { why: e.message }; }
    if (t.why) { if (t.why !== lastWhy) log(t.why); lastWhy = t.why; }
    if (child && t.key !== current) { log('the display in front changed: moving the host'); stop(); return; }
    if (child || !t.key || Date.now() - started < pause) return;
    current = t.key; started = Date.now(); lastWhy = '';
    log(`host on ${t.env.DISPLAY}${t.env.BEAMDESK_SESSION_UID ? ` (user ${t.env.BEAMDESK_SESSION_UID})` : ' (login screen)'}`);
    const env = { PATH: process.env.PATH || '/usr/bin:/bin', HOME: '/var/lib/beamdesk', ...t.env };
    child = spawn(app, ['--system-host', '--no-sandbox'], { env, stdio: 'inherit' });
    child.on('exit', (code, sig) => {
      log(`host ended (${sig || code})`);
      pause = Date.now() - started < 15000 ? Math.min(30000, pause * 2) : 1000;
      child = null;
    });
  };
  tick(); const timer = setInterval(tick, 2000);
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { clearInterval(timer); stop(); setTimeout(() => process.exit(0), 300); });
}
