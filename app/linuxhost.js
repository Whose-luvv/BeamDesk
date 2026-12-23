'use strict';
// Linux: BeamDesk at the login screen (GDM), like the Windows service.
//
// The system service beamdesk-system.service (written by the .deb, turned on
// from Settings) runs app/linux-supervisor.js as root. It starts "beamdesk
// --system-host" as root on the display that is in front: the login screen,
// or the session of whoever signed in, and moves it when that changes. That
// root host is the one viewers connect to; the signed-in person's BeamDesk
// is only its face (app/link.js), and does their files and clipboard.
// The login screen must run on Xorg: turning this on sets WaylandEnable=false.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');

const UNIT = 'beamdesk-system.service';
// Tests run the same code as a normal user, in folders of their own.
const TEST = process.env.BEAMDESK_LINK_DIR || '';
const DATA = process.env.BEAMDESK_SYSTEM_DIR || '/var/lib/beamdesk';
const LINKS = TEST || '/run/beamdesk';
const GDM = '/etc/gdm3/custom.conf';
const linkFile = (uid) => path.join(LINKS, `link-${uid}.json`);

/** 'running', 'stopped', 'disabled' or null when not installed. */
function serviceState() {
  if (TEST) return 'running';
  const ask = (...a) => { try { return execFileSync('systemctl', a, { timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch (e) { return String(e.stdout || '').trim(); } };
  const enabled = ask('is-enabled', UNIT);
  if (!enabled || enabled === 'not-found') return null;
  if (enabled !== 'enabled') return 'disabled';
  return ask('is-active', UNIT) === 'active' ? 'running' : 'stopped';
}

/** custom.conf with Wayland off in [daemon] (the login screen on Xorg). */
function withXorg(text) {
  const lines = String(text).split('\n').filter((l) => !/^\s*WaylandEnable\s*=/.test(l));
  let i = lines.findIndex((l) => /^\s*\[daemon\]\s*$/i.test(l));
  if (i < 0) { lines.unshift('[daemon]', ''); i = 0; }
  lines.splice(i + 1, 0, 'WaylandEnable=false');
  return lines.join('\n');
}

/** Turns the service on or off with pkexec. Resolves to null or an error text. */
function setService(on, tmpDir = os.tmpdir()) {
  return new Promise((resolve) => {
    let script;
    if (on) {
      const tmp = path.join(tmpDir, 'gdm-custom.conf');
      let conf = '';
      try { conf = fs.readFileSync(GDM, 'utf8'); } catch { return resolve('Only for Linux with the GNOME login screen (GDM).'); }
      fs.writeFileSync(tmp, withXorg(conf), { mode: 0o644 });
      script = `install -m 644 -o root -g root '${tmp.replace(/'/g, '')}' ${GDM} && systemctl enable --now ${UNIT}`;
    } else script = `systemctl disable --now ${UNIT}`;
    execFile('pkexec', ['/bin/sh', '-c', script], { timeout: 180_000 }, (err) => {
      if (!err) return resolve(null);
      resolve(err.code === 126 || err.code === 127 ? 'Not changed: the administrator password was not given.' : `Could not change it: ${String(err.message).split('\n')[0]}`);
    });
  });
}

/** The window's side: where its host listens, or null. */
function readLink() {
  try { const l = JSON.parse(fs.readFileSync(linkFile(process.getuid()), 'utf8')); return Number.isInteger(l.port) && typeof l.secret === 'string' ? l : null; } catch { return null; }
}

/** Host side: the uid of the person signed in on this display, or '' at the
 *  login screen (the supervisor says which). */
const consoleUser = () => (/^\d+$/.test(process.env.BEAMDESK_SESSION_UID || '') ? process.env.BEAMDESK_SESSION_UID : '');

/** Writes link-<uid>.json for that person only. The folder belongs to root
 *  and nobody else can create files in it; the file is created fresh. */
function writeLink(link, uid) {
  if (!uid) return;
  fs.mkdirSync(LINKS, { recursive: true, mode: 0o755 });
  const tmp = path.join(LINKS, `.link-${uid}.${process.pid}.tmp`);
  fs.rmSync(tmp, { force: true });
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o400);
  try {
    fs.writeSync(fd, JSON.stringify(link));
    if (!TEST) fs.fchownSync(fd, Number(uid), -1);
  } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, linkFile(uid));
}

module.exports = { UNIT, DATA, LINKS, serviceState, setService, readLink, consoleUser, writeLink, withXorg, linkFile };
