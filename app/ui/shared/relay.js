// A viewer-to-viewer link: one viewer passes the picture and sound it receives
// on to another viewer of the same screen. The sharing browser decides who
// passes to whom; the server only sets the link up between its two viewers.
import { Serial, tuneOffer } from './rtc.js';

const BITRATE = 6e6;

/** H.264 first: most computers encode it in hardware, so passing the picture on costs them little. */
export function preferH264(transceiver) {
  const codecs = RTCRtpReceiver.getCapabilities?.('video')?.codecs;
  if (!codecs || !transceiver.setCodecPreferences) return;
  const h264 = codecs.filter((c) => /h264/i.test(c.mimeType) && /packetization-mode=1/.test(c.sdpFmtpLine || ''));
  if (!h264.length) return;
  try { transceiver.setCodecPreferences([...h264, ...codecs.filter((c) => !h264.includes(c))]); } catch { /* keep the default order */ }
}

export class RelayLink {
  /**
   * give: true on the viewer that passes the picture on, false on the one that receives it.
   * tracks: the video and audio tracks to pass on (give only).
   * onTracks(video, audio): called on the receiving side once both have arrived.
   */
  constructor({ lid, give, ice, send, tracks, onTracks, onGone }) {
    Object.assign(this, { lid, give, send, onTracks, onGone, serial: new Serial(), early: [], closed: false, got: {} });
    const pc = this.pc = new RTCPeerConnection({ iceServers: ice, bundlePolicy: 'max-bundle' });
    pc.onicecandidate = (e) => { if (e.candidate) send({ cand: e.candidate }); };
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') this.close(); };
    if (give) {
      const vt = pc.addTransceiver(tracks.video, { direction: 'sendonly' });
      preferH264(vt);
      this.video = vt.sender;
      this.audio = pc.addTransceiver(tracks.audio, { direction: 'sendonly' }).sender;
      this.serial.run(async () => {
        await pc.setLocalDescription(await pc.createOffer());
        send({ sdp: pc.localDescription.sdp });
        const p = this.video.getParameters();
        if (p.encodings?.length) {
          // A computer that cannot keep up sends a smaller picture rather than
          // a stuttering one, and its own picture is not slowed down.
          p.degradationPreference = 'balanced';
          Object.assign(p.encodings[0], { maxBitrate: BITRATE, maxFramerate: 30 });
          await this.video.setParameters(p).catch(() => {});
        }
      }).catch(() => this.close());
    } else {
      pc.ontrack = (e) => {
        this.got[e.track.kind] = e.track;
        if (e.track.kind === 'video') { try { e.receiver.jitterBufferTarget = 0; } catch { /* older browser */ } this.receiver = e.receiver; }
        if (this.got.video && this.got.audio) onTracks(this.got.video, this.got.audio, this.receiver);
      };
    }
  }

  onSignal(data) {
    this.serial.run(async () => {
      const { pc } = this;
      if (data?.sdp) {
        if (this.give) {
          if (pc.signalingState !== 'have-local-offer') return;
          // The start bitrate counts on the sending side: without it a link starts low and shrinks the picture.
          await pc.setRemoteDescription({ type: 'answer', sdp: tuneOffer(data.sdp, 4000) });
        } else {
          await pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
          await pc.setLocalDescription(await pc.createAnswer());
          this.send({ sdp: pc.localDescription.sdp });
        }
        for (const c of this.early.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      } else if (data?.cand) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.cand).catch(() => {});
        else this.early.push(data.cand);
      }
    }).catch(() => this.close());
  }

  /** The giving side's own picture changed source: pass the new one on. */
  replace(tracks) {
    if (!this.give || this.closed) return;
    this.video.replaceTrack(tracks.video).catch(() => {});
    this.audio.replaceTrack(tracks.audio).catch(() => {});
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.pc.close();
    this.onGone?.(this);
  }
}
