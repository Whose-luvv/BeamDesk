# BeamDesk

Before working on this project, read the handbook in [`claude/`](claude/README.md),
starting with `claude/README.md`. It explains the architecture, every file,
the protocols, how to run, test, build and deploy, and the rules for changes
(`claude/18-working-on-this-project.md`).

Quick facts:

- `npm test` before every commit. Pushing to `main` deploys to Render.
- `app/ui/` is served live to browsers and Android, but bundled into the
  desktop installers: desktop changes need a new release.
- Installers in `downloads/` use Git LFS. Never commit `android/keys/`,
  `deploy/.env` or any token.
