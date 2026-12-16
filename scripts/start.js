'use strict';
// Starts the app from source.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
// Render has no screen: `npm start` there means the website and connection server.
if (process.env.RENDER) { require('../server').main(); return; }
// Electron 45 downloads its binary separately from `npm install`.
let electron;
const load = () => { delete require.cache[require.resolve('electron')]; return require('electron'); };
try { electron = load(); } catch { require('node:child_process').execFileSync(process.execPath, [path.join(root, 'node_modules/electron/install.js')], { stdio: 'inherit' }); electron = load(); }

const args = [root, ...process.argv.slice(2)];
if (process.platform === 'linux') {
  // Recent Ubuntu blocks Chromium's sandbox unless its helper is setuid root,
  // which an npm install cannot do. The .deb package does not have this limit.
  const st = fs.statSync(path.join(path.dirname(electron), 'chrome-sandbox'));
  const setuid = st.uid === 0 && (st.mode & 0o4000);
  let restricted = false;
  try { restricted = fs.readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').trim() === '1'; } catch { /* not Ubuntu */ }
  if (!setuid && restricted) {
    console.log('Note: running without the Chromium sandbox (Ubuntu restriction for apps run from source). The .deb build keeps it on.');
    args.push('--no-sandbox');
  }
}
const child = spawn(electron, args, { stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 1));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => child.kill(s));
