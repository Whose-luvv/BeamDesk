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

"Always reachable" (`startAtLogin`, on by default) means: running from
sign-in on, and back by itself whenever it is closed, quit, killed or crashes.
Turning the setting off (Settings, or the tray's "Turn off remote access…",
which asks first) is the only way to stop it.

- **Linux with systemd:** a user unit `~/.config/systemd/user/beamdesk.service`
  runs `beamdesk --hidden --service` in the graphical session with
  `Restart=always` (2 s). Quit, `kill`, End process or a crash: back online in
  about 3 s. Logging out, shutting down and `systemctl stop` do not restart it;
  turning it off runs `systemctl --user stop` (`stopService()`). Opening the
  app by hand while the unit exists hands over to systemd so it stays
  supervised. Installing a new `.deb` restarts the unit for every signed-in
  user who has it enabled (`build/after-install.sh`), so the new version runs
  at once.
- **Linux without systemd, Windows, macOS:** a login item (autostart
  `.desktop` on Linux) with `--hidden`; quitting relaunches a hidden copy
  (`will-quit` in `main.js`, not while the session ends).
- **Windows also:** a Task Scheduler task "BeamDesk keep reachable" in the
  user's own scheduler (no admin), only while the BeamDesk Windows service
  is not installed (it keeps the computer reachable itself): at sign-in and
  every 5 minutes, also on battery, no time limit. A second copy exits at once
  (single instance), but Windows shows the busy cursor while any program
  starts, so not more often. The uninstaller removes it
  (`build/installer.nsh`).
- Nothing on Windows may start programs every few seconds (busy cursor next
  to the pointer): the service starts the host with `STARTF_FORCEOFFFEEDBACK`,
  and the host writes its link file through the Windows API, not `icacls`.
- A test profile (`BEAMDESK_PROFILE`) gets its own unit name
  `beamdesk-<hash>.service` with its profile and display in `Environment=`,
  so tests never touch the real unit. `--no-sandbox` is kept in the unit when
  the app was started with it.

### After a restart

After a restart the computer waits at the login screen, where no user program
can run, so BeamDesk starts only once someone signs in. On Linux with GDM
(Ubuntu) Settings offers **"Reachable after a restart too"** (`app/autologin.js`):

- Turns on GDM automatic login for this user in `/etc/gdm3/custom.conf`
  (`[daemon] AutomaticLoginEnable=true`, `AutomaticLogin=<user>`), written with
  `pkexec install`, so it asks for the administrator password once. Every
  other line stays as it was; turning it off removes the two lines.
- After such a start (uptime under 10 min, once per session, marker in
  `$XDG_RUNTIME_DIR`) BeamDesk locks the screen at once (`loginctl
  lock-session`, GNOME's ScreenSaver as fallback). The computer is reachable;
  whoever sits at it still needs the password. The lock screen can be seen
  and typed into remotely on X11.
- The keychain stays locked after an automatic login, and asking it would
  freeze BeamDesk until somebody typed the password at the computer. So the
  secrets move out of the keychain (`plainSecrets`, `Config.reseal()`) while it
  is still open, into the settings file (mode 600). Turning the option off
  moves them back.

On Windows the lock screen is a secure desktop that a user program can neither
see nor control, so BeamDesk does not lock it; Settings says to use Microsoft's
Autologon tool for automatic sign-in instead (the desktop is then open).
Reaching a computer that sits at the login screen would need a system service
(as TeamViewer has); see the roadmap.

The computer must be on and online. A locked screen works on Linux/X11.

### Sign-in screen, lock screen and UAC: the system service (1.1)

Like AnyDesk, BeamDesk can run before anyone signs in. A system service runs
a hidden host with system rights; viewers connect to that host at every
screen. The signed-in person's BeamDesk window becomes only its face.

| | Windows | Linux (GDM) |
| --- | --- | --- |
| Service | `BeamDesk` (LocalSystem), `native/winservice/beamdesk-service.c`, built with MinGW (`native/winservice/build.sh`), shipped as `resources/beamdesk-service.exe` | `beamdesk-system.service` (root), written by the `.deb`, runs `app/linux-supervisor.js` as plain Node inside the BeamDesk binary |
| Host | `BeamDesk.exe --system-host --no-sandbox` as SYSTEM in the console session, in a job object; restarted when it exits or the console session changes | `beamdesk --system-host --no-sandbox` as root on the display in front (`loginctl`: GDM's login screen or the signed-in Xorg session), moved when that changes (a viewer then reconnects) |
| Covers | Sign-in screen after a restart, Windows+L lock screen, UAC prompts, Ctrl+Alt+Del (`SendSAS`, policy `SoftwareSASGeneration=1` set by the installer) | Login screen after a restart (needs `WaylandEnable=false`, set when turned on), lock screen |
| On by default | Yes (per-machine installer) | No: Settings → "Also at the sign-in and lock screen" (pkexec) |
| Data | `%ProgramData%\BeamDesk` (SYSTEM and Administrators only) | `/var/lib/beamdesk` |

How it fits together (`app/main.js`: `SYSTEM_HOST`, `FRONTEND`):

- **Host** (`--system-host`): own settings folder; no tray, no window shown;
  the same `index.html`/`home.js` runs hidden and reports password, sessions,
  chat and questions (`publish()`), and takes orders (`onCommand`).
- **Link** (`app/link.js`): WebSocket on 127.0.0.1 with a random secret in a
  file only the signed-in person can read (Windows: `link.json`, created with
  a DACL for SYSTEM, administrators and the signed-in person's SID from
  `WTSQueryUserToken`; Linux: `/run/beamdesk/link-<uid>.json`, mode 400, owned by
  them, in a root-only folder). One window at a time.
- **Window** (FRONTEND, chosen at start when the service is installed and not
  disabled): shows the host's ID, password, sessions and "ask before
  connecting" (`app/ui/remote-host.js` stands in for `Host`), changes its
  settings, and keeps a copy of its ID and password so it can take over with
  the same ID if the service is turned off. Until the host answers it shows
  that kept copy (ID, server), never an empty server.
- **Fallback:** if the host does not answer for 25 s (`FALLBACK_MS`), the
  window serves viewers itself, as before the service existed (`switchMode`
  in `app/main.js` makes the window again in the other mode). The status line
  says why the service did not answer. It keeps trying the link every 10 s and
  hands back once the host answers, but not while someone is connected to the
  window. If both registered the ID, the service's host takes it back 30 s
  after being replaced; the window then just says "Reachable through the
  BeamDesk service".
- **ID:** the host has none of its own; the first window that connects hands
  over its ID, token and permanent password (`adopted`).
- **Files and clipboard** run in the window, as the signed-in person, never as
  SYSTEM or root. Nobody signed in: "Files can be used once someone has signed
  in on this computer." The host-side "Send file" button is hidden in the
  window.
- **Input on Windows** runs in `app/input/desk-helper.js` (plain Node), whose
  thread follows the input desktop (`OpenInputDesktop`/`SetThreadDesktop`);
  the main process owns windows and cannot. Capture uses Chromium's GDI/DXGI
  capturers, which switch desktops; Windows Graphics Capture is turned off for
  the host.
- **No SYSTEM UI:** no window, file dialog or file access runs as SYSTEM, so
  the service cannot be used to gain rights on the computer.
- **Turning it off:** Settings checkbox or "Always reachable" off in the
  window → `sc stop`/`start= disabled` (UAC) or `systemctl disable --now`
  (pkexec); BeamDesk restarts in its normal role.
- **Test mode:** `BEAMDESK_LINK_DIR` (and `BEAMDESK_SYSTEM_DIR`,
  `BEAMDESK_SESSION_UID`) run both roles on Linux as a normal user.

## Settings (`app/config.js`)

`server, deviceId, token, name, salt, accessKey, embeddedServer, embeddedPort,
startAtLogin, plainSecrets, askBeforeConnect, allowControl, allowClipboard, allowFiles,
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
- **Two-factor authentication** (`app/totp.js`, Settings): when on, every
  connection needs, after the password, a 6-digit code from an authenticator
  app (TOTP, RFC 6238: SHA-1, 30 s, ±1 step) or one of 8 one-use backup
  codes. The phone needs no internet; the computer checks with its clock.
  Setup shows a QR code (`qrcode-generator`, made in the main process) and
  the key, and is confirmed with a code. Kept: `totpSecret` (sealed),
  `backupCodes` (SHA-256 only), `totpUsed` (last step, so no code works
  twice). Only the main process checks codes (`2fa:check`); wrong codes count
  for the lockout, a reused one does not. With the system service, the host
  keeps it and the window sets it up there (`2fa` over the link) and keeps a
  copy (`2fa:secrets`) for when it stands in.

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
