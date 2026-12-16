// Feeds WebRTC with frames from a native capture module (see app/capture).
const FRAME_MS = 1000 / 60;
const channel = new MessageChannel(); // a timer would be held back to 4 ms
channel.port1.onmessage = () => tick();
let capture; let writer; let pixels; let busy = false; let lastFrame = 0; let lastEmit = 0; let repeats = 0;

async function emit(now) {
  busy = true; lastEmit = now;
  const frame = new VideoFrame(pixels, { format: capture.format, codedWidth: capture.width, codedHeight: capture.height, timestamp: Math.round(now * 1000) });
  try { await writer.write(frame); } catch { frame.close(); stop('The video track was closed'); }
  busy = false;
}
function stop(reason) {
  if (!capture) return;
  capture.close(); capture = null;
  self.postMessage({ ended: reason }); self.close();
}
function tick() {
  if (!capture) return;
  const now = performance.now();
  try {
    if (capture.poll()) {
      if (!busy && now - lastFrame >= FRAME_MS - 1) { lastFrame = now; repeats = 0; capture.grab(pixels); emit(now); }
    } else if (!busy && now - lastEmit > (repeats < 12 ? 80 : 1000)) {
      // Nothing moves any more: send the same picture a few more times so the
      // encoder can sharpen it, then once a second to keep the stream healthy.
      repeats++; emit(now);
    }
  } catch (e) { stop(e.message); return; }
  if (!capture) return;
  // Sleeps until something is drawn, but stays responsive to messages.
  const due = FRAME_MS - 1 - (performance.now() - lastFrame);
  capture.wait(due > 0 ? due : 8);
  channel.port2.postMessage(0);
}
self.onmessage = ({ data }) => {
  if (data.stop) { stop('Stopped'); return; }
  try {
    capture = require(data.module)(data.rect);
    pixels = new Uint8Array(capture.bytes);
    writer = data.writable.getWriter();
    capture.poll(); capture.grab(pixels);
  } catch (e) { self.postMessage({ ended: e.message }); self.close(); return; }
  emit(performance.now());
  self.postMessage({ ready: true });
  tick();
};
