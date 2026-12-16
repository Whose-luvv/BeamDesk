'use strict';
// macOS input through Quartz events. Needs the Accessibility permission.
const koffi = require('koffi');
const { systemPreferences } = require('electron');
const keymap = require('./keymap');

module.exports = function createDarwin() {
  if (!systemPreferences.isTrustedAccessibilityClient(true)) {
    throw new Error('Allow BeamDesk under System Settings > Privacy & Security > Accessibility, then restart it');
  }
  const cg = koffi.load('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices');
  koffi.struct('CGPoint', { x: 'double', y: 'double' });
  const mouseEvent = cg.func('void *CGEventCreateMouseEvent(void *src, uint32 type, CGPoint pos, uint32 button)');
  const keyEvent = cg.func('void *CGEventCreateKeyboardEvent(void *src, uint16 key, bool down)');
  const wheelEvent = cg.func('void *CGEventCreateScrollWheelEvent2(void *src, uint32 units, uint32 count, int32 w1, int32 w2, int32 w3)');
  const setField = cg.func('void CGEventSetIntegerValueField(void *e, uint32 field, int64 v)');
  const setFlags = cg.func('void CGEventSetFlags(void *e, uint64 flags)');
  const post = cg.func('void CGEventPost(uint32 tap, void *e)');
  const release = cg.func('void CFRelease(void *e)');
  const createEvent = cg.func('void *CGEventCreate(void *src)');
  const location = cg.func('CGPoint CGEventGetLocation(void *e)');

  const setText = cg.func('void CGEventKeyboardSetUnicodeString(void *e, ulong n, const uint16 *s)');

  const FLAGS = { ShiftLeft: 0x20000, ShiftRight: 0x20000, ControlLeft: 0x40000, ControlRight: 0x40000, AltLeft: 0x80000, AltRight: 0x80000, MetaLeft: 0x100000, MetaRight: 0x100000 };
  const held = new Set();
  const down = new Set();
  let pos = { x: 0, y: 0 }; let clicks = 1; let lastClick = { t: 0, b: -1, x: 0, y: 0 }; let sentShape = false;
  const flags = () => [...held].reduce((f, k) => f | FLAGS[k], 0);
  const emit = (e) => { if (!e) return; setFlags(e, flags()); post(0, e); release(e); };
  const cgButton = (b) => [0, 2, 1, 3, 4][b];

  return {
    backend: 'darwin',
    autoRepeats: false,
    move(x, y) {
      pos = { x, y };
      const b = down.has(0) ? 0 : down.has(2) ? 2 : down.size ? [...down][0] : null;
      const type = b === null ? 5 : b === 0 ? 6 : b === 2 ? 7 : 27;
      emit(mouseEvent(null, type, pos, b === null ? 0 : cgButton(b)));
    },
    button(b, isDown) {
      if (b < 0 || b > 4) return;
      if (isDown) {
        const now = Date.now(); const l = lastClick;
        clicks = l.b === b && now - l.t < 400 && Math.hypot(l.x - pos.x, l.y - pos.y) < 5 ? clicks + 1 : 1;
        lastClick = { t: now, b, ...pos };
        down.add(b);
      } else down.delete(b);
      const type = b === 0 ? (isDown ? 1 : 2) : b === 2 ? (isDown ? 3 : 4) : (isDown ? 25 : 26);
      const e = mouseEvent(null, type, pos, cgButton(b));
      if (e) setField(e, 1, clicks); // kCGMouseEventClickState, for double clicks
      emit(e);
    },
    wheel(dx, dy) { emit(wheelEvent(null, 0, 2, Math.round(-dy), Math.round(-dx), 0)); },
    key(code, isDown) {
      const k = keymap[code];
      if (!k || k[2] === null) return;
      if (FLAGS[code]) { if (isDown) held.add(code); else held.delete(code); }
      emit(keyEvent(null, k[2], isDown));
    },
    text(s) {
      for (const c of s) for (const isDown of [true, false]) {
        const e = keyEvent(null, c === '\n' ? 0x24 : 0, isDown);
        if (c !== '\n') setText(e, c.length, [...Array(c.length).keys()].map((i) => c.charCodeAt(i)));
        post(0, e); release(e);
      }
    },
    cursor(force) {
      const e = createEvent(null);
      if (!e) return null;
      const p = location(e); release(e);
      const out = { x: p.x, y: p.y };
      if (force || !sentShape) { sentShape = true; out.shape = { css: 'default' }; }
      return out;
    },
    close() {},
  };
};
