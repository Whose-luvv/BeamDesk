# 1. Overview

## What BeamDesk is

BeamDesk is a free, self-hosted remote desktop, in the spirit of TeamViewer or
AnyDesk. Someone gives you an **ID** (9 digits) and a **password**, and you see
and control their computer from another computer, a phone or a browser. There
are no accounts, no sign-in and no fees.

It was built from scratch because paid tools cost money and the open-source
alternative that was tried (RustDesk) felt laggy. Low delay is the main design
goal throughout the code.

## What it can do today

| Feature | Notes |
| --- | --- |
| See and control a computer | Desktop app on the remote computer; viewer anywhere |
| Several viewers at once | Up to 16 on the desktop app; screen encoded once for all |
| Unattended access | Permanent password; app starts hidden at login and comes back by itself when closed, killed or crashed; on Ubuntu optionally signs in by itself after a restart and locks the screen |
| Sign-in and lock screen | Windows: BeamDesk service (SYSTEM), on by default: sign-in screen after a restart, Windows+L, UAC, Ctrl+Alt+Del. Ubuntu: optional root service for the login screen |
| Phone app | Android and iPhone open a real app home: computers with dots, settings, saved passwords (Android) |
| Online status | Green or red dot in front of every saved computer (desktop app, browser viewer, website) |
| One-time passwords | New after every session |
| Viewer in any browser | `/viewer.html`, no install |
| Share a screen from a browser | `/share`, watch only, up to 150 viewers, short-lived ID |
| File transfer both ways | Remote folder browsing, parallel transfers, never overwrites |
| Clipboard both ways | Text, long text sent in parts |
| Sound | Remote computer's sound to the viewer |
| Chat | Both directions |
| Several monitors | Pick which one to see |
| Zoom, fit, original size, stretch | Plus keyboard shortcuts |
| Special keys | Ctrl+Alt+Del, Alt+Tab, Print Screen and more from a menu |
| View-only mode | Viewer sends nothing; the host can also revoke control live |
| Phone controls | Touch, on-screen key row, button to close the phone keyboard |
| Website | Downloads with copy-paste install commands, share page, footer, feedback form |

## Platforms

| | Be controlled (host) | Control others (viewer) |
| --- | --- | --- |
| Linux with X11 | yes | yes |
| Linux with Wayland | view only | yes |
| Windows 10 and 11 | yes | yes |
| macOS | yes, after allowing Screen Recording and Accessibility | yes (needs a build on a Mac) |
| Android | no | yes, app or browser |
| iPhone / iPad | no | yes, Safari "Add to Home Screen" |
| A browser on a computer | view only, from `/share` | yes |

## Where it runs

| What | Where |
| --- | --- |
| Live website and server | https://beamdesk-7v2r.onrender.com (Render, free plan, Singapore) |
| Source code | https://github.com/Whose-luvv/BeamDesk (private), branch `main` |
| Installers | `downloads/` in the repo (Git LFS), served at `/downloads/...` |
| Current version | 1.1.0 (`package.json`) |

Render redeploys automatically on every push to `main`.

## Technology in one paragraph

Node.js 24 for the server (`ws` for WebSockets, no framework). Electron 45 for
the desktop app, with `koffi` to call native X11, Windows and macOS input and
capture functions. WebRTC in the browser engine for video, sound and data
channels. `@noble/hashes` for scrypt and HMAC. A tiny C file
(`app/capture/convert.c`) converts captured pixels to I420 quickly on Linux.
The Android app is a small Java WebView wrapper built in Docker. There is no
bundler and no front-end framework: the UI is plain ES modules, HTML and CSS.

## Glossary

| Word | Meaning |
| --- | --- |
| Host | The computer being seen (and maybe controlled) |
| Viewer | The device looking at the host |
| ID | 9-digit number the server uses to find a host |
| Token | Secret a device keeps to prove an ID is its own |
| Session | One viewer connected to one host; has a `sid` |
| Signaling | Messages through the server that set up a WebRTC connection |
| Studio | The desktop host's shared encoder for one display and quality |
| Share / share ID | A browser tab sharing its screen on `/share`, and its short-lived ID |
| Relay link / tree | Viewer-to-viewer connections that pass a browser-shared picture on |
| TURN | A relay server for devices that cannot connect directly (not set up yet) |
