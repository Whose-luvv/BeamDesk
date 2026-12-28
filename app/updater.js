'use strict';
// Updates in place: the server's /downloads.json names the newest installer
// for each platform. When it is newer than this app, the window asks to update;
// "Update now" downloads it, checks its SHA-256 and installs it over this one
// (Windows: the installer, silently, after one administrator approval;
// Ubuntu: the .deb with apt, after the administrator password). Settings, ID
// and passwords stay, as with any upgrade.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');

const KEY = { win32: 'windows', linux: 'ubuntu' };

/** 'beamdesk_1.2.0_x64.exe' -> [1, 2, 0], or null. */
function versionOf(name) {
  const m = /^beamdesk_(\d+)\.(\d+)\.(\d+)[._]/.exec(String(name || ''));
  return m ? m.slice(1, 4).map(Number) : null;
}
/** a > b for 'x.y.z' strings or arrays. */
function newer(a, b) {
  const x = Array.isArray(a) ? a : String(a).split('.').map(Number);
  const y = Array.isArray(b) ? b : String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
/** https://host or http://host:port for a server address as kept in settings. */
function httpBase(server) {
  const s = String(server || '').trim().replace(/\/+$/, '');
  if (!s) return null;
  if (/^https?:\/\//.test(s)) return s;
  if (/^wss?:\/\//.test(s)) return s.replace(/^ws/, 'http').replace(/\/ws$/, '');
  const local = /^(\d+\.){3}\d+(:\d+)?$/.test(s) || /^localhost(:\d+)?$/.test(s) || !s.includes('.');
  return `${local ? 'http' : 'https'}://${s}`;
}

/** The update for this computer, or null. Only installed copies update. */
async function check({ server, current, platform = process.platform, fetchImpl = fetch }) {
  const key = KEY[platform]; const base = httpBase(server);
  if (!key || !base) return null;
  const res = await fetchImpl(`${base}/downloads.json`, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (!res.ok) return null;
  const file = (await res.json())?.[key];
  const v = versionOf(file?.name);
  if (!v || !newer(v, current) || !/^[0-9a-f]{64}$/.test(String(file.sha256 || ''))) return null;
  return { version: v.join('.'), name: file.name, size: file.size, sha256: file.sha256, url: `${base}/downloads/${encodeURIComponent(file.name)}` };
}

/** Downloads it to a folder of its own and checks it. Resolves to the path. */
async function download(update, onProgress = () => {}, fetchImpl = fetch) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beamdesk-update-'));
  const file = path.join(dir, path.basename(update.name));
  const res = await fetchImpl(update.url, { cache: 'no-store' });
  if (!res.ok || !res.body) throw new Error(`The download failed (${res.status}).`);
  const hash = crypto.createHash('sha256'); const out = fs.createWriteStream(file, { mode: 0o644 });
  let got = 0;
  for await (const chunk of res.body) {
    hash.update(chunk); got += chunk.length;
    if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    onProgress(update.size ? Math.min(1, got / update.size) : 0);
  }
  await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
  if (hash.digest('hex') !== update.sha256) { fs.rmSync(dir, { recursive: true, force: true }); throw new Error('The download was damaged. Try again.'); }
  // apt reads it as root and then as its own user: let both in.
  fs.chmodSync(dir, 0o755);
  return file;
}

/** Starts the installer. Resolves to null once it runs, or to an error text. */
function install(file, platform = process.platform) {
  return new Promise((resolve) => {
    if (platform === 'win32') {
      // Silent, as an update (keeps the service and settings), and starts
      // BeamDesk again when done. Windows asks for administrator approval.
      const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
      const ps = `Start-Process -FilePath ${q(file)} -ArgumentList '/S','--updated','--force-run' -Verb RunAs`;
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 120_000 }, (err) => {
        resolve(err ? 'Not updated: administrator approval was not given.' : null);
      });
      return;
    }
    if (platform === 'linux') {
      // The .deb's own scripts restart BeamDesk afterwards.
      const p = spawn('pkexec', ['/usr/bin/apt-get', 'install', '-y', '--allow-downgrades', file], { stdio: 'ignore' });
      p.on('error', () => resolve('Could not start the installer (pkexec is missing).'));
      p.on('exit', (code) => resolve(code === 0 ? null : code === 126 || code === 127 ? 'Not updated: the administrator password was not given.' : `The update did not install (apt exit code ${code}).`));
      return;
    }
    resolve('Updates are not available here.');
  });
}

module.exports = { check, download, install, newer, versionOf, httpBase };
