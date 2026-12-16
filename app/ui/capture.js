// Screen capture, shared by everything that shows the same display.
import { Serial } from './shared/rtc.js';

const { native } = window;

/** Our own low-latency capture where the platform has one, else Chromium's. */
async function captureDisplay(displayId) {
  const how = window.MediaStreamTrackGenerator && await native.nativeCapture(displayId);
  if (how) {
    const track = new MediaStreamTrackGenerator({ kind: 'video' });
    const worker = new Worker('/capture-worker.js');
    const cap = { track, live: true, onended: null, stop() { this.live = false; worker.postMessage({ stop: true }); track.stop(); } };
    const problem = await new Promise((resolve) => {
      worker.onerror = (e) => resolve(e.message);
      worker.onmessage = ({ data }) => {
        resolve(data.ended || null);
        if (data.ended && cap.live) { cap.live = false; cap.onended?.(); }
      };
      worker.postMessage({ ...how, writable: track.writable }, [track.writable]);
    });
    if (!problem) return cap;
    console.error('Using the standard capture instead:', problem);
    worker.terminate(); track.stop();
  }
  await native.selectCapture(displayId);
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 60, max: 60 } }, audio: false });
  const track = stream.getVideoTracks()[0];
  const cap = { track, live: true, onended: null, stop() { this.live = false; track.stop(); } };
  track.onended = () => { if (cap.live) { cap.live = false; cap.onended?.(); } };
  return cap;
}

/** Screen captures, shared between the sessions that watch the same display. */
export const captures = {
  open: new Map(), serial: new Serial(), sizes: new Map(),
  setDisplays(list) { this.sizes = new Map(list.map((d) => [d.id, d.rect.height])); },
  height(displayId) { return this.sizes.get(displayId); },
  async acquire(displayId, onended) {
    const entry = await this.serial.run(async () => {
      const cur = this.open.get(displayId);
      if (cur?.source.live) return cur;
      const made = { source: await captureDisplay(displayId), users: new Set() };
      made.source.onended = () => { for (const u of [...made.users]) u.onended(); };
      this.open.set(displayId, made);
      return made;
    });
    const user = {
      onended, track: entry.source.track.clone(),
      release: () => {
        user.track.stop();
        entry.users.delete(user);
        if (entry.users.size) return;
        entry.source.stop();
        if (this.open.get(displayId) === entry) this.open.delete(displayId);
      },
    };
    entry.users.add(user);
    return user;
  },
  /** A display that changed size needs a new capture. */
  invalidate(displayId) { const e = this.open.get(displayId); if (!e) return; this.open.delete(displayId); e.source.stop(); for (const u of [...e.users]) u.onended(); },
};
