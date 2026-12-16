'use strict';
// Keeps BeamDesk reachable when nobody opened it: it starts hidden at login
// and, on Linux, systemd brings it back if it ever crashes.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { app } = require('electron');

const UNIT = 'beamdesk.service';
const unitFile = () => path.join(app.getPath('appData'), 'systemd', 'user', UNIT);
const desktopFile = () => path.join(app.getPath('appData'), 'autostart', 'beamdesk.desktop');
const marker = () => path.join(app.getPath('userData'), 'show-window');
const systemctl = (...a) => execFileSync('systemctl', ['--user', ...a], { timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
const quote = (s) => `"${s.replace(/(["\\`$])/g, '\\$1')}"`;

function hasSystemd() { try { systemctl('show', '--property=Version'); return true; } catch { return false; } }
function command() {
  if (app.isPackaged) return quote(process.env.APPIMAGE || process.execPath);
  return `${quote(process.execPath)}${process.argv.includes('--no-sandbox') ? ' --no-sandbox' : ''} ${quote(app.getAppPath())}`;
}

/** Switches starting at login on or off. */
function setAutostart(on) {
  if (process.platform !== 'linux') {
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
    return;
  }
  if (!hasSystemd()) {
    if (!on) { fs.rmSync(desktopFile(), { force: true }); return; }
    fs.mkdirSync(path.dirname(desktopFile()), { recursive: true });
    fs.writeFileSync(desktopFile(), `[Desktop Entry]\nType=Application\nName=BeamDesk\nExec=${command()} --hidden\nX-GNOME-Autostart-enabled=true\n`);
    return;
  }
  if (!on) { if (fs.existsSync(unitFile())) { systemctl('disable', UNIT); fs.rmSync(unitFile(), { force: true }); systemctl('daemon-reload'); } return; }
  // "on-failure": a crash restarts it, a deliberate stop does not.
  const unit = `[Unit]
Description=BeamDesk remote access
PartOf=graphical-session.target
After=graphical-session.target
StartLimitIntervalSec=0
ConditionFileIsExecutable=${app.isPackaged ? process.env.APPIMAGE || process.execPath : process.execPath}

[Service]
ExecStart=${command().replace(/%/g, '%%')} --hidden --service
Restart=on-failure
RestartSec=2

[Install]
WantedBy=graphical-session.target
`;
  let old = '';
  try { old = fs.readFileSync(unitFile(), 'utf8'); } catch { /* first time */ }
  if (old !== unit) { fs.mkdirSync(path.dirname(unitFile()), { recursive: true }); fs.writeFileSync(unitFile(), unit); systemctl('daemon-reload'); }
  systemctl('enable', UNIT);
}

/** Opened by hand while the service is down: let systemd run it instead, so
 *  that it is watched over. True when this process should leave. */
function handOver() {
  if (process.platform !== 'linux' || !app.isPackaged || process.argv.includes('--service') || !fs.existsSync(unitFile())) return false;
  try {
    fs.writeFileSync(marker(), '');
    app.releaseSingleInstanceLock();
    systemctl('start', UNIT);
    return true;
  } catch { fs.rmSync(marker(), { force: true }); return !app.requestSingleInstanceLock(); }
}
function takeMarker() { const there = fs.existsSync(marker()); fs.rmSync(marker(), { force: true }); return there; }

module.exports = { setAutostart, handOver, takeMarker };
