# 6. The desktop app

Electron 45. The main process (`app/main.js`) is Node; the windows load
`app/ui/*` through a private `app://beamdesk` protocol. There is one hidden or
visible main window (the host and home screen) and one window per outgoing
connection (the viewer).

## Start-up (`start()` in `app/main.js`)

1. Load settings `beamdesk.json` from the user data folder (`app/config.js`).
   A damaged file is renamed `.broken` so unattended access still starts.
2. Server address: `--server=` argument, else settings, else
   `app/defaults.json`.
3. Packaged builds with "start at login" on register themselves
   (`app/service.js`).
4. Single instance: a second launch shows the existing window.
5. `--hidden` starts without a window (used at login).
6. Permissions are granted only to `app://beamdesk` pages and only for media,
   screen capture, full screen, pointer and keyboard lock, clipboard writing.
7. Tray icon, display change events, wake-from-sleep event (reconnects).

Chromium switches set for low delay: zero playout delay field trials,
no background throttling, no "occluded window" throttling, autoplay allowed,
`GetDisplayMediaRequiresUserActivation` off.

## Staying reachable (`app/service.js`)

- **Linux with systemd:** a user unit `~/.config/systemd/user/beamdesk.service`
  runs `beamdesk --hidden --service` in the graphical session with
  `Restart=on-failure`. Opening the app by hand while the unit exists hands
  over to systemd so it stays supervised.
- **Linux without systemd:** an autostart `.desktop` file.
- **Windows and macOS:** a login item with `--hidden`.

The computer must be on, logged in (the login screen cannot be controlled)
and online. A locked screen works.

## Settings (`app/config.js`)

`server, deviceId, token, name, salt, accessKey, embeddedServer, embeddedPort,
startAtLogin, askBeforeConnect, allowControl, allowClipboard, allowFiles,
allowAudio, devices[]`. Secrets (permanent password key, remembered
passwords) are sealed with the OS keychain (`safeStorage`); without one they
are stored with a `raw:` prefix. The file is written atomically with mode 600.

## Passwords

- **One-time password:** 8 characters from an alphabet without look-alikes,
  new after every session (`randomPassword`, `app/ui/shared/auth.js`).
- **Permanent password:** at least 10 characters, stored only as its scrypt
  key (`accessKey`).
- **Lockout:** after 5 wrong tries, 1 minute, doubling up to 1 hour.
- **Ask before connect:** optional; the viewer sees "Waiting for the other side
  to accept".

## Screen capture (`app/ui/capture.js`, `app/capture/`)

- **Linux/X11:** own capture in a worker (`capture-worker.js` + `capture/x11.js`
  via koffi). XDamage reports changed areas; only those rows are read via
  shared memory and converted to I420 by `convert-<arch>.so`. Up to 60 fps,
  the pointer is never in the picture (the viewer draws it).
- **Everything else:** Chromium's `getDisplayMedia`, with the main process
  picking the right screen (`setDisplayMediaRequestHandler`).
- **Wayland:** capture works through the portal but control does not, so the
  host is view only.

## Encoding and sending (`app/ui/broadcast.js`)

- One **studio** per (display, quality, codec, lane). A studio is a peer
  connection that encodes but never sends; its encoded frames are copied into
  every viewer's connection (`createEncodedStreams`).
- **Quality presets** (`QUALITY`): `speed` 12 Mbit/s and at most 900 px high;
  `balanced` 30 Mbit/s full size (default); `sharp` 60 Mbit/s full size,
  tuned for detail.
- **Codec:** H.264 where the graphics chip encodes it, else VP8. Temporal
  layers (L1T3) let a slow viewer get every 2nd or 4th frame.
- **Per viewer:** twice a second the send queue is measured; above 60 ms the
  viewer drops a frame layer, below 15 ms it gets it back. A viewer far behind
  the others for 2 s moves to a low-bitrate "slow" studio.
- **Bitrate:** fitted to the slowest viewer in the main lane, up to the
  preset's maximum. A viewer's estimate (`Capacity`) normally rises only when
  the rate is being used; it also rises when the encoder is starved (QP above
  `STARVED_QP`, or fewer than 60 % of captured frames encoded), because a
  starved encoder skips frames and never uses its rate. That rise stops at
  85 % of the last rate that overfilled the line (`ceiling`). There is deliberately no "what the content needs" ceiling:
  the encoder already spends little on a still screen, and such a ceiling
  (removed 2026-12-21) blurred every scroll to QP 44–60 for seconds.

This is why ping stays low with many viewers: the app lowers frame rate rather
than letting the picture fall behind.

## Input (`app/input/`)

The viewer sends key codes (`KeyboardEvent.code`) and positions as fractions
of the display. `InputController` maps them to native calls:

- Linux: XTEST (needs X11; on Wayland control is refused with an explanation).
- Windows: `SendInput` (cannot control administrator windows or send the real
  Ctrl+Alt+Del: Windows forbids it for normal programs).
- macOS: Quartz events (needs the Accessibility permission).

Every pressed key and button is tracked and released when a session ends or
the viewer sends `release`, so nothing stays stuck.

## Sound

- Linux: `app/audio-linux.js` publishes the speaker monitor under the name
  `BeamDesk-System-Audio` during a session so Chromium can capture it.
- Windows: loopback capture through `getDisplayMedia`.
- macOS: not supported.

## Files and clipboard

`app/files.js` lists folders (drive letters on Windows), writes incoming files
as `<name>.part` and renames when complete, never overwrites (adds ` (1)`),
and cleans file names. Clipboard is text only; long text is sent in parts.

## Limits

`MAX_SESSIONS = 16` (`app/ui/host.js`). The 17th viewer is told "This computer
already has 16 people connected". `AUTH_TIMEOUT` 3 minutes to type the
password; a lost connection is kept 60 s.

**Note:** installed apps carry their own copy of `app/ui/`. A change here only
reaches desktop users with a new installer. Apps older than 1.0.3 still allow 8.
