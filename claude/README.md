# BeamDesk project handbook

This folder explains the whole BeamDesk project: what it is, how it works,
how to run, test, build and deploy it, and why it is built the way it is.
Read it before changing anything. It is written for a developer, or an AI
assistant such as Claude, who has just cloned the repository.

The top-level `README.md` is the short user-facing guide. These files go
deeper.

## Reading order

| # | File | Read it to learn |
| --- | --- | --- |
| 1 | [01-overview.md](01-overview.md) | What BeamDesk is, what works today, where it runs |
| 2 | [02-architecture.md](02-architecture.md) | The parts and how data flows between them |
| 3 | [03-setup-and-run.md](03-setup-and-run.md) | Clone, install, run everything on your machine |
| 4 | [04-codebase-map.md](04-codebase-map.md) | What every file does |
| 5 | [05-protocols.md](05-protocols.md) | Every message on the server socket and the data channels |
| 6 | [06-desktop-app.md](06-desktop-app.md) | The Electron app: capture, encoding, input, background start |
| 7 | [07-viewer-and-mobile.md](07-viewer-and-mobile.md) | The viewer, phone controls, the Android app, iPhone |
| 8 | [08-browser-sharing.md](08-browser-sharing.md) | `/share`: short-lived IDs and the 150-viewer relay tree |
| 9 | [09-server-and-website.md](09-server-and-website.md) | The rendezvous server, website, downloads, feedback |
| 10 | [10-deployment.md](10-deployment.md) | Render, your own server with Docker, TURN, Git LFS |
| 11 | [11-building-and-releasing.md](11-building-and-releasing.md) | Installers, versions, which clients update how |
| 12 | [12-testing.md](12-testing.md) | Unit tests, browser tests, load tests and their results |
| 13 | [13-security.md](13-security.md) | The security model, secrets, known risks |
| 14 | [14-performance-and-limits.md](14-performance-and-limits.md) | Measured numbers and every limit in the code |
| 15 | [15-decisions-and-history.md](15-decisions-and-history.md) | Why things are the way they are, change history |
| 16 | [16-troubleshooting.md](16-troubleshooting.md) | Common problems and fixes |
| 17 | [17-roadmap-and-open-items.md](17-roadmap-and-open-items.md) | What is unfinished or planned |
| 18 | [18-working-on-this-project.md](18-working-on-this-project.md) | Conventions, checklists, rules for changes |

## The five things to know first

1. **The server never carries the picture.** It only introduces two devices
   (WebRTC signaling). Video, input, files and chat go directly between them,
   encrypted. See [02-architecture.md](02-architecture.md).
2. **Two kinds of host.** The desktop app can be seen *and controlled*, up to
   16 people. A browser tab on `/share` can only be watched, by up to 150
   people who pass the picture on to each other. See
   [08-browser-sharing.md](08-browser-sharing.md).
3. **The website, the browser viewer and the Android app are served live by
   the server**, so a push to `main` updates them within about two minutes.
   **The desktop apps bundle their own copy** of the UI and only change with a
   new installer. See [11-building-and-releasing.md](11-building-and-releasing.md).
4. **Installers live in `downloads/` through Git LFS.** Install `git-lfs`
   before you clone or push.
5. **Run `npm test` before every push**, and check the live site after
   deploying. See [12-testing.md](12-testing.md) and
   [18-working-on-this-project.md](18-working-on-this-project.md).
