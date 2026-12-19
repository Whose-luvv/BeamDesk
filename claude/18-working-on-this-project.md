# 18. Working on this project

Rules and habits that keep BeamDesk working. They apply to people and to AI
assistants alike.

## Before you change anything

1. Read [02-architecture.md](02-architecture.md) and the file for the area you
   touch.
2. Find out **where the code runs** ([11](11-building-and-releasing.md)):
   server and `app/ui/` changes go live with a push; desktop-only changes need
   an installer.
3. `app/ui/` is shared: a change to `shared/session.js` or `viewer.js` affects
   the desktop viewer, every browser, Android and the share page at once.
   Keep old clients working (older desktop apps still connect to the live
   server): add message fields, do not rename or remove them.

## Code style

- Plain modern JavaScript, ES modules in `app/ui/` and `server/site/`,
  CommonJS (`'use strict'`) in `server/index.js` and `app/*.js`. No bundler,
  no framework, no TypeScript.
- Small dependency list (`ws`, `koffi`, `@noble/hashes`). Think twice before
  adding one; anything used in the browser must be servable as a plain module.
- Comments explain *why*, in plain English, above the code they explain.
- User-facing text: short, plain sentences; say what happened and what to do.
- UI: black and white theme variables from `app/ui/style.css`
  (`--bg --ink --soft --line --fill --accent …`), light and dark mode, respect
  `prefers-reduced-motion`.
- Keep the Content-Security-Policy happy: no inline scripts, no external
  resources.

## Every change

```bash
npm test                     # must stay green; add tests for new server messages/endpoints
```

Then try it for real: run `npm run server` and the app or browser, or the
relevant browser test from [12-testing.md](12-testing.md).

## Committing and pushing

- Install **git-lfs** first; the repo has LFS hooks.
- Commit messages: a short summary line, then what changed and why.
- Never commit secrets: `android/keys/`, `deploy/.env`, tokens, passwords.
  Never put a token in a file, a remote URL or git config; pass it at push
  time through a credential helper.
- Pushing to `main` deploys to Render. Afterwards wait ~2 minutes and confirm
  the live files match ([12-testing.md](12-testing.md)).
- Desktop-app changes: note them for the next release.

## Checklist for common tasks

**New server message:** handler in `handlers` (`server/index.js`), validate
every field, check who may send it, document it in
[05-protocols.md](05-protocols.md), add a test in `test/server.test.js`.

**New viewer feature:** UI in `viewer.html`/`viewer.js`/`viewer.css`,
connection logic in `shared/session.js`, host side in `host.js` *and*
`server/site/share.js` if it applies to browser shares; hide it when the host
does not allow it.

**New website section:** `server/site/*.html` + `site.css`; the footer comes
from `footer.js` automatically on pages that include it.

**Changing a limit:** update the constant, the user message, the README and
[14-performance-and-limits.md](14-performance-and-limits.md).

## Keep this handbook up to date

When you change behaviour, update the matching file in `claude/` in the same
commit, and add a line to the history in
[15-decisions-and-history.md](15-decisions-and-history.md).
