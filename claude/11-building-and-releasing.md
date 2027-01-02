# 11. Building installers and releasing

## Who gets a change, and how

| Where the code runs | How users get a change |
| --- | --- |
| Server, website (`server/`) | Push to `main` → Render deploys (≈2 min) |
| Browser viewer, `/share`, everything in `app/ui/` **when loaded from the website** | Same push; users reload the page |
| Android app | Same push: it loads `/viewer.html` from the server. A new APK is only needed for changes in `android/` |
| iPhone home-screen app | Same push |
| **Desktop app (Linux, Windows, macOS)** | **Only with a new installer.** It bundles `app/` including `app/ui/` |

So after changing `app/ui/host.js`, `app/ui/viewer.js`, `broadcast.js`,
`app/main.js` and so on, desktop users keep the old behaviour until you
release a new version. Example: the 16-viewer limit and the "computer is full"
message came with 1.0.3; installed 1.0.2 apps still allow 8 and show a
generic message.

## Building

| Command | Output | Where to run |
| --- | --- | --- |
| `npm run dist:linux` | `dist/beamdesk_<ver>_amd64.deb` | Linux (also builds `convert-<arch>.so`, needs gcc) |
| `npm run dist:win` | `dist/beamdesk_<ver>_x64.exe` (NSIS, one click, per user) | Windows, or Linux with Wine |
| `npm run dist:android` | `downloads/beamdesk_<ver>.apk` | Anywhere with Docker |
| `npm run dist:mac` | `dist/*.dmg` | Only on a Mac (never built so far) |

electron-builder settings are in `package.json` → `build`. The `.deb`
depends on the usual GTK/NSS/X11 libraries and `pulseaudio-utils`, and runs
`build/after-install.sh` (creates `/usr/bin/beamdesk`, makes the Chromium
sandbox helper setuid).

### Android signing

`android/build.sh` creates `android/keys/release.jks` and
`android/keys/password` the first time. **Back them up somewhere safe and
never commit them** (they are git-ignored). Android only installs an update
over an existing app if it is signed with the same key. Lose the key and
every user must uninstall and reinstall.

## Release checklist

1. Bump `version` in `package.json` (for example 1.0.3). The APK version code
   is derived from it.
2. Check `app/defaults.json` has the right server address.
3. `npm test`.
4. Build: `npm run dist:linux`, `npm run dist:win`, `npm run dist:android`.
5. Create a GitHub release tagged with the version (for example `v1.3.1`) and
   attach the `.deb`, `.exe` and `.apk` there. **Do not** commit them to
   `downloads/`: Render's free plan only includes 5 GB of bandwidth a month,
   and these files are 100+ MB each, so serving them straight from Render
   exhausts it in a few dozen downloads and suspends the whole site. The
   server reads the newest release of `RELEASE_REPO` and redirects downloads
   to GitHub instead, which has no such limit.
6. Update `server/release.json` (names, sizes, times, SHA-256, links) to the
   new release and push it. The server offers it while GitHub refuses its API
   calls: 60 an hour per address, and Render's free services share theirs, so
   without it the download tabs are empty (happened on 2027-01-03). `npm test`
   fails when its version differs from `package.json`.
7. Check the site's download tabs show the new version and sizes (from
   `/downloads.json`, filled in from the GitHub release), install on a test
   machine, connect to it.
8. Update the fallback version string in `docs/site.js` (`files.ubuntu?.name
   || 'beamdesk_<ver>_amd64.deb'`) to match. It is only shown if the live
   `/downloads.json` fetch fails, but should still name the current release.

Installed apps do not update themselves; users download and install the new
version (the `.deb` and `.exe` install over the old one, settings are kept).

## Updates in place

Installed apps check the server's `/downloads.json` (desktop: at start and
whenever it reconnects to the server, which happens to every app within
seconds of a deploy because the server restarts; also every 30 minutes and
when the window opens, `app/updater.js`; Android: on the app home, `app/ui/app.js`).
When it lists a newer installer for their platform, they show an "Update
BeamDesk" window that Escape or Back does not close. "Update now":

- **Windows:** downloads the `.exe`, checks its SHA-256, runs it silently
  (`/S --updated --force-run`) after one administrator approval; the
  installer closes BeamDesk and starts the new one.
- **Ubuntu** (installed from the `.deb` under `/opt/BeamDesk`): downloads and
  checks the `.deb`, installs it with `pkexec apt-get install`; the package
  restarts BeamDesk.
- **Android 1.2.1+:** the bridge's `installUpdate(name, sha256)` streams the
  APK into a `PackageInstaller` session, checks it and commits. Android asks
  once; on Android 12+ later updates need no confirmation, as BeamDesk is then
  the installer of record (`setRequireUserAction`,
  `UPDATE_PACKAGES_WITHOUT_USER_ACTION`). `UpdateReceiver` opens the new
  version (`MY_PACKAGE_REPLACED`), where Android allows it. Older apps save the APK to
  Downloads through the file bridge, to open from there.

Apps before 1.2.0 (desktop) have no updater: they need one manual install.
So a release is only offered once its installer is in `downloads/` (or the
GitHub release) and its name carries the version, as `npm run dist:*` makes it.
Testing: `BEAMDESK_UPDATE_TEST=1` checks from an unpacked app and
`BEAMDESK_UPDATE_DRYRUN=1` stops after the download and checksum.

**Windows build:** Koffi's JavaScript and its native module
(`@koromix/koffi-win32-x64`) must be the same version, or Koffi refuses to
load ("Mismatched native Koffi modules") and Windows input and the service
break. `dist:win` installs the native module at Koffi's own version, and a
test checks it before every commit.

## Version history

| Version | Content |
| --- | --- |
| 1.0.0 | First release |
| 1.0.1 | Apps connect to the live server by default (`app/defaults.json`) |
| 1.0.2 | Black and white theme, new logo, font and animations |
| 1.0.3 | Sharp picture while the screen moves (bitrate follows the connection, no "content needs" ceiling); 16 viewers on the desktop host, "computer is full" message, relay support and keyboard arrow in the bundled viewer |
| 1.0.4 | The bitrate rises when the encoder is starved during heavy screen changes, instead of staying stuck low (blur, skipped frames, delay); stays below the rate that last overfilled the line |
| 1.0.5 | Always reachable: back by itself after quit, kill or crash (systemd `Restart=always`, relaunch, Windows keep-alive task); `.deb` upgrade restarts it; "Reachable after a restart too" on Ubuntu (automatic login + lock); green/red online dots for saved computers |
| 1.1.0 | Sign-in and lock screen: Windows service (per-machine installer, UAC once), Ubuntu login-screen service (optional); BeamDesk window as the host's face; phone app home (computers, settings, Android saved passwords) |
| 1.1.1 | Android only: full screen with a pull-down toolbar drawer, Disconnect returns to the app home |
| 1.2.0 | "Update BeamDesk" pop-up with one-tap update (Windows, Ubuntu, Android); the window never asks for a server while the service starts, and serves viewers itself if the service does not answer |
| 1.2.1 | Windows fixed: Koffi's native module matched again (input, the service's link and the sign-in screen work); no busy cursor (no keep-alive task with the service, no `icacls`, service starts the host without launch feedback); Android updates install through Android's installer session and BeamDesk opens again |
| 1.3.0 | Two-factor authentication: authenticator-app code (or backup code) on every connection, set up with a QR code in Settings |
| 1.3.1 | One white viewer pointer that takes the remote's shape (text, hand, resize...) and grows while moving; the update card shows right after a release (checks on reconnect, every 30 min, on window open) (current installers) |
