# 17. Roadmap and open items

## Waiting for the owner

| Item | What is needed | Where it goes |
| --- | --- | --- |
| Social media links | The account addresses | `SOCIAL` list at the top of `server/site/footer.js` |
| AdSense IDs | A Google AdSense publisher ID (`ca-pub-...`) and one ad-unit slot ID per placement, from the owner's own AdSense account | `ADSENSE_CLIENT` and `AD_SLOTS` at the top of `app/ui/shared/ads.js` |
| Feedback by e-mail | SMTP server, port, login, sender and recipient address | `onFeedback` in `main()` of `server/index.js` (store the login in Render env vars, never in code) |
| Delete the GitHub token shared in chat | Owner action on GitHub | — |
| Back up `android/keys/` | Owner action | Password manager or offline drive |

### How to wire SMTP when the details arrive

1. Add an SMTP library (for example `nodemailer`) to `dependencies`.
2. Read `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `FEEDBACK_TO`
   from the environment in `main()`; add them to `render.yaml` with
   `sync: false` and set the values in the Render dashboard.
3. Pass `onFeedback: (fb) => transport.sendMail({...})` to `startServer`.
   It must return a promise; a rejection makes the form show "could not be
   delivered".
4. Put the visitor's e-mail in `replyTo`, never in `from`.
5. Test with the existing unit test pattern (`setup(t, { onFeedback })`).

## Not done yet

| Item | Notes |
| --- | --- |
| Release 1.0.3 desktop installers | So desktop users get 16 viewers, the "full" message, relay support and the keyboard arrows in the bundled viewer ([11](11-building-and-releasing.md)) |
| TURN relay | Needed for the 10–20 % of networks without a direct path. Free option: coturn on a free-tier VM; paid: hosted TURN |
| Render Starter plan | More CPU, no sleep, persistent disk; recommended before many users |
| macOS build | Needs a Mac; never built or tested |
| macOS sound | Not supported |
| Automated browser tests in the repo | The end-to-end and load tests were run by hand ([12](12-testing.md)) |
| `SECURITY.md` and a contact address | After SMTP |
| QuickSupport-style run-once host | Offered: a downloadable host that runs without installing, for one-off support with full control |

## Ideas mentioned but not started

- A media server (SFU) as an optional paid/free-tier upgrade for browser
  sharing: better quality and lower delay for 150 viewers than the relay tree.
- Signed relay frames so viewers in the tree cannot alter the picture.
- More than one server instance with shared state, if the user count ever
  needs it (not before ~10,000 hosts online).
