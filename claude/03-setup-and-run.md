# 3. Setup and running locally

## Prerequisites

| Tool | Why |
| --- | --- |
| Node.js 24 | Server, app, tests (`render.yaml` pins 24) |
| npm | Dependencies |
| git and **git-lfs** | Installers in `downloads/` are LFS files |
| Linux with X11, Windows or macOS | To run the desktop app as a host |
| gcc (Linux, optional) | Builds the fast pixel converter `app/capture/convert-<arch>.so` |
| Docker (optional) | Android build, self-hosted deployment |

## Clone

```bash
sudo apt install git-lfs        # or your platform's package
git lfs install
git clone https://github.com/Whose-luvv/BeamDesk.git
cd BeamDesk
npm install
```

The repository is private: you need access and a GitHub login or token. If
LFS files were not fetched, `downloads/*.deb|exe|apk` are small pointer files;
run `git lfs pull`.

## Run the server (website + connection server)

```bash
npm run server          # http://localhost:8420
```

Open http://localhost:8420 for the website, `/viewer.html` for the browser
viewer and `/share` to share a screen. Environment variables are listed in
[09-server-and-website.md](09-server-and-website.md); none are needed locally.

Local data: registered device IDs are saved in `data/devices.json` (ignored by
git).

## Run the desktop app from source

```bash
npm start
```

`scripts/start.js` launches Electron. Notes:

- Electron 45 downloads its binary separately; `start.js` runs the installer
  if it is missing.
- On recent Ubuntu, Chromium's sandbox is blocked for apps run from source
  (AppArmor). `start.js` adds `--no-sandbox` only in that case and says so.
  The `.deb` package keeps the sandbox on.
- On Render (`RENDER` env var set) `npm start` runs the server instead,
  because Render has no screen.

### Pointing the app at a server

In order of priority:

1. `--server=ADDRESS` on the command line (saved into the settings).
2. The address saved in the app's settings.
3. `app/defaults.json` (currently `beamdesk-7v2r.onrender.com`).

For testing only: `BEAMDESK_SERVER=ws://127.0.0.1:8420` overrides it without
saving, and `BEAMDESK_PROFILE=/some/dir` uses a separate settings folder, so
several app instances can run on one machine.

Address formats accepted anywhere: `host`, `host:port`, `http(s)://...`,
`ws(s)://...`. Local names and IPs default to `ws://...:8420`, public names to
`wss://`. See `serverUrl()` in `app/ui/shared/signaling.js`.

### The app can run its own server

Settings > "Run the server on this computer" starts the same server inside
the app (port 8420), for a home network without a separate machine.

## Run the tests

```bash
npm test
```

21 unit tests, about one second. See [12-testing.md](12-testing.md).

## Two machines on a home network

1. Machine A: `npm run server`.
2. Both machines: `npm start -- --server=<A's IP>`.
3. On the host, read the ID and password; on the other, enter them.

## Useful files you will not find in git

| Path | What | Created by |
| --- | --- | --- |
| `node_modules/` | Dependencies | `npm install` |
| `data/devices.json` | Device IDs known to a local server | the server |
| `dist/` | Built installers | `npm run dist:*` |
| `android/keys/` | **Android signing key and its password** | `npm run dist:android` (first time) |
| `android/res/mipmap-xxhdpi/` | App icon copied at build time | `android/build.sh` |
| `deploy/.env` | Self-hosting secrets | you, from `.env.example` |
| `venv/` | A local Python environment, not used by the project | — |
