'use strict';
// Chromium hides PulseAudio/PipeWire "monitor" sources, so for the time of a
// session we publish the speaker monitor under a name it does show.
const { execFile, execFileSync } = require('node:child_process');

const LABEL = 'BeamDesk-System-Audio';
let moduleId = null;
let starting = null;
const pactl = (...args) => new Promise((resolve, reject) => {
  execFile('pactl', args, { timeout: 4000 }, (err, out) => (err ? reject(err) : resolve(out.trim())));
});

function start() {
  if (moduleId) return Promise.resolve({ label: LABEL });
  starting ??= (async () => {
    try {
      const sink = await pactl('get-default-sink');
      moduleId = await pactl('load-module', 'module-remap-source', `master=${sink}.monitor`, 'source_name=beamdesk_system_audio', `source_properties=device.description=${LABEL}`);
      return { label: LABEL };
    } catch (e) { console.error('System audio unavailable:', e.message); return { error: e.code === 'ENOENT' ? 'Sound needs the package pulseaudio-utils on the remote computer' : 'This computer cannot share its sound' }; } finally { starting = null; }
  })();
  return starting;
}
function stop() {
  if (!moduleId) return;
  const id = moduleId; moduleId = null;
  try { execFileSync('pactl', ['unload-module', id], { timeout: 2000, stdio: 'ignore' }); } catch { /* sound server already gone */ }
}
module.exports = { start, stop };
