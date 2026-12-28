# 7. The viewer, phones and tablets

One viewer (`app/ui/viewer.html` + `viewer.js`) serves every client: desktop
app windows, any browser at `/viewer.html`, the Android app and the iPhone
home-screen app. Connection logic without UI lives in
`app/ui/shared/session.js` (`ViewerSession`).

## Opening it

- Browser: `/viewer.html#<ID>` opens straight to the password screen (used by
  the website's "Connect" box and the share page's "Copy link").
- Desktop app: the home window opens a viewer window with the ID, a label and
  possibly a remembered password (`window.native.params()`).
- Without an ID it asks for one, and lists **"Your computers"**: every
  computer this browser connected to (`localStorage` `beamdesk-recent`, ID and
  name only, never a password, at most 20), each with a green (online) or red
  (offline) dot that follows the server live (`watch`, `app/ui/shared/presence.js`).
  The website's home page shows the same list under its Connect box. "Forget"
  removes one.

## The phone app (`app/ui/app.html`, 1.1)

The Android app and the iPhone home-screen app (manifest `start_url`) open
`/app.html`, the phone version of the desktop home:

- **Computers** tab: connect by ID; "Your computers" with online dots, ID,
  "password saved", last used; tap to connect, "⋯" for Connect, Rename,
  Forget the saved password, Remove.
- **Settings** tab: your name (shown to the other computer), default quality
  and view (the viewer's `quality`/`view` keys), server (Android: change it),
  clear the list, about.
- Connecting opens `/viewer.html?app#ID`; closing or ending goes back to
  `/app.html`.
- **Android:** passwords are remembered in the app's private storage
  (`savePassword`/`password`/`forgetPassword` on the bridge), "Remember" is
  ticked by default; a wrong saved password is forgotten. Back: from a
  connection asks "End the connection?", from Settings goes to Computers,
  from there leaves the app. iPhone: no password storage.

The desktop app's "Recent computers" list has the same dots, over the app's
own server connection; a change only swaps the dots, so a rename in progress
is kept. Grey means not known yet (no server connection).

## Toolbar

Peer name · display picker · **View** menu · **Keys** menu · Keyboard (phones)
· Sound · Files · Chat · Full screen · ping (click for stats) · Disconnect.

Buttons hide themselves when not allowed. For a screen shared from a browser
(watch only) only View, Chat, Full screen, ping and Disconnect remain, plus
Sound if the sharer shares sound. This follows the host's `allowed`
permissions (`setAllowed()` in `viewer.js`).

In full screen the toolbar moves into a drawer: a small arrow tab at the top
centre pulls it down and back up; a touch on the remote screen also puts it
away, and on desktops moving the mouse to the top edge opens it. Browsers that
support it go truly full screen. The Android app's WebView cannot, so the page
calls the bridge's `fullscreen(on)` and the app hides the status and
navigation bars (sticky immersive); the iPhone has neither, so there the page
only hides the toolbar. All of these set the `full` class on `<html>`. Opened
from the phone app (`?app`), Disconnect goes back to `/app.html`.

### View menu
Fit, original size, zoom steps (25 % to 500 %), stretch; quality
("Original quality" = `balanced`, "Lossless-like" = `sharp`, "Fastest" =
`speed`); view only; smooth scaling; screenshot.

### Keys menu
Ctrl+Alt+Del, Ctrl+Shift+Esc, Alt+Tab, Alt+F4, Print Screen, Win key combos,
F1–F12, "type the clipboard" and more (`viewer.js`, near the `combos` list).

### Shortcuts (handled locally, never sent)

| Keys | Action |
| --- | --- |
| Ctrl+Alt+F | Full screen. In full screen, keyboard lock sends Alt+Tab and the Windows key to the remote computer |
| Ctrl+Alt+0 / 1 | Fit / original size |
| Ctrl+Alt+Plus / Minus | Zoom |
| Ctrl+Alt+V | View only on/off |

### Stats panel
Path (direct or via relay), round trip, receive + decode time, decode time,
frame rate, bitrate, picture size, codec, packets lost. For browser shares
also "Passed on by N other viewers" and "Passing it on to N viewers".

## Ping

The viewer sends `ping` every 250 ms over the control channel; the host
answers with `pong`. The number on the toolbar is that round trip, so it also
shows when the host is overloaded. It is not the server's ping.

## Mouse pointer

The viewer shows exactly one pointer: a white one (`#pointer` in
`viewer.html`, the `pointer` section of `viewer.js`). While the mouse controls
the remote computer, the local system pointer is hidden over the remote screen
(`stage.style.cursor = 'none'`); in view-only mode it stays, and the white one
follows the remote pointer.

- **Shape.** The host reports it in a `cursor` message. A named shape (`css`:
  `text`, `pointer`, `ew-resize`...) is drawn from the white SVGs in `SHAPES`,
  with `ALIAS` folding similar names together. Windows sends names
  (`win32.js` matches the system cursors), and Linux does too when the X cursor
  has a theme name (`KINDS` in `x11.js`). A cursor that arrives only as a
  picture (Chrome-based apps on Linux, custom cursors) is painted solid white
  in its own outline (`whiten()`). The current kind is in
  `#pointer[data-kind]`.
- **Animation.** It grows a little while moving (`.moving`, removed 140 ms
  after the last move), pops in when the shape changes (`.changed`), and spins
  for `wait`. All of it is off under `prefers-reduced-motion`.
- **Lag.** It follows the local mouse at once and the remote pointer only
  when that moves by itself (400 ms after the last local move), or on touch.
- **X quirk.** Some X servers stop answering a connection about the cursor
  image once the shape changed, so `x11.js` reads it on its own connection and
  reopens that connection when the answer comes back empty.

The host's own picture does not contain the pointer on Linux; on Windows and
macOS it does and trails slightly.

## Phones and tablets (`app/ui/touch.js`)

The screen works like a laptop trackpad:

- one finger moves the pointer, tap clicks
- double tap and hold drags
- two-finger tap or long press right-clicks
- two fingers scroll, pinch zooms

The **Keyboard** button opens the phone keyboard plus a key row (Esc, Tab,
Ctrl, Alt, Shift, Win, arrows, Del, Home, End, PgUp, PgDn; modifiers stay
pressed until the next key). The key row starts with a **⌄ arrow** that closes
the keyboard, and on touch screens a round ⌄ button floats above any text box
being typed in (chat, password, ID). Android phones have no own button to drop
the keyboard, which is why these exist. On watch-only screens the Keyboard
button never appears.

## Android app (`android/`)

- A WebView wrapper, package `app.beamdesk`, Android 10 or newer.
- Opens `<server>/viewer.html`; the default server is
  `https://beamdesk-7v2r.onrender.com`. If it cannot load, it asks for a server
  address (same address rules as the desktop app) and remembers it.
- Because the pages come from the server, **every viewer change reaches
  Android users at once**, without a new APK. Only changes to the Java wrapper
  need a new APK.
- Clear-text HTTP is allowed for home-network servers; sessions are encrypted
  end to end anyway.

## iPhone and iPad

No App Store app. Open the website in **Safari**, go to the viewer, Share →
"Add to Home Screen". `manifest.webmanifest` makes it open full screen like an
app. It controls computers; it cannot share the phone's own screen.

## Limits of browsers

- Clipboard access needs `https` pages.
- A web page cannot control the real mouse and keyboard of its own computer,
  which is why a browser can only *be watched*, never controlled.
