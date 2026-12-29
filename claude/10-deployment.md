# 10. Deployment

## The live deployment: Render

| Setting | Value (from `render.yaml`) |
| --- | --- |
| Service | `beamdesk`, type web, runtime Node 24 |
| Plan | free |
| Region | Singapore |
| Build | `npm ci --omit=dev --ignore-scripts` |
| Start | `npm run server` |
| Health check | `/health` |
| URL | https://beamdesk-7v2r.onrender.com |
| Env | `NODE_VERSION=24`, `RELEASE_REPO=Whose-luvv/BeamDesk`, `CLIENT_IP_HEADER=cf-connecting-ip`, `TRUST_PROXY=1`; `RELEASE_TOKEN`, `TURN_URLS`, `TURN_USERNAME`, `TURN_PASSWORD` are set in the dashboard (`sync: false`), currently none of the TURN ones |

**Deploying = pushing to `main`.** Render builds and switches over in about
100–120 s. Check that it is live by comparing a served file with the repo:

```bash
curl -s https://beamdesk-7v2r.onrender.com/site/share.js | cmp - server/site/share.js && echo live
```

Free-plan facts to keep in mind:

- The instance has little CPU and RAM and the disk is wiped on each deploy
  (device IDs re-register by themselves).
- A free web service sleeps after a while without traffic; the first request
  then takes a few seconds. Connected hosts keep it awake with their sockets.
- Every deploy or restart drops all WebSocket connections; clients reconnect
  automatically within seconds.
- Render cannot run a TURN relay (no UDP).

Recommended before many users: the Starter plan (more CPU, no sleep, a disk
for `devices.json`). Measured server capacity:
[14-performance-and-limits.md](14-performance-and-limits.md).

## Installers: served from GitHub, not Render

Installers are attached to a GitHub release, not committed to `downloads/`.
Render's free plan only includes 5 GB of bandwidth a month, and each
installer is 100+ MB, so serving them straight from Render exhausted the
quota in a few dozen downloads and suspended the whole workspace (hit on
2026-12-29). The server reads `RELEASE_REPO`'s newest release and redirects
`/downloads/<file>` there instead; GitHub's own bandwidth has no such cap.
The repo is public (since the same date), so no `RELEASE_TOKEN` is needed.

`.gitattributes` still lists `downloads/*.deb, *.exe, *.apk` as Git LFS
files, in case anything is ever committed there again — install `git-lfs`
before cloning or pushing, or such a file becomes a pointer, not its
content.

## Your own server with Docker (`deploy/`)

For a server you control (any small Linux VPS with a public IP and a domain):

```bash
cd deploy
cp .env.example .env        # DOMAIN, PUBLIC_IP, TURN_SECRET (openssl rand -hex 32)
docker compose up -d --build
```

This runs three containers:

| Container | Role |
| --- | --- |
| `server` | BeamDesk server (`deploy/Dockerfile`, Node 24 Alpine), data in a volume, `downloads/` mounted read-only |
| `caddy` | HTTPS certificate and reverse proxy for `DOMAIN` |
| `turn` | coturn TURN relay with time-limited credentials from `TURN_SECRET`; refuses to relay into private networks |

Open ports 80 and 443 (TCP), 3478 (TCP and UDP), 49160–49360 (UDP). Devices
then use `DOMAIN` as their server address.

## TURN: the missing piece for strict networks

About 10–20 % of devices (mobile data, office firewalls, carrier-grade NAT)
cannot connect directly. Without TURN they see "No network path to the device
was found". Options:

1. Run coturn yourself (as in `deploy/`), on a VPS with plenty of traffic
   included, then set `TURN_URLS` and `TURN_SECRET` on the server.
2. A hosted TURN service (Cloudflare, metered.ca, …): set `TURN_URLS`,
   `TURN_USERNAME`, `TURN_PASSWORD` in Render.

No code change is needed for either. TURN traffic costs bandwidth, which is
the real running cost of a remote desktop service.

## Scaling notes

- One Node process holds thousands of idle sockets; 1,000 were measured on the
  free plan with no slowdown. Signaling is only a burst at connection time.
- After connecting, ping and picture quality depend only on the two devices
  and their internet connections, not on the server.
- State is in memory in one process. Several server instances would need
  shared state (for example Redis) or routing by ID; not needed until well
  beyond 10,000 hosts online at once.
