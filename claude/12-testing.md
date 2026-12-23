# 12. Testing

## Unit tests (in the repo)

```bash
npm test            # node --test test/*.test.js, about 1 s, 21 tests
```

| File | Covers |
| --- | --- |
| `test/server.test.js` | IDs belong to tokens; signals reach only the two sides; resume needs the key; offline IDs, junk messages and connect floods; website files and nothing else (path tricks return 404); GitHub release downloads, fixed TURN login, client address header; browser share IDs (never saved, reclaim after a drop, devices cannot take them, unshare); viewer links (only the host can link, one source per viewer, cleanup when a viewer leaves); the "full" end reason; online/offline `watch` (changes, takeover is no change, lists replace, shares, limits); feedback checks, robot trap, size limit, rate limit |
| `test/reachable.test.js` | GDM `custom.conf` edit (on, off restores the file, other users and sections), secrets out of the keychain and back, Windows task XML (triggers, battery, no time limit, order), test profiles get their own systemd unit |
| `test/link.test.js` | Host ↔ window link: secret, calls both ways, bytes, replacement, closed window; the window's view of the host (`RemoteHost`) |
| `test/shared.test.js` | Password proofs (wrong password or wrong certificate fails), lockout timing, random passwords, server address parsing, clipboard in parts, bandwidth estimate, file pacer |
| `test/input.test.js` | Key map has unique codes; Windows `SendInput` records match the x64 layout; the input controller clamps, ignores nonsense, releases everything |
| `test/files.test.js` | File names cannot escape the folder; writing never overwrites; a cancelled file leaves nothing |
| `test/hooks.mjs` | Lets Node load the browser modules that import `/vendor/noble/...` |

Every change should keep these green. Add a test to `server.test.js` for any
new server message or endpoint (start a server with `setup(t, options)`, talk
to it with `client(port)`).

## Browser and load tests (done by hand, not in the repo)

These were run during development with headless Chrome driven over the
DevTools protocol, against a local server and against the live site. The
scripts lived in a temporary folder and are not part of the repository. What
they checked, so they can be rebuilt if needed:

| Test | What it did | Result |
| --- | --- | --- |
| Share page end to end | Fake screen (animated canvas instead of `getDisplayMedia`), viewer tab, wrong then right password, video size, chat, frozen viewer marked lost within ~3 s, closed tab shown within ~0.25 s, ID kept while connected, new ID after 10 idle minutes (clock skewed), Stop ends the ID | all passed, local and live |
| Watch-only phone viewer | Phone emulation; toolbar shows exactly View, Chat, Full screen, ping, Disconnect; no Keyboard button; keyboard close arrows work | all passed, local and live |
| Desktop app functions | Two Electron instances on virtual X displays: typing incl. Unicode, special keys, clipboard both ways (100 KB), folder listing, 60 MB upload intact, parallel downloads, chat, all view modes, exact clicks at 200 % zoom, view only, live revoke, stuck keys released, one-time and permanent passwords, lockout | all passed |
| Server load | 1, 100, 250, 500, 1,000 WebSocket clients on the live server, timing replies | no slowdown at 1,000 |
| Viewers per desktop host | Desktop app host, 1–16 browser viewers, ping and frame rate | see [14](14-performance-and-limits.md) |
| 150 browser viewers | Sharing tab + 150 viewer sessions (real viewer code, 15 per tab, spread over 5 Chrome instances), time stamped as a barcode in the picture to measure delay per tree depth; person 151 refused; a forwarding viewer removed | all passed, local and live |

Lessons for rebuilding such tests:

- Background tabs in headless Chrome throttle timers: start Chrome with
  `--disable-background-timer-throttling --disable-renderer-backgrounding
  --disable-backgrounding-occluded-windows`.
- One Chrome instance runs out of network resources with hundreds of peer
  connections; spread simulated viewers over several instances (30 each).
- A page whose URL differs only after `#` does not reload; add `?n=random`.
- The server allows 200 connects per minute per address; local test servers
  can pass `connectLimit`.
- Headless Chrome has no hardware video encoder, so CPU figures are much
  higher than on real PCs.

## Checking a deployment

After pushing to `main`, wait about two minutes, then:

```bash
for f in site/share.js site/footer.js viewer.js shared/session.js; do
  src=app/ui/$f; [[ $f == site/* ]] && src=server/$f
  curl -s https://beamdesk-7v2r.onrender.com/$f | cmp -s - $src && echo "same: $f" || echo "DIFFERENT: $f"
done
```

Then open the site, connect to a test computer, and try `/share` with a second
browser.
