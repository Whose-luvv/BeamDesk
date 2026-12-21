# 14. Performance and limits

All numbers were measured in December 2026. Host and viewers ran on one
32-core Linux test machine (headless Chrome, software video encoding), so
network distance is not included and CPU figures are higher than on real PCs
with hardware encoders.

## Every limit in the code

| Limit | Value | Where |
| --- | --- | --- |
| Viewers per desktop host | 16 | `MAX_SESSIONS`, `app/ui/host.js` (apps older than 1.0.3: 8) |
| Viewers per browser share | 150 | `MAX_PEOPLE`, `server/site/share.js` |
| Direct copies from a sharing tab | 4 (8 if older viewers need it) | `DIRECT`, `OLD_DIRECT` |
| Copies each viewer passes on | 3 | `FANOUT` |
| Links one viewer may give (server check) | 8 | `link` handler |
| Time to type the password | 3 min | `AUTH_TIMEOUT` |
| Session kept after a socket drop | 60 s | `SESSION_GRACE_MS` |
| Share ID kept after a socket drop | 30 s | `SHARE_GRACE_MS` |
| Share viewer marked lost / dropped | 3 s / 20 s | `LOST_AFTER`, `DROP_AFTER` |
| Share ID rotation when idle | 10 min | `ROTATE_MS` |
| Connect attempts per address | 200 / min | `connectLimit` |
| New device IDs per address | 20 / hour | `newIdLimit` |
| New share IDs per address | 60 / hour | `shareLimit` |
| Feedback per address | 5 / hour | `feedbackLimit` |
| WebSocket message size | 256 KB | `maxPayload` |
| Chat message | 4,000 characters | host and viewer |
| Ping interval | 250 ms | `session.js` |

## Server (Render free plan, Singapore)

| Open connections | Reply time median | p95 |
| --- | --- | --- |
| 1 | 126 ms | 132 ms |
| 1,000 | 106 ms | 118 ms |

The ~110–150 ms is the distance from the test machine to Singapore, not load.
The server only matters while devices connect; it is not in the path of
video or ping afterwards.

## Desktop app host, 1080p

| Viewers | Ping median / worst p95 | Frame rate |
| --- | --- | --- |
| 1 | 2 / 4 ms | 54 fps (scrolling text) |
| 5 | 3 / 6 ms | 30 fps |
| 8 | 5 / 16 ms | 29 fps |
| 8, full-screen video | 6 / 20 ms | 24 fps |
| 12 | 5–9 / 31–47 ms | 16–18 fps |
| 16 (live server) | 7–13 / 50–53 ms | 15–16 fps |

Above about 8 viewers the app halves frame rates rather than let the picture
fall behind (per-viewer send queue above 60 ms → fewer frames). In real use
the host's **upload speed** is the limit first: 16 viewers at 1080p need
roughly 60–100 Mbit/s upload.

## Browser share before the relay tree (each viewer a separate encode)

Worst-case full-motion screen at 1080p: 1–2 viewers 30 fps, 3 viewers 27 fps,
5 viewers 18 fps, 8 viewers 6 fps (ping stayed under 100 ms). This is why the
tree exists.

## Browser share with the relay tree, 150 viewers (live site)

Screen 320×180 at 15 fps so that one machine could run 150 viewers:

| Position | People | Ping p95 | Picture delay median |
| --- | --- | --- | --- |
| From the sharer | 4 | 8 ms | 51 ms |
| 1 step | 12 | 7 ms | 64 ms |
| 2 steps | 36 | 6 ms | 86 ms |
| 3 steps | 98 | 7 ms | 113 ms |

All 150 connected within 15 s; person 151 refused with the right message;
after a forwarding viewer left, everyone had a moving picture again within
2 s. At 1080p, a forwarded picture stayed 1920×1080 at ~23 fps and forwarding
one copy cost that computer about half a core extra.

## What determines ping and smoothness in real life

1. Distance and quality of the network path between the two devices
   (same city 10–40 ms; India–Europe ~150 ms, whatever the software).
2. Host upload speed and CPU (encoding).
3. Viewer download speed and CPU (decoding).
4. Whether a TURN relay is in the path (adds the relay's distance).

The server's location and plan do not affect ping once connected.
