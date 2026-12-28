'use strict';
// Keeps BeamDesk reachable when nobody opened it: it starts hidden at login
// and comes back by itself when it is closed, quit, killed or crashes:
// - Linux: a systemd user service with Restart=always.
// - Windows: a login item, plus a scheduled task that starts it again within
//   a minute if it was killed (main.js also relaunches it when it is quit).
// - macOS: a login item (main.js relaunches it when it is quit).
// The only way to stop it is to turn "Always reachable" off.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, execFile } = require('node:child_process');
const { app } = require('electron');

// A separate profile (BEAMDESK_PROFILE, used by tests) gets its own unit.
const PROFILE = process.env.BEAMDESK_PROFILE ? path.resolve(process.env.BEAMDESK_PROFILE) : '';
const UNIT = PROFILE ? `beamdesk-${require('node:crypto').createHash('sha256').update(PROFILE).digest('hex').slice(0, 8)}.service` : 'beamdesk.service';
const TASK = 'BeamDesk keep reachable';
const unitFile = () => path.join(app.getPath('appData'), 'systemd', 'user', UNIT);
const desktopFile = () => path.join(app.getPath('appData'), 'autostart', 'beamdesk.desktop');
const marker = () => path.join(app.getPath('userData'), 'show-window');
const systemctl = (...a) => execFileSync('systemctl', ['--user', ...a], { timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
const quote = (s) => `"${s.replace(/(["\\`$])/g, '\\$1')}"`;

function hasSystemd() { try { systemctl('show', '--property=Version'); return true; } catch { return false; } }
function command() {
  // Started with --no-sandbox (where the system allows no sandbox): keep it.
  const flags = process.argv.includes('--no-sandbox') ? ' --no-sandbox' : '';
  if (app.isPackaged) return `${quote(process.env.APPIMAGE || process.execPath)}${flags}`;
  return `${quote(process.execPath)}${flags} ${quote(app.getAppPath())}`;
}

/** Switches starting at login on or off. */
// keepAlive: false where the BeamDesk Windows service already keeps this
// computer reachable; then no task starts BeamDesk every few minutes.
function setAutostart(on, { keepAlive = true } = {}) {
  if (process.platform !== 'linux') {
    if (!app.isPackaged) return;
    app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
    if (process.platform === 'win32') windowsTask(on && keepAlive);
    return;
  }
  if (!hasSystemd()) {
    if (!on) { fs.rmSync(desktopFile(), { force: true }); return; }
    fs.mkdirSync(path.dirname(desktopFile()), { recursive: true });
    fs.writeFileSync(desktopFile(), `[Desktop Entry]\nType=Application\nName=BeamDesk\nExec=${command()} --hidden\nX-GNOME-Autostart-enabled=true\n`);
    return;
  }
  if (!on) { if (fs.existsSync(unitFile())) { systemctl('disable', UNIT); fs.rmSync(unitFile(), { force: true }); systemctl('daemon-reload'); } return; }
  // "always": quitting, killing or a crash all bring it back. Logging out,
  // shutting down and "systemctl stop" (used when it is turned off) do not.
  const env = PROFILE ? ['BEAMDESK_PROFILE', 'DISPLAY', 'XAUTHORITY'].filter((k) => process.env[k]).map((k) => `Environment=${quote(`${k}=${process.env[k]}`).replace(/%/g, '%%')}\n`).join('') : '';
  const unit = `[Unit]
Description=BeamDesk remote access
PartOf=graphical-session.target
After=graphical-session.target
StartLimitIntervalSec=0
ConditionFileIsExecutable=${app.isPackaged ? process.env.APPIMAGE || process.execPath : process.execPath}

[Service]
${env}ExecStart=${command().replace(/%/g, '%%')} --hidden --service
Restart=always
RestartSec=2

[Install]
WantedBy=graphical-session.target
`;
  let old = '';
  try { old = fs.readFileSync(unitFile(), 'utf8'); } catch { /* first time */ }
  if (old !== unit) { fs.mkdirSync(path.dirname(unitFile()), { recursive: true }); fs.writeFileSync(unitFile(), unit); systemctl('daemon-reload'); }
  systemctl('enable', UNIT);
}

/** Running as the systemd service. */
const underService = () => process.platform === 'linux' && process.argv.includes('--service');
/** Ends the systemd service for good (until it is started again), so that
 *  Restart=always does not bring this process back. */
function stopService() {
  if (!underService()) return;
  try { execFile('systemctl', ['--user', '--no-block', 'stop', UNIT], { timeout: 8000 }, () => {}); } catch { /* exiting anyway */ }
}

// Windows without the BeamDesk service: a task in the user's own scheduler
// that starts BeamDesk at sign-in and checks every 5 minutes. A second copy
// exits at once (single instance), but Windows shows its busy cursor while it
// starts, so not more often. No admin rights.
function windowsTask(on) {
  const schtasks = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'schtasks.exe');
  if (!on) { try { execFileSync(schtasks, ['/Delete', '/TN', TASK, '/F'], { timeout: 15000, stdio: 'ignore', windowsHide: true }); } catch { /* not there */ } return; }
  const file = path.join(app.getPath('userData'), 'keep-reachable.xml');
  fs.writeFileSync(file, `\ufeff${taskXml(process.execPath, `${process.env.USERDOMAIN || os.hostname()}\\${os.userInfo().username}`)}`, 'utf16le');
  try { execFileSync(schtasks, ['/Create', '/TN', TASK, '/XML', file, '/F'], { timeout: 15000, stdio: 'ignore', windowsHide: true }); } finally { fs.rmSync(file, { force: true }); }
}
const xmlText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function taskXml(exe, user) {
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Starts BeamDesk again if it was closed, so this computer stays reachable. Turn off "Always reachable" in BeamDesk to remove it.</Description></RegistrationInfo>
  <Triggers>
    <LogonTrigger><Enabled>true</Enabled><UserId>${xmlText(user)}</UserId></LogonTrigger>
    <TimeTrigger><Repetition><Interval>PT5M</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition><StartBoundary>2020-01-01T00:00:00</StartBoundary><Enabled>true</Enabled></TimeTrigger>
  </Triggers>
  <Principals><Principal id="Author"><UserId>${xmlText(user)}</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author"><Exec><Command>${xmlText(exe)}</Command><Arguments>--hidden</Arguments></Exec></Actions>
</Task>
`;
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

module.exports = { setAutostart, handOver, takeMarker, underService, stopService, taskXml, UNIT };
