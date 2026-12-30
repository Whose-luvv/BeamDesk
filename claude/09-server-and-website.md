# 9. The server and the website

`server/index.js` is one Node.js file with no framework: an HTTP server for
the website and downloads, and a WebSocket server at `/ws` for signaling.
Start it with `npm run server` (or `node server/index.js`).

## Environment variables (`main()`)

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | 8420 | Listening port |
| `HOST` | all | Listening address |
| `DATA_FILE` | `./data/devices.json` | Where device IDs and token hashes are saved |
| `STUN_URLS` | Google and Cloudflare STUN | Comma-separated STUN servers given to clients |
| `TURN_URLS` | none | TURN relay URLs |
| `TURN_SECRET` | none | coturn shared secret: gives clients short-lived credentials (12 h) |
| `TURN_USERNAME`, `TURN_PASSWORD` | none | Fixed login for a hosted TURN service instead |
| `TRUST_PROXY` | off | `1`: take the client address from `X-Forwarded-For` |
| `CLIENT_IP_HEADER` | none | Header with the client address (`cf-connecting-ip` on Render) |
| `RELEASE_REPO` | none | `owner/repo` whose newest GitHub release supplies installers missing from `downloads/` |
| `RELEASE_TOKEN` | none | Token to read releases of a private repo |
| `DOWNLOADS_DIR` | `./downloads` | Installer folder |
| `FEEDBACK_TO` | `lavsingh1612business@gmail.com` | Where feedback-form messages are e-mailed |
| `RESEND_API_KEY` | none | A Resend (resend.com) API key used to send feedback mail (`mailFeedback()`); without it, feedback is only logged, as before |
| `FEEDBACK_FROM` | `BeamDesk <onboarding@resend.dev>` | The `from` address Resend sends as |

Options only for code (`startServer({...})`): `connectLimit` (default 200),
`onFeedback(feedback) => Promise` (where feedback goes; default: the log),
`log`.

## Feedback e-mail (`mailFeedback()` in `main()`)

Once `RESEND_API_KEY` is set (Render dashboard env var, `sync: false` in
`render.yaml` — never in code or git), every accepted feedback message is
e-mailed through Resend's HTTPS API to `FEEDBACK_TO`, with the visitor's own
address (if given) as `reply_to` so a reply goes straight to them. A send
failure makes the form show "could not be delivered"; it still only logs
feedback locally when no key is configured.

**Why HTTPS and not SMTP:** an earlier version sent mail via raw SMTP
(`nodemailer` to Gmail). That doesn't work on Render's free plan: outbound
SMTP ports are blocked, so the connection times out (nodemailer's default
2-minute `connectionTimeout`) no matter how correct the credentials are. A
plain HTTPS POST, like any other API call this server already makes, has no
such restriction.

## State (all in memory except `devices`)

| Map | Content |
| --- | --- |
| `devices` | ID → sha256(token), saved to `DATA_FILE` |
| `online` | ID → the socket of the host that is online now |
| `shares` | share ID → `{hash, ws, timer}`, never saved |
| `sessions` | sid → `{hostId, host, viewer, key, timer}` |
| `links` | lid → `{p, c}` viewer-to-viewer links |

On the Render free plan the disk is not kept between deploys, so
`devices.json` starts empty after each deploy. Desktop apps simply register
their ID again with their token, and the server accepts an ID it does not
know, so IDs survive.

## Rate limits (per client address, sliding window)

| Limiter | Limit | Applies to |
| --- | --- | --- |
| `connectLimit` | 200 per minute | `connect` (high so a class behind one address can join together) |
| `registerLimit` | 60 per minute | `register` |
| `newIdLimit` | 20 per hour | New device IDs |
| `shareLimit` | 60 per hour | New share IDs |
| `feedbackLimit` | 5 per hour | Accepted feedback messages |

Password guessing is stopped by the host's own lockout, not by the server.

## Downloads

`downloads/` holds the installers. The site calls `/downloads.json` to show
the right links, sizes and SHA-256 for the Ubuntu, Windows and Android tabs.
File names must match the patterns in `DOWNLOADS` (`beamdesk_*.deb`,
`*.exe`, `*.apk`). If a file is missing locally and `RELEASE_REPO` is set,
the newest GitHub release's file is offered instead (cached 10 minutes).

The home page builds the exact Ubuntu commands from the current server
address (`server/site/site.js`):

```
wget -O /tmp/<deb> <site>/downloads/<deb>
sudo apt install -y /tmp/<deb>
(setsid beamdesk --server=<host> >/dev/null 2>&1 &)
```

## Website pages

| Page | Files | Content |
| --- | --- | --- |
| `/` | `site/index.html`, `site.js` | Hero with an ID box, animated two-screen illustration, download tabs with commands, setup steps |
| `/share` | `site/share.html`, `share.js` | Screen sharing from the browser |
| `/viewer.html` | `app/ui/viewer.*` | The viewer |
| every site page | `site/footer.js` | Footer and feedback form |

Design: Uber-like black and white, "Host Grotesk" font, light and dark mode
(`prefers-color-scheme`), small rise/pop animations, reduced motion respected,
logo = a smiling computer (`app/icon.png`, inline SVG in the header).

### GitHub Pages mirror (`docs/`)

A hand-maintained copy of `/` only, served free and separately from Render by
GitHub Pages (repo Settings → Pages → branch `main`, folder `/docs`) — made
2026-12-30 so the home page and downloads stay reachable even if Render's
service itself is down (as it was after the bandwidth suspension; see
[15-decisions-and-history.md](15-decisions-and-history.md)). It cannot run
the connection server — GitHub Pages only serves files — so every link that
needs a live connection (`/share`, `/viewer.html`, `/app.html`, `/privacy`,
the `/feedback` POST, the presence WebSocket) is hardcoded to
`https://beamdesk-7v2r.onrender.com` instead of relying on `location.origin`
as `server/site/site.js` and `footer.js` do. Paths to its own assets
(`site.css`, `style.css`, `icon.png`, `shared/*.js`) are relative, not
root-absolute, because GitHub project pages are served under `/BeamDesk/`,
not domain root.

**Not auto-updated.** `docs/index.html`, `site.js` and `footer.js` are
snapshots of `server/site/index.html`, `site.js` and `footer.js` with those
substitutions; a change to the real ones (new section, new footer link,
design tweak) does not reach `docs/` until someone copies it over by hand.
`docs/shared/{ads,presence,signaling}.js` are unmodified copies of
`app/ui/shared/{ads,presence,signaling}.js` and only need re-copying if those
files change.

## Advertising (`app/ui/shared/ads.js`)

Google AdSense, on the home page, the share page and the viewer's toolbar area
(never covering the remote screen). `ADSENSE_CLIENT` and `AD_SLOTS` at the
top of the file hold the publisher ID and per-placement ad-unit IDs; they are
placeholders until the owner's own AdSense account supplies real ones (see
[17-roadmap-and-open-items.md](17-roadmap-and-open-items.md)).

`isAppShell()` in the same file keeps ads out of every installed app
(`window.native` for the desktop app, `window.AndroidApp` for the Android
app, `navigator.standalone` / standalone display mode for an installed
PWA) — AdSense's own policies forbid its ads inside a software application,
only inside an ordinary browser page. A viewer opened by visiting the site in
Chrome, Edge, Firefox or Safari gets the ad; the same viewer opened from the
desktop app or the Android app never does, from the exact same files.

An ad has one close button; closing it just hides that element for the rest
of the tab (`sessionStorage`) and never touches the WebSocket or the
WebRTC connection. There is no auto-refreshing or rotating ad: Google's
policies disallow forcing a new ad on a timer outside its own sanctioned
refresh mechanism, so one ad is requested per page/tab and stays until
closed or the page is left.

The CSP (`CSP` in `server/index.js`, and the meta tag in `app/ui/viewer.html`
since the desktop app loads that file through `app://beamdesk` without going
through the server at all) allows Google's ad domains. `/privacy` (`server/site/privacy.html`) is the privacy policy AdSense
requires, linked from the footer.

## Footer and feedback (`server/site/footer.js`)

- Product links, help links, a "Tell us what you think" card, © line.
- Social icons for Instagram, X, YouTube, LinkedIn, Facebook, GitHub. Their
  addresses are in the `SOCIAL` list at the top of the file. **They are empty
  today**, so the icons show dimmed and do nothing.
- **Send feedback** opens a dialog: topic, optional 1–5 stars, message
  (required), optional name and e-mail, a hidden robot trap field.
- `POST /feedback` checks it (message ≥ 3 chars, e-mail format, size
  ≤ 16 KB) and, until SMTP is set up, writes a line `Feedback: {...}` to the
  server log (Render → Logs). To send e-mail, pass `onFeedback` in `main()`
  (see [17-roadmap-and-open-items.md](17-roadmap-and-open-items.md)).
