# BeamDesk

Remote desktop that you host yourself. An ID and a password are all it takes: no account, no sign-in, no fees.

- **Fast.** Screen changes are captured as they are drawn and shown without buffering. The mouse pointer is drawn on your side, so it never lags.
- **Several people at once.** Up to 16 people can connect to a computer running the app. The screen is encoded once for all of them. Someone on a slow connection gets fewer frames and does not slow down the others.
- **Always reachable.** Runs in the background from login on, and restarts if it crashes.
- **Private.** Traffic is encrypted between the devices. The server only introduces them.

Also included: file transfer both ways, shared clipboard, sound, chat, several monitors, zoom and fit options, special key combinations, view-only mode, and phone touch controls.

## Try it on your home network

```bash
npm install
npm run server      # on one computer: website and connection server on port 8420
npm start           # the app, on any computer
```

Open `http://<that computer's address>:8420` on the other devices to download the app. Without a separate server, the app can also run one itself: **Settings > Run the server on this computer**.

## Use it over the internet

You need a small Linux server with a public IP address and a domain name. Video goes directly between your devices whenever possible, so the cheapest one will do.

```bash
cd deploy
cp .env.example .env      # fill in the three values
docker compose up -d --build
```

Open these ports: 80 and 443 (TCP), 3478 (TCP and UDP), 49160-49360 (UDP). Your devices then use `desk.example.com` as the server address.

### On Render

`render.yaml` sets up the website and connection server: in Render choose **New > Blueprint** and pick this repository. The installers in `downloads/` are stored with Git LFS (`sudo apt install git-lfs` before you clone or push). If the host does not fetch LFS files, the site offers those of the newest GitHub release instead; for a private repository that needs `RELEASE_TOKEN`. Render cannot run a TURN relay. If devices on some networks fail to connect, set `TURN_URLS`, `TURN_USERNAME` and `TURN_PASSWORD` to those of a hosted one.

## Reach a computer when nobody is there

1. Install the package and open BeamDesk once.
2. In Settings, set a **permanent password** of at least 10 characters.
3. That is all. Closing the window does not stop it.

The computer must be on, awake, online and **logged in**: the login screen after a restart cannot be controlled. Turn on automatic login if you need access after a reboot. A locked screen works.

## Share a screen from the browser, nothing installed

Open `/share` on the server (for example https://beamdesk-7v2r.onrender.com/share), press **Start sharing** and pick a screen, window or tab. Others connect with the ID and password from any browser or the app.

- The ID and password are new each time the page opens, and every 10 minutes while nobody is connected. While someone is connected they stay; when the last person leaves, the password changes.
- There is no permanent password. The ID exists only while the tab shares: closing it or pressing **Stop sharing** ends it.
- The page shows who is watching. A closed viewer tab disappears at once; a viewer whose connection goes quiet is marked as lost after 3 seconds and dropped after 20.
- Watch only: a web page cannot use the mouse and keyboard for someone else. Sound, chat and sending files work. To be controlled, install the app.
- Needs a computer: phone and tablet browsers cannot share their screen.
- Up to 150 people can watch, with no extra server. The sharing browser sends the picture itself to 4 of them. Every viewer on a computer passes it on to up to 3 more (4, then 12, 36 and 108), so the sharing computer works and uploads no harder with 150 than with 4. Each step adds roughly 40 ms plus the network distance between the two viewers. Phones only watch.
- When someone who passes the picture on leaves, or their connection stops, a viewer who passes it to nobody takes their place, so the others see a moving picture again within about 2 seconds.
- A viewer that cannot keep up passes on a smaller picture rather than a stuttering one. Passing it on uses H.264 where possible, which most computers encode in hardware.
- Everyone who watches has the password, and a viewer that passes the picture on could change what the others below it see. Share only with people you trust with the password.
- Person 151 is told that the computer already has 150 people connected.

## Build the installers

| Command | Result |
| --- | --- |
| `npm run dist:linux` | `dist/*.deb` |
| `npm run dist:win` | `dist/*.exe`, on Windows, or on Linux with Wine |
| `npm run dist:android` | `downloads/*.apk`, needs Docker |
| `npm run dist:mac` | `dist/*.dmg`, only on a Mac |

Copy them to `downloads/` and the website offers them. Put your server address in `app/defaults.json` before building and the desktop apps connect to it from the start. Keep `android/keys/` safe: updates must be signed with the same key.

## Platform support

| | Be controlled | Control others |
| --- | --- | --- |
| Linux with X11 | yes | yes |
| Linux with Wayland | view only | yes |
| Windows 10 and 11 | yes | yes |
| macOS | yes, after allowing Screen Recording and Accessibility | yes |
| Android, iPhone | no | yes |
| A browser on a computer | view only, from `/share` | yes |

- On Windows and macOS the remote pointer is also visible in the picture and trails slightly behind yours.
- Windows does not let normal programs control administrator windows or send Ctrl+Alt+Del.
- Browsers allow clipboard access only on `https` pages.

## Shortcuts while connected

| Keys | Action |
| --- | --- |
| Ctrl+Alt+F | Full screen; then Alt+Tab and the Windows key go to the remote computer |
| Ctrl+Alt+0 / 1 | Fit to window / original size |
| Ctrl+Alt+Plus / Minus | Zoom |
| Ctrl+Alt+V | View only |

## Website footer and feedback

- Social media links: fill in the addresses in the `SOCIAL` list at the top of `server/site/footer.js`. An icon with an empty address is shown dimmed and does nothing.
- The **Send feedback** form posts to `/feedback`. The server checks it (a message is required, the e-mail address is optional), allows 5 messages an hour from one network address, and for now writes each message to the server log (in Render: **Logs**, lines starting with `Feedback:`). To have it e-mailed instead, pass `onFeedback` to `startServer` once SMTP is set up.

## Security

- Passwords are never sent. Both sides prove that they know it, tied to the encryption keys of the connection, so even a dishonest server cannot listen in.
- After 5 wrong passwords, logins are blocked for a minute, doubling each time. One-time passwords change after every session.
- The remote computer shows a notification and who is connected. Settings limit what visitors may do.
- On Linux the main window runs without Chromium's sandbox, because capturing the screen quickly needs native calls.

## How it is built

| Path | Purpose |
| --- | --- |
| `server/` | Rendezvous server, website, downloads |
| `app/main.js`, `app/service.js` | Desktop app, background start |
| `app/input/`, `app/capture/` | Native mouse, keyboard and screen capture |
| `app/ui/host.js`, `broadcast.js` | Incoming sessions; encode once, send to all |
| `app/ui/viewer.js`, `view.js`, `touch.js` | The viewer, also used by browsers and phones |
| `app/ui/shared/` | Connection, login and file transfer |
| `server/site/share.js` | Sharing a screen from the browser; who passes the picture to whom |
| `server/site/footer.js` | Footer, social media links and the feedback form |
| `app/ui/shared/relay.js` | A viewer passing the picture on to another viewer |

`npm test` runs the unit tests.

For developers: the full project handbook is in [`claude/`](claude/README.md). Start there before changing anything.
