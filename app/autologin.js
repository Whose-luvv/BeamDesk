'use strict';
// "Sign in by itself after a restart" (Linux with GDM, as on Ubuntu).
//
// After a restart the computer waits at the login screen, where no user
// program runs, so BeamDesk cannot start there. With this on, GDM signs the
// user in at start-up, BeamDesk starts with the session and locks the screen
// at once: the computer is reachable, but whoever sits at it still needs the
// password. Changing it asks for the administrator password once (pkexec).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const GDM = '/etc/gdm3/custom.conf';
const ENABLE = /^\s*AutomaticLoginEnable\s*=\s*(\S+)\s*$/i;
const USER = /^\s*AutomaticLogin\s*=\s*(\S+)\s*$/i;
const section = (line) => line.match(/^\s*\[([^\]]+)\]\s*$/)?.[1].trim().toLowerCase();

/** { enabled, user } as GDM reads the [daemon] section of custom.conf. */
function parse(text) {
  let inDaemon = false; let enabled = false; let user = null;
  for (const line of String(text).split('\n')) {
    const s = section(line);
    if (s !== undefined) { inDaemon = s === 'daemon'; continue; }
    if (!inDaemon) continue;
    const e = line.match(ENABLE); if (e) enabled = /^(true|1|yes)$/i.test(e[1]);
    const u = line.match(USER); if (u) user = u[1];
  }
  return { enabled, user };
}

/** custom.conf with automatic login for `user` switched on or off; every
 *  other line, comments included, stays as it was. */
function withAutoLogin(text, user, on) {
  const lines = String(text).split('\n');
  let inDaemon = false; let header = -1;
  const out = [];
  for (const line of lines) {
    const s = section(line);
    if (s !== undefined) { inDaemon = s === 'daemon'; if (inDaemon && header < 0) header = out.length; out.push(line); continue; }
    if (inDaemon && (ENABLE.test(line) || USER.test(line))) continue;
    out.push(line);
  }
  if (!on) return out.join('\n');
  if (header < 0) { out.unshift('[daemon]', ''); header = 0; }
  out.splice(header + 1, 0, 'AutomaticLoginEnable=true', `AutomaticLogin=${user}`);
  return out.join('\n');
}

const userName = () => os.userInfo().username;
const validUser = (u) => /^[a-z_][a-z0-9_.-]*\$?$/i.test(u);

/** null where it cannot be offered, else whether it is on for this user. */
function state() {
  if (process.platform !== 'linux') return null;
  let text;
  try { text = fs.readFileSync(GDM, 'utf8'); } catch { return null; }
  const c = parse(text);
  return c.enabled && c.user === userName();
}

/** Writes custom.conf through pkexec. Resolves to null or an error text. */
function set(on, tmpDir) {
  return new Promise((resolve) => {
    const user = userName();
    if (state() === null) return resolve('Only for Linux with the GNOME login screen (GDM).');
    if (!validUser(user)) return resolve('This user name cannot be used for automatic sign-in.');
    const tmp = path.join(tmpDir, 'gdm-custom.conf');
    try { fs.writeFileSync(tmp, withAutoLogin(fs.readFileSync(GDM, 'utf8'), user, on), { mode: 0o644 }); } catch (e) { return resolve(e.message); }
    execFile('pkexec', ['/usr/bin/install', '-m', '644', '-o', 'root', '-g', 'root', tmp, GDM], { timeout: 180_000 }, (err) => {
      fs.rmSync(tmp, { force: true });
      if (!err) return resolve(state() === on ? null : 'The change did not take effect.');
      resolve(err.code === 126 || err.code === 127 ? 'Not changed: the administrator password was not given.' : `Could not change it: ${err.message.split('\n')[0]}`);
    });
  });
}

/** Locks the screen once after a restart that signed in by itself. */
function lockAfterBoot() {
  if (!state() || os.uptime() > 600) return false;
  const marker = path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), 'beamdesk-locked-after-boot');
  if (fs.existsSync(marker)) return false; // already done in this session
  try { fs.writeFileSync(marker, ''); } catch { /* lock anyway */ }
  const gdbus = () => execFile('gdbus', ['call', '--session', '--dest', 'org.gnome.ScreenSaver', '--object-path', '/org/gnome/ScreenSaver', '--method', 'org.gnome.ScreenSaver.Lock'], { timeout: 10_000 }, () => {});
  // The session's own lock, as the Super+L key uses; GNOME's lock as a fallback.
  execFile('loginctl', ['show-user', String(os.userInfo().uid), '-p', 'Display', '--value'], { timeout: 10_000 }, (err, out) => {
    const id = String(out || '').trim();
    if (err || !/^\w+$/.test(id)) return gdbus();
    execFile('loginctl', ['lock-session', id], { timeout: 10_000 }, (e) => { if (e) gdbus(); });
  });
  return true;
}

module.exports = { parse, withAutoLogin, state, set, lockAfterBoot, GDM };
