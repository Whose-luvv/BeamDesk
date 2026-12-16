// Helpers shared by both ends of the peer connection.

/** Start near the expected speed instead of WebRTC's cautious 300 kbit/s, and
 *  ask for stereo audio. Applied to the offer as the sending side reads it. */
export function tuneOffer(sdp, startKbps = 8000) {
  const eol = '\r\n';
  return sdp.split(/(?=^m=)/m).map((section) => {
    const video = section.startsWith('m=video'); const audio = section.startsWith('m=audio');
    if (!video && !audio) return section;
    let out = section;
    for (const [, pt, codec] of section.matchAll(/^a=rtpmap:(\d+) ([\w-]+)\//gm)) {
      let extra = null;
      if (video && /^(VP8|VP9|AV1|H264|H265)$/i.test(codec)) extra = `x-google-start-bitrate=${startKbps}`;
      if (audio && /^opus$/i.test(codec)) extra = 'stereo=1;maxaveragebitrate=128000';
      if (!extra) continue;
      const fmtp = new RegExp(`^(a=fmtp:${pt} [^\\r\\n]*)`, 'm');
      out = fmtp.test(out) ? out.replace(fmtp, `$1;${extra}`) : out.replace(new RegExp(`^(a=rtpmap:${pt} [^\\r\\n]*)`, 'm'), `$1${eol}a=fmtp:${pt} ${extra}`);
    }
    return out;
  }).join('');
}

/** Runs async jobs one after another. */
export class Serial {
  constructor() { this.tail = Promise.resolve(); }
  run(fn) { const p = this.tail.then(fn); this.tail = p.catch(() => {}); return p; }
}

/** Clipboard text can exceed the size of one message, so it travels in parts. */
const PART = 30_000; const MAX_CLIP = 4_000_000;
export function sendClipboard(dc, text) {
  if (!text || text.length > MAX_CLIP || dc?.readyState !== 'open') return false;
  const n = Math.ceil(text.length / PART);
  for (let i = 0; i < n; i++) dc.send(JSON.stringify({ t: 'clip', i, n, s: text.slice(i * PART, (i + 1) * PART) }));
  return true;
}
export class ClipboardAssembler {
  constructor() { this.parts = []; }
  add({ i, n, s }) {
    if (typeof s !== 'string' || !(n <= Math.ceil(MAX_CLIP / PART))) return null;
    if (i === 0) this.parts = [];
    if (i !== this.parts.length) return null;
    this.parts.push(s);
    if (this.parts.length < n) return null;
    const text = this.parts.join(''); this.parts = [];
    return text;
  }
}

export async function connectionPath(pc) {
  const stats = await pc.getStats();
  let pair = null;
  stats.forEach((s) => { if (s.type === 'transport' && s.selectedCandidatePairId) pair = stats.get(s.selectedCandidatePairId); });
  if (!pair) stats.forEach((s) => { if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s; });
  if (!pair) return null;
  const local = stats.get(pair.localCandidateId); const remote = stats.get(pair.remoteCandidateId);
  return local?.candidateType === 'relay' || remote?.candidateType === 'relay' ? 'relay' : 'direct';
}
