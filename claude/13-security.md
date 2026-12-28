# 13. Security

## Model

- **The server is not trusted with content.** It introduces devices and relays
  handshake messages. All media and data channels are encrypted end to end by
  WebRTC (DTLS-SRTP).
- **Passwords never leave a device.** Both sides prove they know the password
  with an HMAC over both DTLS certificate fingerprints and fresh nonces. If
  the server (or anyone) sits in the middle with its own certificates, the
  fingerprints differ and the proof fails ("could not prove its identity").
  Code: `app/ui/shared/auth.js`, `host.js` `authenticate`, `session.js`
  `login` / `welcome`.
- **Nothing is sent before the password is right.** The host attaches the
  screen only after `welcome`.
- **IDs belong to tokens.** A device proves its ID with a random token; the
  server stores only `sha256(token)`.

## Protections in place

| Threat | Protection |
| --- | --- |
| Password guessing | Host lockout: after 5 misses 1 min, doubling up to 1 h; one-time passwords change after each session; scrypt N=2^15 |
| Weak permanent password | At least 10 characters |
| Stolen or guessed password | Optional two-factor authentication: authenticator-app code (TOTP) or one-use backup code on every connection; codes cannot be replayed |
| Stolen settings file | Secrets sealed with the OS keychain (`safeStorage`); file mode 600 |
| Someone else claiming an ID | Token check; share IDs cannot become device IDs and vice versa |
| Session hijack after a network change | `resume` needs the session key |
| Strangers injecting signals or links | Server relays only between the two sockets of a session or link; only the host can create links |
| Flooding | Per-address limits on connect, register, new IDs, shares, feedback; 256 KB WebSocket messages; 16 KB feedback |
| Path traversal on the website | Every file path must stay inside its root; unknown extensions 404 |
| Web content tricks | CSP `default-src 'self'`, with a narrow, named exception for Google's ad domains (see below); `X-Frame-Options: DENY`, `nosniff`, `no-referrer` |
| Desktop app windows loading foreign content | Permissions only for `app://beamdesk`; IPC handlers check the calling window |
| Feedback robots | Hidden trap field |
| TURN relay abused to reach the server's network | `turnserver.conf` denies private address ranges; credentials expire after 12 h |
| Visitors doing too much | Host settings: allow control, clipboard, files, sound; ask before connecting; host sees who is connected and can disconnect them |

## Advertising and the CSP exception

The CSP now also allows `*.googlesyndication.com`, `*.doubleclick.net` and
`*.google.com` for `script-src`/`frame-src`/`connect-src`/`img-src`, so that
Google AdSense can run (`app/ui/shared/ads.js`,
[09-server-and-website.md](09-server-and-website.md)). This is a deliberate,
narrow loosening of "no external resources" ([18-working-on-this-project.md](18-working-on-this-project.md)),
scoped to Google's own ad domains, not a general relaxation. Ads never load
inside the installed desktop or Android apps — only in a plain browser tab —
so this exception has no effect on anything running through `app://beamdesk`
or the Android WebView's own request path in practice, even though the same
meta tag and header technically permit it there too.

## Known weaknesses and accepted risks

- **Browser share relay tree:** a viewer that forwards the picture could change
  what the viewers below it see (they cannot detect it). Everyone in the tree
  knows the password. Documented to users in the README.
- **Linux main window runs without Chromium's renderer sandbox** for the fast
  native capture (koffi in the window process).
- **Clear-text HTTP** is allowed in the Android app for home-network servers;
  session content is still encrypted end to end.
- **No TURN** on the live server: not a security issue, but some users cannot
  connect.
- **Windows:** cannot control administrator windows or the secure desktop
  (Ctrl+Alt+Del, UAC prompts); Windows forbids it for normal programs.
- **System service (1.1):** the host runs as SYSTEM (Windows) or root (Linux)
  so it can show the sign-in and lock screens. It shows no window or file
  dialog and touches no files: those run in the signed-in person's window,
  with their rights. Its link to that window needs a secret only that person
  can read. A viewer with the BeamDesk password sees the sign-in screen but
  still needs the computer's own password to sign in. Windows installs per
  machine (Program Files), so normal users cannot change the files the
  service runs.
- **Online dots:** anyone who knows an ID can see whether it is online
  (`watch`), just as `connect` already answered `offline`. Limited to 100 IDs a
  call and 30 calls a minute per address; IDs are random among 900 million.
- **"Reachable after a restart too"** signs the user in at start-up; BeamDesk
  locks the screen at once, but for those seconds the desktop is open, and the
  remote-access secrets are kept in the settings file (mode 600) instead of the
  keychain. Off by default; explained in Settings.
- **Feedback e-mails and names** end up in the server log until SMTP is set up;
  treat Render logs as personal data.

## Secrets: where they are and where they must never be

| Secret | Lives in | Never |
| --- | --- | --- |
| Android signing key + password | `android/keys/` (git-ignored) | in git, in chat, on GitHub |
| Self-hosting `.env` (TURN secret) | `deploy/.env` (git-ignored) | in git |
| `RELEASE_TOKEN`, TURN logins on Render | Render dashboard env vars | in `render.yaml` or code |
| GitHub tokens used for pushing | only in a credential helper or env var at push time | in files, remotes, git config, commits |
| Users' device tokens and keys | each device's settings file | sent anywhere but the server (token) |

**Action needed:** a GitHub personal access token with broad rights was shared
in chat during development and used for pushes. It should be deleted in
GitHub → Settings → Developer settings → Personal access tokens, and replaced
by a fine-grained token limited to this repository (contents read/write).

## Reporting

There is no security contact yet. Once SMTP is set up, the feedback form can
take reports; a `SECURITY.md` with a contact address would be better.
