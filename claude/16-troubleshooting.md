# 16. Troubleshooting

## Connecting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| "That ID is not online" | Host app not running, not logged in, offline, or a `/share` ID that expired (10 min idle, tab closed) | Check the host shows the ID; open the app once; for `/share`, use the current ID |
| "No network path to the device was found" | Strict NAT/firewall/mobile network, no TURN relay | Set up TURN ([10-deployment.md](10-deployment.md)); try another network to confirm |
| "Too many attempts. Wait a minute" | Connect rate limit (200/min per address) | Wait; check nothing loops |
| Password always wrong | One-time password changed after the last session, or lockout | Use the current password; wait out the lockout (1 min, doubling) |
| "The other side could not prove its identity" | Something altered the connection, or a different password on each side | Retry; if it repeats, suspect the network |
| "This computer already has 16 / 150 people connected" | Limit reached | Wait for someone to leave |
| Stuck at "Contacting the server…" | Server asleep (Render free plan) or wrong address | Wait a few seconds; check the address; open `/health` |

## Desktop app

| Symptom | Fix |
| --- | --- |
| `npm start` on Ubuntu complains about the sandbox | `scripts/start.js` adds `--no-sandbox` automatically when needed; the `.deb` does not need it |
| Control does not work on Linux | Wayland session: log in with "Ubuntu on Xorg" (X11) |
| Control does not work on macOS | Allow Screen Recording and Accessibility for BeamDesk |
| Cannot click admin windows on Windows | Windows forbids it for normal programs |
| Not reachable after reboot | The computer waits at the login screen | Ubuntu: Settings → "Reachable after a restart too" (signs in by itself and locks). Windows: automatic sign-in with Autologon. Check `systemctl --user status beamdesk` |
| Red dot although the computer is on | BeamDesk turned off ("Always reachable" off), not signed in, no network, or a different server | Open BeamDesk there; compare the server address in Settings |
| Grey dot | No connection to the server yet | Wait a moment; check the server address |
| App does not start, settings lost | A damaged settings file is renamed `beamdesk.json.broken` in the user data folder |
| No sound | Linux needs `pulseaudio-utils` (pactl); macOS sound is not supported |
| Wrong server | Start once with `--server=ADDRESS`, or change it in Settings |

## Browser sharing

| Symptom | Fix |
| --- | --- |
| "This browser cannot share its screen" | Phones and tablets cannot; use a computer with Chrome, Edge, Firefox or Safari |
| Viewers see "no free place to receive the picture" | Too few computers to pass it on (phones do not); it starts when a place frees up |
| Picture freezes for ~2 s now and then | A viewer that passed it on left; the tree repairs itself |
| Deep viewers see a delay | Normal: each step adds ~40 ms plus network distance |

## Development

| Symptom | Fix |
| --- | --- |
| `downloads/*.deb` are tiny text files | Git LFS not installed when cloning: install it, `git lfs pull` |
| Push fails about LFS / "git-lfs not found" | Install git-lfs; the repo has LFS hooks |
| Push asks for a password or says "Repository not found" | Check you're using an account with push access, via a credential helper. An old stored credential may be used first: check `~/.git-credentials` |
| Change not visible on the live site | Wait ~2 min after the push; hard-reload; compare files with `curl … | cmp` |
| Change not visible in the desktop app | The app bundles its UI: needs a new installer ([11](11-building-and-releasing.md)) |
| Headless browser tests flaky with timers | Add the background-throttling flags ([12](12-testing.md)) |
