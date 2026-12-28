# 5. Protocols

All messages are JSON objects with a type field `t` unless stated otherwise.
Unknown or malformed messages get `{t:'error', code:'bad-request'}` from the
server and are ignored by peers.

## 5.1 Server WebSocket (`/ws`)

Client code: `app/ui/shared/signaling.js` (reconnects with growing delays up to
15 s, sends `ping` every 4 minutes). Server code: `handlers` in
`server/index.js`.

### Client → server

| `t` | Fields | Sent by | Effect |
| --- | --- | --- | --- |
| `register` | `token` (32–128 chars), `id`? | desktop host | Claims `id` if `sha256(token)` matches, else gets a new ID. Saved in `devices.json` |
| `share` | `token`, `id`? | `/share` tab | Short-lived ID for a browser share; same token + id gets the same ID back after a network drop. Never saved |
| `unshare` | — | `/share` tab | Ends the share ID and its sessions |
| `connect` | `to` (ID) | viewer | Creates a session; error `offline` if no such host online |
| `resume` | `sid`, `key` | viewer | Picks a session up again on a new socket (network change) |
| `signal` | `sid`, `data` | both | Relayed to the other side of the session (`data` = `{sdp}` or `{cand}`) |
| `end` | `sid`, `reason`?, `max`? | both | Ends the session. Only a host may send `reason:'full'` with its limit `max` |
| `link` | `parent` (sid), `child` (sid) | `/share` host | Asks viewer `parent` to pass its picture to viewer `child` (both must be this host's sessions; a parent may give at most 8) |
| `unlink` | `child` | `/share` host | Removes the link that feeds `child` |
| `lsignal` | `lid`, `data` | viewers | Relayed between the two viewers of a link |
| `ping` | — | anyone | Keeps the socket alive; no answer |
| `watch` | `ids` (up to 100 IDs) | saved-computer lists | Follow which of these IDs are online (the dots); each call replaces the last list. 30 calls a minute per address |

### Server → client

| `t` | Fields | Meaning |
| --- | --- | --- |
| `registered` | `id` | Your ID |
| `shared` | `id` | Your share ID |
| `replaced` | — | Another socket took over your ID |
| `session` | `sid`, `key`, `ice` | (to viewer) Session created; `key` allows `resume`; `ice` = ICE servers |
| `incoming` | `sid`, `ice` | (to host) Someone wants to connect |
| `resumed` | `sid` | Resume worked |
| `signal` | `sid`, `data` | From the other side |
| `ended` | `sid`, `reason`, `max`? | Session over: `closed`, `replaced`, `timeout`, or `full` (with the host's limit) |
| `link` | `lid`, `give`, `ice` | (to viewers) `give:true`: pass your picture on; `give:false`: receive it on this link |
| `lsignal` | `lid`, `data` | From the other viewer of the link |
| `unlinked` | `lid` | The link is gone |
| `presence` | `states` (`{ id: true/false }`) | Answer to `watch` with every listed ID, then one message per change: true when an ID registers or shares, false when its socket goes. A second copy taking over an ID is no change |
| `error` | `code` | `bad-request`, `rate-limited`, `offline`, `no-session` |

Sessions survive a dropped socket for 60 s (`SESSION_GRACE_MS`); a share ID
for 30 s (`SHARE_GRACE_MS`). The server pings every socket every 15 s and
drops dead ones.

## 5.2 Viewer ↔ host: `control` data channel

### Login

```
host   → hello      {v:1, salt, nonce, locked}          locked = ms of lockout left
viewer → auth       {nonce, proof, name, links, relay}   proof = HMAC(key, 'viewer', ctx)
host   → auth-fail  {nonce, locked}                      wrong password: new nonce, try again
host   → need-code  {locked:0}                           password right; two-factor code needed (setting on)
viewer → code       {code}                               6 digits from the authenticator app, or a backup code
host   → code-fail  {locked, why}                        why 'wrong' (counts for the lockout) or 'used' (seen before)
host   → waiting    {}                                   host must accept first (setting "ask before connect")
host   → welcome    {proof, name, platform, allowed, inputError, displays, cursor}
```

The code travels inside the DTLS-encrypted channel whose fingerprints the
password proof is bound to. Viewers before 1.3.0 do not know `need-code` and
wait until the host gives up (3 minutes).

`key = scrypt(password NFKC, salt, N=2^15, r=8, p=1, 32 bytes)`.
`ctx = nonceH | nonceV | fingerprints(host SDP) | fingerprints(viewer SDP)`.
`proof = HMAC-SHA256(key, 'beamdesk-v1|role|nonceH|nonceV|fpH|fpV')`. The
viewer checks the host's proof in `welcome` before trusting it. The desktop
host accepts the one-time password's key or the permanent password's key.

`links:true` says the viewer understands relay links; `relay:true` says it
may pass the picture on (computers yes, phones no). Only used by `/share`.

### After login, viewer → host

| `t` | Fields | Meaning |
| --- | --- | --- |
| `ping` | `ts`, `rtt` | Every 250 ms; `rtt` = last measured round trip |
| `button` | `b`, `d` (down), `x`, `y`, `s` (seq) | Mouse button at a position (0..1 of the display) |
| `wheel` | `dx`, `dy`, `x`, `y`, `s` | Scroll |
| `key` | `c` (KeyboardEvent.code), `d` | Key down/up |
| `text` | `s` | Type text (phone keyboard, paste as typing) |
| `release` | — | Release all keys and buttons |
| `display` | `id` | Show another monitor |
| `quality` | `q` | `speed`, `balanced` (default), `sharp` |
| `codec` | `c` | Force a codec (no UI; for experiments) |
| `audio` | `on` | Start/stop sending sound |
| `clip` | parts of text | Clipboard (sent in parts, reassembled) |
| `chat` | `text` | Chat message (max 4000 chars) |
| `bye` | `reason`? | Closing |

Mouse **movement** goes on the separate `move` channel as 12 bytes:
`uint32 seq, float32 x, float32 y`, unordered and never retransmitted, so a
lost move is simply replaced by the next one.

### After login, host → viewer

| `t` | Fields | Meaning |
| --- | --- | --- |
| `pong` | `ts` | Answer to ping |
| `allowed` | `allowed {control, clipboard, files, audio}` | Permissions changed live |
| `displays` | `displays [...]` | Monitor list changed |
| `showing` | `id` | Now showing this display |
| `cursor` | CSS cursor | Pointer shape (drawn locally by the viewer) |
| `pointer` | `x`, `y` | Where the remote pointer is (when moved on the host) |
| `notice` | `text` | Message to show briefly |
| `audio-off` | — | Sound could not start |
| `clip` | parts | Clipboard |
| `chat` | `text` | Chat |
| `feed` | `from` (`host`/`viewer`), `depth` | (`/share` only) Where your picture comes from |
| `bye` | `reason` | Closing, with a reason to show |

## 5.3 `files` data channel

JSON control messages with `op` and request id `rid` (`list`, `get`, `put`,
`ok`, `error`, `ack`, `end`, …) plus binary chunks `[uint32 transfer id][bytes]`
of 32 KB. At most 16 MB may be in flight; the receiver acks every 1 MB. The
`Pacer` slows sending as soon as the round trip grows, so a big transfer never
makes the mouse feel slow. Code: `app/ui/shared/transfer.js`, disk side
`app/files.js`.

## 5.4 Viewer ↔ viewer relay links (`/share` only)

Separate `RTCPeerConnection` per link. The giving viewer offers with
`sendonly` video and audio (the tracks it receives itself), H.264 first,
`degradationPreference: 'balanced'`, max 6 Mbit/s, 30 fps. Messages travel as
`lsignal {lid, data}` with `data = {sdp}` or `{cand}`. A viewer queues `link`
messages that arrive before its `welcome` and handles them afterwards.

## 5.4b Host ↔ window link (system service, `app/link.js`)

127.0.0.1 WebSocket. First message `{ t: 'hello', secret, info: { identity } }`,
answered `{ t: 'welcome' }` or closed with 4001. Then `{ t: 'call', id, name,
args }` → `{ t: 'reply', id, ok, value | error }` both ways, and `{ t: 'event',
name, data }`. Bytes travel as `{ $b: base64 }`.

| Direction | Calls / events |
| --- | --- |
| window → host | `config:get`, `config:set`, `command` (`newPassword`, `say`, `close`, `answer`, `permissions`, `endAll`), `state` |
| host → window | `files:*`, `clipboard:read`, `clipboard:write`; events `config`, `state` (password, online, status, sessions, asking), `notify`, `attention` |

## 5.5 HTTP endpoints

| Method and path | Answer |
| --- | --- |
| `GET /` | Home page (`server/site/index.html`) |
| `GET /share` | Share page |
| `GET /viewer.html` and other `app/ui/*` files | The UI |
| `GET /site/*` | Website files |
| `GET /vendor/noble/*` | `@noble/hashes` modules for the browser |
| `GET /health` | `ok` (Render health check) |
| `GET /downloads.json` | `{ubuntu, windows, android: {name, size, sha256, …}}` |
| `GET /downloads/<file>` | An installer (from `downloads/`, or redirected to a GitHub release) |
| `POST /feedback` | JSON `{topic, rating, name, email, message, page, website}` → `{ok:true}` or `{error}` with 400/413/415/429/502 |

Static files are sent with `cache-control: no-cache` (fonts: 30 days) and a
strict Content-Security-Policy (`default-src 'self'`).
