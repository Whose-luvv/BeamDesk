# 4. Codebase map

Every tracked file and what it is for. Line counts are approximate, to show
where the weight is.

## Root

| File | Purpose |
| --- | --- |
| `package.json` | Version (1.1.0), scripts, dependencies, electron-builder config (`build`) |
| `package-lock.json` | Locked dependency versions |
| `README.md` | Short user-facing guide |
| `render.yaml` | Render blueprint: service, region, env vars |
| `.gitattributes` | Puts `downloads/*.deb, *.exe, *.apk` in Git LFS |
| `.gitignore` | Ignores `node_modules/`, `dist/`, `data/`, `android/keys/`, `android/res/mipmap-xxhdpi/`, `deploy/.env`, `venv/` |
| `.dockerignore` | For `deploy/Dockerfile` |
| `CLAUDE.md` | Points AI assistants to this folder |
| `claude/` | This handbook |

## `server/` — runs on Render or your own server

| File | Lines | Purpose |
| --- | --- | --- |
| `index.js` | ~480 | HTTP server (website, downloads, `/feedback`, `/health`), WebSocket `/ws` (IDs, sessions, signaling, browser shares, viewer links), rate limits, GitHub-release download fallback, `main()` reading env vars |
| `site/index.html` | ~110 | Home page: hero with ID box, download tabs (Ubuntu, Windows, Android, iPhone) with install commands, setup steps |
| `site/site.js` | ~50 | Home page logic: ID box, tabs (picks your OS), download links and sizes, copy buttons for commands |
| `site/share.html` | ~55 | `/share` page markup |
| `site/share.js` | ~460 | Browser screen sharing: ID/password rotation, one `Viewer` per person, password check, relay tree, quality, people list, chat, files |
| `site/footer.js` | ~125 | Footer on every site page (links, social icons from the `SOCIAL` list) and the feedback form dialog |
| `site/site.css` | ~150 | Website styles (on top of `app/ui/style.css`) |

## `app/` — the desktop app (Electron main process, Node)

| File | Purpose |
| --- | --- |
| `main.js` | Starts the app: settings, server address, single instance, `app://beamdesk` protocol for the UI, permissions, screen picker, tray, IPC handlers, embedded server, Chromium switches for low delay |
| `config.js` | Settings file `beamdesk.json` in the user data folder; `seal`/`unseal` secrets with the OS keychain (`safeStorage`), or without it (`plainSecrets`, `reseal()`) |
| `totp.js` | Two-factor authentication: authenticator codes (RFC 6238), backup codes |
| `updater.js` | Update in place: newer installer on the server's `/downloads.json`, download, SHA-256 check, silent install |
| `link.js` | Host ↔ window link of the system service (WebSocket on 127.0.0.1 with a secret) |
| `syshost.js`, `winhost.js`, `linuxhost.js` | System service per platform: state, turn on/off (UAC / pkexec), link file, console user; Windows input helper |
| `linux-supervisor.js` | Root supervisor: keeps the host on the display in front |
| `input/desk-helper.js` | Windows: input from a thread on the input desktop (sign-in, lock, UAC), Ctrl+Alt+Del |
| `winservice/beamdesk-service.exe` | Built Windows service (source in `native/winservice/`) |
| `autologin.js` | "Reachable after a restart": GDM automatic login through `pkexec` (`withAutoLogin()` edits `custom.conf`), lock the screen after such a start |
| `defaults.json` | Default server address baked into builds |
| `service.js` | Always reachable: systemd user unit on Linux (`Restart=always`), autostart `.desktop` without systemd, login item on Windows/macOS, Task Scheduler keep-alive task on Windows; `stopService()` |
| `files.js` | File access for transfers: listing, `.part` files, never overwrite, safe names |
| `audio-linux.js` | Makes the PulseAudio/PipeWire speaker monitor visible to Chromium during a session |
| `preload-main.js` | `window.native` API for the main (host) window |
| `preload-viewer.js` | `window.native` API for viewer windows |
| `icon.png` | App and site icon (smiling computer) |
| `input/index.js` | `InputController`: picks the platform backend, clamps coordinates, releases stuck keys and buttons |
| `input/x11.js` | Linux input via XTEST, cursor shapes via XFixes |
| `input/win32.js` | Windows input via `SendInput`, cursor shapes |
| `input/darwin.js` | macOS input via Quartz events (needs Accessibility permission) |
| `input/keymap.js` | `KeyboardEvent.code` → Linux evdev, Windows scancode, macOS key code |
| `capture/x11.js` | Fast Linux capture: XDamage tells what changed, XShm reads only those rows |
| `capture/convert.c` | BGRX → I420 conversion for changed rows (`npm run build:native`) |
| `capture/convert-x64.so` | The compiled converter for x64 Linux (committed) |

## `app/ui/` — every user interface (desktop windows, browsers, Android)

| File | Purpose |
| --- | --- |
| `index.html`, `home.js`, `home.css` | Desktop app main window: your ID and password, connect box, recent devices, settings, who is connected |
| `host.js` | The host side: accepts sessions, checks passwords, streams screen and sound, applies input, clipboard, files, chat. `MAX_SESSIONS = 16` |
| `broadcast.js` | Encode once, send to all ("studios"), per-viewer frame dropping and slow lane, bitrate control |
| `capture.js` | Screen capture shared by everything showing the same display: native (Linux) or Chromium's |
| `capture-worker.js` | Worker that pulls frames from the native capture at up to 60 fps |
| `viewer.html`, `viewer.js`, `viewer.css` | The viewer: password screen, toolbar, menus, keyboard, clipboard, files panel, chat, stats, notices |
| `view.js` | Fit, stretch, zoom steps, scrolling a zoomed picture |
| `touch.js` | Phone and tablet controls: trackpad gestures, on-screen key row, keyboard close arrow |
| `style.css` | Shared theme: black and white, light/dark variables, buttons, inputs, dialogs, animations |
| `fonts/` | Host Grotesk font (OFL licence) |
| `manifest.webmanifest` | Lets phones install the viewer as an app |

## `app/ui/shared/` — modules used by more than one UI

| File | Purpose |
| --- | --- |
| `remote-host.js` (in `app/ui/`) | The window's stand-in for `Host` when the service's host serves viewers |
| `app.html`, `app.js`, `app.css` (in `app/ui/`) | The phone app home: computers, settings |
| `signaling.js` | WebSocket to the server with automatic reconnect; `serverUrl()` turns any address into a `ws(s)://…/ws` URL |
| `presence.js` | Online/offline dots (`Presence` over a `watch` subscription, `dot()`), and `recent`: computers a browser connected to |
| `auth.js` | scrypt key, HMAC proofs bound to DTLS fingerprints, random passwords, `Lockout` |
| `rtc.js` | `tuneOffer` (start bitrate, stereo), `Serial` (one task at a time), clipboard in parts, connection path (direct/relay) |
| `transfer.js` | File transfer protocol over a data channel, `Pacer` that slows down when the round trip grows |
| `session.js` | `ViewerSession`: the viewer's whole connection logic without UI, including relay links for browser shares |
| `relay.js` | `RelayLink`: a viewer passing the picture on to another viewer; `preferH264` |

## `android/`

| File | Purpose |
| --- | --- |
| `AndroidManifest.xml` | Package `app.beamdesk`, Android 10+ (minSdk 29), internet permission |
| `src/app/beamdesk/UpdateReceiver.java` | Result of an in-app update (asks Android to confirm when needed) and reopening BeamDesk after it |
| `src/app/beamdesk/MainActivity.java` | WebView that opens `<server>/viewer.html`; asks for the server address if it cannot connect; file chooser; back button |
| `res/values/styles.xml` | Theme |
| `Dockerfile` | Android SDK build tools image |
| `build.sh` | Compiles, packages, signs `downloads/beamdesk_<version>.apk` (`npm run dist:android`) |

## Other folders

| Path | Purpose |
| --- | --- |
| `build/after-install.sh` | `.deb` post-install: `/usr/bin/beamdesk` link, setuid Chromium sandbox helper, restart the running service of signed-in users |
| `build/installer.nsh` | Windows uninstaller: removes the keep-alive task |
| `deploy/` | Self-hosting with Docker: `Dockerfile`, `docker-compose.yml` (server + Caddy HTTPS + coturn TURN), `turnserver.conf`, `.env.example` |
| `scripts/start.js` | `npm start` launcher (see [03-setup-and-run.md](03-setup-and-run.md)) |
| `downloads/` | Installers served by the website (Git LFS): `.deb`, `.exe`, `.apk` for 1.1.0 |
| `test/` | Unit tests (see [12-testing.md](12-testing.md)) |
