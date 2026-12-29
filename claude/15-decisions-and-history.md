# 15. Decisions and history

## Goals set by the project owner

- Free, no sign-in, no account: an ID and a password only.
- Lag-free viewing and control, in original quality.
- At least 5 people on one computer at once without lag (now 16).
- Reachable without anyone opening the app on the remote side.
- Every useful option: shortcuts, zoom, fit, special keys, files, clipboard.
- Downloads for Ubuntu (with exact copy-paste commands), Windows, Android,
  iPhone; connecting from a browser.
- Live on Render from the GitHub repository; installers in Git LFS.
- Uber-like black and white design, classy font, animations, a friendly
  smiling-computer logo, the same look in the apps.
- Browser-to-browser sharing with random ID and password only, renewed every
  10 minutes when idle, kept while connected, live disconnect status.
- Browser sharing for up to 150 watchers, **completely free** (no paid server).

## Key decisions and why

| Decision | Why | Alternatives rejected |
| --- | --- | --- |
| WebRTC, peer to peer | Lowest delay, encryption built in, works in browsers and phones | Relaying video through the server (cost, delay) |
| Rendezvous server only does signaling | Cheap to host (free Render plan), scales to thousands of hosts | — |
| Password proof bound to DTLS fingerprints | A dishonest server cannot listen in | Sending password hashes to the server |
| Electron + koffi | One code base for Linux/Windows/macOS, native input and capture without compiling Node addons | Native apps per platform |
| Own X11 capture (XDamage + XShm + C converter) | Chromium's capture reached ~30 fps at 1080p with more delay | `getDisplayMedia` only |
| Encode once for all viewers ("studios") | Encoding is the costly step; 16 viewers cost little more than 1 | One encoder per viewer |
| Lower frame rate, not delay, for slow viewers | Remote control must stay responsive | Buffering |
| Pointer drawn by the viewer | Never lags | Pointer inside the video |
| No bundler, plain ES modules | Same files served to browsers, Android and Electron; nothing to build for the web | webpack/vite |
| Android app = WebView of the live viewer | Viewer updates reach Android without new APKs | Native Android viewer |
| iPhone = Safari home-screen app | No App Store account or fee needed | Native iOS app |
| Browser share is watch only | Browsers forbid web pages from controlling their own computer | — |
| Viewer relay tree for 150 watchers | Free; the sharing computer sends only 4 copies | Media server (SFU) on a VPS — better quality and delay, but costs money or needs a free-tier cloud account; the owner chose "completely free" |
| Desktop limit 16 | 8 used only ~4.5 cores; more was possible. Upload speed is the real limit | Unlimited |
| Connect limit 200/min per address | A class or office behind one address can join a 150-viewer share | 30/min (blocked such groups) |
| Feedback logged until SMTP | A form that pretends to send would mislead users | UI only with no server endpoint |
| Render free plan, Singapore | Free; near the owner's users | Paid plans |
| AdSense only in a real browser tab, never in an installed app | AdSense's own policies forbid its ads inside software applications; violating this risks the whole account | AdMob for the Android app; a hand-rolled timer that swaps/refreshes the ad — both rejected as out of scope or against policy |
| Installers served from a public GitHub release, not committed to `downloads/` | Render's free plan caps bandwidth at 5 GB/month; each installer is 100+ MB, so a few dozen downloads served directly from Render exhausted it and suspended the whole workspace, with no way to resume without a card | Adding a card to Render; self-hosting on an owned always-on device (owner had neither) |

## Change history (git)

| Date | Commit | Change |
| --- | --- | --- |
| 2026-12-16 | `6107d6a` | BeamDesk: self-hosted remote desktop (app, server, website, installers) |
| 2026-12-16 | `7eefed6` | Render: choose the nearest region |
| 2026-12-16 | `1c37df3` | 1.0.1: apps connect to the live server by default |
| 2026-12-17 | `d33ea23` | 1.0.2: black and white theme, new logo, font and animations |
| 2026-12-17 | `e53c4d5` | Share a screen from the browser with a short-lived ID and password |
| 2026-12-17 | `6de93d6` | Share page: centred start screen on wide displays |
| 2026-12-17 | `7df3e36` | Viewer: no input buttons on watch-only screens; arrow to close the phone keyboard |
| 2026-12-17 | `652ea6a` | Up to 150 people watch a browser-shared screen; clear message when full; desktop limit 16; connect limit 200 |
| 2026-12-17 | `cccccba` | Viewer links start at a useful bitrate; browser sharing prefers H.264 |
| 2026-12-17 | `64ef20a` | Website footer with social icons and a feedback form |
| 2026-12-19 | (this commit) | `claude/` handbook and `CLAUDE.md` |
| 2026-12-19 | (this commit) | Google AdSense on the website and the browser-viewer toolbar, kept out of every installed app (`app/ui/shared/ads.js`); `/privacy` page; CSP exception for Google's ad domains |
| 2026-12-21 | `71d7e46` | 1.0.3: desktop picture stays sharp while the screen moves; installers rebuilt |
| 2026-12-22 | `94262af` | 1.0.4: bitrate no longer stuck low when heavy screen changes starve the encoder; installers rebuilt |
| 2026-12-23 | `aab3366` | 1.0.5: always reachable (comes back after quit, kill, crash, upgrade), reachable after a restart on Ubuntu (automatic login + lock), online/offline dots; installers rebuilt |
| 2026-12-23 | `aa33dfa` | 1.1.0: sign-in and lock screen (Windows service, Ubuntu login-screen service), phone app home; installers rebuilt |
| 2026-12-28 | `9d25161` | 1.1.1 (Android only): viewer full screen with a pull-down toolbar drawer (the app hides the system bars; iPhone gets the drawer too), Disconnect from the phone app returns to its home; desktop installers stay 1.1.0 |
| 2026-12-28 | `48f614a` | 1.2.0: update pop-up with one-tap update on Windows, Ubuntu and Android; the window shows the kept ID and server while the service starts and serves viewers itself if the service does not answer for 25 s; installers rebuilt |
| 2026-12-28 | `e358dd9` | 1.2.1: Windows Koffi mismatch fixed (service link, input), no busy cursor, Android one-tap update through the installer session; installers rebuilt |
| 2026-12-28 | f9a9987 | 1.3.0: two-factor authentication with authenticator apps (offline on the phone) and backup codes, on every connection; installers rebuilt |
| 2026-12-28 | (this commit) | 1.3.1: single white animated viewer pointer in the remote's shape (named X cursors, white outline for picture cursors, X cursor connection reopened when it goes quiet); apps check for updates on server reconnect, every 30 min and on window open, so the card appears right after a release; tests no longer reach the real system service; installers rebuilt |

## Problems found during development (and fixed)

- Windows 1.1.0–1.2.0: `dist:win` installed the newest Koffi native module
  (3.5.1) next to Koffi 3.5.0, so Koffi refused to load. The service's host
  could not tell who was signed in, its link file gave them no access, and the
  window showed no ID and asked for a server; input failed too → native module
  pinned to Koffi's version, test added.
- Windows: a busy cursor next to the pointer: the keep-alive task started
  BeamDesk every minute and the host ran `icacls` every few seconds when
  writing the link failed → no task with the service, link file written
  through the Windows API, `STARTF_FORCEOFFFEEDBACK` in the service.
- 2026-12-29: Render's free "Hobby" plan turned out to include only 5 GB of
  bandwidth a month. The `.deb` (98 MB) and `.exe` (117 MB) installers were
  being served straight from Render, so a few dozen downloads used it all up
  and Render suspended the entire workspace — no card, no further service,
  until paid or reset. Fixed by making the GitHub repo public and publishing
  the installers as a GitHub release instead of committing them to
  `downloads/`; the server's existing `RELEASE_REPO` fallback now redirects
  every download there, and GitHub's release bandwidth has no such cap.

- The window lost the host's first messages (settings, state) when they
  arrived together with the welcome → listener set before any can arrive,
  and both asked for once connected.
- "Ask before connecting" never reached the window: the host did not report
  a new question → reported at once.

- Not reachable after closing BeamDesk: the tray's "Stop" and any deliberate
  quit ended it until the next login (systemd `Restart=on-failure`); a `.deb`
  upgrade stopped it for 75 minutes on a test machine → `Restart=always`,
  relaunch on quit, Windows keep-alive task, restart after upgrade; only
  turning "Always reachable" off stops it.
- Not reachable after a restart: the login screen runs no user programs →
  optional automatic login that locks the screen at once (Ubuntu). The
  keychain is locked after an automatic login and would freeze the app →
  secrets kept out of it in that mode.

- `/share` text squeezed to the left on wide screens → centred layout.
- Relay tree: a link order could arrive before the viewer's welcome and be
  dropped → queued until welcome.
- Relay tree: removing a forwarder made the tree deeper each time → a bottom
  viewer takes its place.
- Relay links started at 0.3 Mbit/s and shrank the picture → start bitrate
  applied on the sending side.
- Desktop picture blurred whenever the screen started moving: a QP-based
  "content needs" bitrate ceiling fell to 3–4 Mbit/s on a still screen and
  climbed back too slowly → removed; the bitrate now follows only the
  viewers' connections (scrolling 1080p: QP 2 at 13 Mbit/s and 60 fps,
  was QP 44–60 at 4–5 Mbit/s).
- Heavy screen changes could leave the desktop stream stuck at about 4 Mbit/s,
  6 fps, QP 90+ even on a fast line: the estimate only rose when half of it
  was used, and a starved encoder skips frames so it never was → the
  estimate also rises when the encoder is starved, up to 85 % of the last
  rate that overfilled the line. Measured with an emulated 20 Mbit/s line:
  storm content 21 → 30 fps, worst click-to-screen 619 → 384 ms.
  Tried and dropped: lower frame rate when starved (sharper but slower),
  reacting at 25 ms of queueing instead of 45 (no consistent gain).
- Stats showed 0 fps for relayed pictures → read the video receiver, not
  the last track.
