# 8. Sharing a screen from the browser (`/share`)

Code: `server/site/share.html`, `server/site/share.js` (host side),
`app/ui/shared/session.js` + `relay.js` (viewer side), and the `share`,
`unshare`, `link`, `unlink`, `lsignal` handlers in `server/index.js`.

## What the user sees

1. Open `/share`, press **Start sharing**, pick a screen, window or tab
   (`getDisplayMedia`, sound optional).
2. The page shows an ID, a password, a countdown, a preview, who is watching,
   chat and "send a file to everyone watching".
3. Others connect with the ID and password from any browser or app.

It is **watch only**: a web page cannot move the real mouse or type on its
own computer. Phones and tablets cannot share their screen from a browser.

## ID and password rules

| Rule | Where |
| --- | --- |
| New ID and password each time the page opens (new random token) | `$('start').onclick` |
| New ID and password every 10 minutes while nobody is connected (`ROTATE_MS`) | the 1-second timer at the end of `share.js` |
| Kept while anyone is connected or typing the password | same timer: `if (sessions.size) restartClock()` |
| New password (same ID) when the last viewer leaves | `Viewer.close()` |
| No permanent password | by design |
| ID ends with the tab, **Stop sharing**, or 30 s after the socket drops | server `releaseShare`, `SHARE_GRACE_MS` |
| ID never saved on the server | `shares` map in memory only |
| A device cannot take a share's ID, a share cannot be a device | server `register` / `share` |

## Live status

- A closed viewer tab disappears within a few hundred ms (its data channel
  closes).
- A viewer that goes quiet (no ping for 3 s, `LOST_AFTER`) is shown as
  "lost"; after 20 s (`DROP_AFTER`) it is disconnected.

## The relay tree: up to 150 viewers with no media server

One browser cannot encode and upload 150 copies of a screen, and a media
server would cost money. So the viewers pass the picture on:

```
sharing tab ─┬─ viewer A ─┬─ viewer E ─┬─ …
             │  (direct)  ├─ viewer F  └─ …
             │            └─ viewer G
             ├─ viewer B
             ├─ viewer C
             └─ viewer D          4 direct, then 12, 36, 108  = 160 places
```

| Constant (`share.js`) | Value | Meaning |
| --- | --- | --- |
| `MAX_PEOPLE` | 150 | Person 151 gets "This computer already has 150 people connected" |
| `DIRECT` | 4 | Viewers the sharing tab sends to itself |
| `FANOUT` | 3 | Viewers each computer passes the picture to |
| `OLD_DIRECT` | 8 | Older viewers without relay support get it directly, up to 8 direct in all |

How it works:

1. After `welcome`, `placeAll()` gives each new viewer a place: a free direct
   slot, otherwise under the shallowest relay-capable viewer with a free slot
   (`place()`).
2. For a viewer under another viewer, the sharing tab sends
   `link {parent, child}` to the server; the server tells both viewers;
   they build their own peer connection (`RelayLink`) and the parent forwards
   the tracks it receives.
3. Each viewer is told `feed {from, depth}` so it knows where its picture
   comes from (shown in its stats).
4. **Someone leaves or goes quiet:** `takeOut()` moves a bottom viewer (one
   that passes to nobody) into the empty place and hangs the orphans under it,
   so the tree does not get deeper. Everyone has a moving picture again within
   about 2 s.
5. **No free place** (many phones, few computers): that viewer is told
   "no free place … it starts when someone leaves" and is placed as soon as
   possible.

Chat, ping, password and the people list always stay directly between each
viewer and the sharing tab; only the picture and sound go through the tree.

### Quality

- Direct copies: up to 1080p (`setQuality()`), H.264 first when the browser
  can encode it (`h264First()` reorders the viewer's offer), VP8 otherwise.
  If more than 4 are direct (old viewers), they drop to 720p and 6 Mbit/s.
- A viewer passing the picture on: up to 6 Mbit/s, 30 fps, H.264 first,
  `degradationPreference: 'balanced'`, so a computer that cannot keep up
  sends a smaller picture rather than a stuttering one, without slowing its
  own picture.
- The link's start bitrate is applied on the sending side (`tuneOffer` on the
  answer), otherwise WebRTC starts at 0.3 Mbit/s and the picture shrinks.

### Sound

Sent to every direct viewer when shared; viewers keep it muted until they press
**Sound**, and pass it on with the picture.

### Costs and risks

- Each step adds roughly 40 ms on the same machine, plus the network delay
  between those two viewers in real life (expect 0.2–0.5 s three steps down).
- Forwarding one copy costs a computer about half a CPU core in software;
  much less with hardware H.264.
- **Trust:** a viewer that passes the picture on could alter what the viewers
  below it see. Everyone has the password anyway; share it only with people you
  trust.
- Viewers that cannot reach each other directly (strict networks) need TURN.

Measured results: [14-performance-and-limits.md](14-performance-and-limits.md).
