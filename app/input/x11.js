'use strict';
// Linux/X11 input through the XTEST extension; cursor shapes through XFixes.
const koffi = require('koffi');
const keymap = require('./keymap');

module.exports = function createX11() {
  const x11 = koffi.load('libX11.so.6');
  const xtst = koffi.load('libXtst.so.6');
  const xfixes = koffi.load('libXfixes.so.3');

  const XOpenDisplay = x11.func('void *XOpenDisplay(const char *name)');
  const XFlush = x11.func('int XFlush(void *d)');
  const XFree = x11.func('int XFree(void *p)');
  const XCloseDisplay = x11.func('int XCloseDisplay(void *d)');
  const XTestQueryExtension = xtst.func('int XTestQueryExtension(void *d, _Out_ int *a, _Out_ int *b, _Out_ int *c, _Out_ int *e)');
  const XFixesQueryExtension = xfixes.func('int XFixesQueryExtension(void *d, _Out_ int *a, _Out_ int *b)');
  const motion = xtst.func('int XTestFakeMotionEvent(void *d, int screen, int x, int y, unsigned long delay)');
  const button = xtst.func('int XTestFakeButtonEvent(void *d, unsigned int b, int press, unsigned long delay)');
  const key = xtst.func('int XTestFakeKeyEvent(void *d, unsigned int k, int press, unsigned long delay)');
  const CursorImage = koffi.struct('XFixesCursorImage', {
    x: 'short', y: 'short', width: 'ushort', height: 'ushort', xhot: 'ushort', yhot: 'ushort',
    serial: 'ulong', pixels: 'void *', atom: 'ulong', name: 'void *',
  });
  const getCursor = xfixes.func('void *XFixesGetCursorImage(void *d)');

  const keysymToCode = x11.func('uchar XKeysymToKeycode(void *d, ulong sym)');
  const codeToKeysym = x11.func('ulong XkbKeycodeToKeysym(void *d, uchar code, int group, int level)');
  const changeMapping = x11.func('int XChangeKeyboardMapping(void *d, int first, int per, const ulong *syms, int n)');
  const XSync = x11.func('int XSync(void *d, int discard)');

  const dpy = XOpenDisplay(null);
  if (!dpy) throw new Error('Cannot open the X display');
  if (!XTestQueryExtension(dpy, [0], [0], [0], [0])) { XCloseDisplay(dpy); throw new Error('The X server has no XTEST extension'); }
  const hasFixes = !!XFixesQueryExtension(dpy, [0], [0]);
  const BUTTONS = [1, 2, 3, 8, 9]; // DOM left, middle, right, back, forward
  let scrollX = 0; let scrollY = 0;
  let lastSerial = null;
  // The pointer's picture is read on a connection of its own. Some X servers
  // stop answering a connection about the pointer once its shape changed,
  // while a new connection gets the new shape: so an empty answer reopens it.
  let curDpy = XOpenDisplay(null) || dpy; let reopenAt = 0;
  function readCursor() {
    let p = getCursor(curDpy);
    if (!p && Date.now() > reopenAt) {
      reopenAt = Date.now() + 250;
      const fresh = XOpenDisplay(null);
      if (fresh) { if (curDpy !== dpy) XCloseDisplay(curDpy); curDpy = fresh; p = getCursor(curDpy); }
    }
    return p;
  }
  // X cursor names (themes use both the old X names and the CSS ones) to the
  // kind of pointer the viewer draws.
  const KINDS = {
    default: ['left_ptr', 'default', 'arrow', 'top_left_arrow', 'right_ptr', 'context-menu'],
    text: ['xterm', 'text', 'ibeam', 'vertical-text'],
    pointer: ['hand', 'hand1', 'hand2', 'pointer', 'pointing_hand', 'e29285e634086352946a0e7090d73106', '9d800788f1b08800ae810202380a0822'],
    wait: ['watch', 'wait'], progress: ['left_ptr_watch', 'progress', '08e8e1c95fe2fc01f976f1e063a24ccd', '3ecb610c1bf2410f44200f48c40d3599'],
    crosshair: ['crosshair', 'cross', 'tcross', 'cell', 'plus'], move: ['fleur', 'move', 'all-scroll', 'size_all'],
    'not-allowed': ['not-allowed', 'crossed_circle', 'no-drop', 'circle', 'forbidden'],
    'ew-resize': ['sb_h_double_arrow', 'h_double_arrow', 'ew-resize', 'col-resize', 'left_side', 'right_side', 'e-resize', 'w-resize', 'size_hor', 'split_h'],
    'ns-resize': ['sb_v_double_arrow', 'v_double_arrow', 'ns-resize', 'row-resize', 'top_side', 'bottom_side', 'n-resize', 's-resize', 'size_ver', 'split_v'],
    'nwse-resize': ['bd_double_arrow', 'nwse-resize', 'top_left_corner', 'bottom_right_corner', 'nw-resize', 'se-resize', 'size_fdiag'],
    'nesw-resize': ['fd_double_arrow', 'nesw-resize', 'top_right_corner', 'bottom_left_corner', 'ne-resize', 'sw-resize', 'size_bdiag'],
    help: ['question_arrow', 'help', 'whats_this', 'left_ptr_help'], grab: ['grab', 'openhand', 'grabbing', 'closedhand', 'dnd-move'],
  };
  const KIND = new Map(Object.entries(KINDS).flatMap(([css, names]) => names.map((n) => [n, css])));

  const click = (b) => { button(dpy, b, 1, 0); button(dpy, b, 0, 0); };

  // Characters the keyboard layout lacks are put on an unused key for a moment.
  let spare = 0;
  for (let k = 255; k > 8 && !spare; k--) if (![0, 1, 2, 3].some((l) => Number(codeToKeysym(dpy, k, 0, l)))) spare = k;
  const usleep = koffi.load('libc.so.6').func('int usleep(uint us)');
  function type(char) {
    const cp = char.codePointAt(0);
    const sym = char === '\n' ? 0xff0d : char === '\t' ? 0xff09 : cp < 0x100 ? cp : 0x1000000 + cp;
    if (cp < 32 && sym === cp) return;
    let code = keysymToCode(dpy, sym); let shift = false;
    if (code && Number(codeToKeysym(dpy, code, 0, 0)) !== sym) { shift = Number(codeToKeysym(dpy, code, 0, 1)) === sym; if (!shift) code = 0; }
    const remap = !code && spare;
    if (remap) { code = spare; changeMapping(dpy, code, 1, [sym], 1); XSync(dpy, 0); usleep(12000); }
    if (!code) return;
    if (shift) key(dpy, 50, 1, 0);
    key(dpy, code, 1, 0); key(dpy, code, 0, 0);
    if (shift) key(dpy, 50, 0, 0);
    XFlush(dpy);
    if (remap) { XSync(dpy, 0); usleep(12000); changeMapping(dpy, code, 1, [0], 1); XFlush(dpy); }
  }

  return {
    backend: 'x11',
    text(s) { for (const c of s) type(c); },
    autoRepeats: true, // the X server repeats held keys by itself
    move(x, y) { motion(dpy, -1, Math.round(x), Math.round(y), 0); XFlush(dpy); },
    button(b, down) { if (BUTTONS[b]) { button(dpy, BUTTONS[b], down ? 1 : 0, 0); XFlush(dpy); } },
    wheel(dx, dy) { // pixels; X11 only knows notches of about 100 px
      scrollX += dx; scrollY += dy;
      for (; scrollY >= 50; scrollY -= 100) click(5);
      for (; scrollY <= -50; scrollY += 100) click(4);
      for (; scrollX >= 50; scrollX -= 100) click(7);
      for (; scrollX <= -50; scrollX += 100) click(6);
      XFlush(dpy);
    },
    key(code, down) { const k = keymap[code]; if (k) { key(dpy, k[0] + 8, down ? 1 : 0, 0); XFlush(dpy); } },
    /** Pointer position, plus the shape when it changed since the last call. */
    cursor(force) {
      if (!hasFixes) return null;
      const p = readCursor();
      if (!p) return null;
      const c = koffi.decode(p, CursorImage);
      const out = { x: c.x, y: c.y };
      if (force || c.serial !== lastSerial) {
        lastSerial = c.serial;
        const n = c.width * c.height;
        // Xlib stores each 32-bit premultiplied ARGB pixel in a C long.
        const px = koffi.decode(c.pixels, koffi.array('ulong', n, 'Array'));
        const rgba = Buffer.alloc(n * 4);
        for (let i = 0; i < n; i++) {
          const v = Number(px[i]) >>> 0; const a = v >>> 24;
          if (!a) continue;
          rgba[i * 4] = Math.min(255, ((v >>> 16) & 255) * 255 / a);
          rgba[i * 4 + 1] = Math.min(255, ((v >>> 8) & 255) * 255 / a);
          rgba[i * 4 + 2] = Math.min(255, (v & 255) * 255 / a);
          rgba[i * 4 + 3] = a;
        }
        out.shape = { w: c.width, h: c.height, hx: c.xhot, hy: c.yhot, rgba };
        let name = '';
        try { name = c.name ? koffi.decode(c.name, 'char', -1) : ''; } catch { /* unnamed */ }
        const css = KIND.get(name);
        if (css) out.shape = { css }; // named: viewers draw their own
      }
      XFree(p);
      return out;
    },
    close() { if (curDpy !== dpy) XCloseDisplay(curDpy); XCloseDisplay(dpy); },
  };
};
