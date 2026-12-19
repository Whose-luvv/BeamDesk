# 2. Architecture

## The parts

```
             ┌──────────────────────────────────────────────┐
             │  Server (server/index.js)                    │
             │  - website, downloads, /share, /feedback     │
             │  - WebSocket /ws: IDs, sessions, signaling   │
             │  never sees video, input, files or chat      │
             └─────────▲───────────────────────▲────────────┘
          WebSocket    │                       │   WebSocket
   (register / share,  │                       │   (connect, signal)
    signal)            │                       │
┌──────────────────────┴───┐             ┌─────┴────────────────────────┐
│ HOST                     │   WebRTC    │ VIEWER                       │
│ desktop app (Electron)   │◄───────────►│ desktop app, any browser,    │
│ or a browser on /share   │ direct, P2P │ Android app, iPhone PWA      │
│                          │ encrypted   │                              │
└──────────────────────────┘             └──────────────────────────────┘
```

After the WebRTC connection is up, the server only keeps a small record of
the session (so a viewer whose network changes can resume). All traffic goes
directly between the two devices. If a direct path cannot be found (strict
firewalls, some mobile networks), a TURN relay would be needed; none is
configured on the live server yet (see [10-deployment.md](10-deployment.md)).

## What one connection carries

The viewer creates one `RTCPeerConnection` to the host with:

| Channel | Kind | Use |
| --- | --- | --- |
| video | media, host → viewer | The screen |
| audio | media, host → viewer | Sound (when the viewer turns it on) |
| `control` | data channel, ordered | Login, ping, buttons, keys, clipboard, chat, display, quality |
| `move` | data channel, unordered, no retransmits | Mouse movement (binary, 12 bytes) |
| `files` | data channel, ordered, low priority | File transfers and folder listings |

All message formats are in [05-protocols.md](05-protocols.md).

## Connection setup, step by step

1. **Host goes online.** The desktop app sends `register {token, id}`; a
   browser on `/share` sends `share {token}`. The server answers with the ID.
2. **Viewer asks for it.** `connect {to: id}`. The server creates a session
   `sid` and tells both: `session` to the viewer, `incoming` to the host. Both
   get the ICE server list (STUN, TURN if configured).
3. **WebRTC handshake.** The viewer creates the offer; offer, answer and ICE
   candidates travel as `signal {sid, data}` through the server.
4. **Password check, end to end.** Over the encrypted `control` channel the
   host sends `hello {salt, nonce}`; the viewer derives a key from the password
   (scrypt) and sends an HMAC proof that also covers both DTLS certificate
   fingerprints; the host answers `welcome` with its own proof. A server in the
   middle cannot fake this (see [13-security.md](13-security.md)).
5. **Streaming.** Only after `welcome` does the host send any picture.

## The desktop host: encode once, send to all

Encoding the screen is the expensive step. On the desktop app, viewers that
watch the same display at the same quality share one encoder (a "studio": a
peer connection that never sends, whose encoded frames are copied into each
viewer's own connection with Chromium's encoded-streams API). Each viewer's
connection still does its own encryption, retransmission and bandwidth
estimate. A viewer that falls behind is sent fewer frames (temporal layers),
and if needed moves to a second, lower-bitrate studio. Details:
[06-desktop-app.md](06-desktop-app.md).

## The browser host (`/share`): a relay tree

A web page cannot use encoded streams in every browser, and one browser
cannot upload 150 copies. So the sharing tab sends the picture itself to 4
viewers, and every viewer on a computer passes it on to up to 3 more:

```
sharing tab ── 4 direct viewers ── 12 ── 36 ── 108     (= 160 places)
```

The server only creates a link between two viewers of the same host when that
host asks for it. Password check, chat and ping always stay directly between
each viewer and the sharing tab. Details:
[08-browser-sharing.md](08-browser-sharing.md).

## Where the code that runs in each place lives

| Runs in | Code |
| --- | --- |
| Server (Node.js) | `server/index.js` |
| Website pages (browser) | `server/site/*` |
| Desktop app main process (Node + Electron) | `app/main.js`, `app/config.js`, `app/service.js`, `app/files.js`, `app/input/*`, `app/capture/*` |
| Desktop app windows (Chromium) | `app/ui/*` (host: `index.html` + `home.js` + `host.js`; viewer: `viewer.html` + `viewer.js`) |
| Shared by every UI | `app/ui/shared/*` (signaling, auth, WebRTC helpers, file transfer, relay links, viewer session) |
| Android app | `android/` (WebView that loads `/viewer.html` from the server) |

The server serves `app/ui/` over HTTP too, which is why the browser viewer,
the Android app and `/share` all use the same files as the desktop app.
