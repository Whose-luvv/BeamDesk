'use strict';
// Windows input through SendInput; cursor shapes matched to the system cursors.
const koffi = require('koffi');
const keymap = require('./keymap');

module.exports = function createWin32() {
  const user32 = koffi.load('user32.dll');
  koffi.struct('MOUSEINPUT', { dx: 'int32', dy: 'int32', mouseData: 'int32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t' });
  koffi.struct('KEYBDINPUT', { wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t' });
  const INPUT = koffi.struct('INPUT', { type: 'uint32', u: koffi.union({ mi: 'MOUSEINPUT', ki: 'KEYBDINPUT' }) });
  koffi.struct('POINT', { x: 'int32', y: 'int32' });
  const CURSORINFO = koffi.struct('CURSORINFO', { cbSize: 'uint32', flags: 'uint32', hCursor: 'intptr_t', pt: 'POINT' });

  const SendInput = user32.func('uint32 __stdcall SendInput(uint32 n, INPUT *inputs, int size)');
  const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int i)');
  const GetCursorInfo = user32.func('int __stdcall GetCursorInfo(_Inout_ CURSORINFO *ci)');
  const LoadCursorW = user32.func('intptr_t __stdcall LoadCursorW(intptr_t inst, intptr_t name)');

  const size = koffi.sizeof(INPUT);
  const mouse = (dwFlags, dx = 0, dy = 0, mouseData = 0) =>
    SendInput(1, [{ type: 0, u: { mi: { dx, dy, mouseData, dwFlags, time: 0, dwExtraInfo: 0 } } }], size);

  const MOVE = 0x0001 | 0x8000 | 0x4000; // MOVE | ABSOLUTE | VIRTUALDESK
  const BUTTONS = [[0x0002, 0x0004, 0], [0x0020, 0x0040, 0], [0x0008, 0x0010, 0], [0x0080, 0x0100, 1], [0x0080, 0x0100, 2]];
  const SHAPES = { 32512: 'default', 32513: 'text', 32514: 'wait', 32515: 'crosshair', 32642: 'nwse-resize', 32643: 'nesw-resize', 32644: 'ew-resize', 32645: 'ns-resize', 32646: 'move', 32648: 'not-allowed', 32649: 'pointer', 32650: 'progress', 32651: 'help' };
  const byHandle = new Map(Object.entries(SHAPES).map(([id, css]) => [String(LoadCursorW(0, Number(id))), css]));
  let last = null; let restX = 0; let restY = 0;

  return {
    backend: 'win32',
    autoRepeats: false,
    move(x, y) {
      const vx = GetSystemMetrics(76); const vy = GetSystemMetrics(77); const vw = GetSystemMetrics(78); const vh = GetSystemMetrics(79);
      mouse(MOVE, Math.round(((x - vx) * 65535) / Math.max(1, vw - 1)), Math.round(((y - vy) * 65535) / Math.max(1, vh - 1)));
    },
    button(b, down) { const e = BUTTONS[b]; if (e) mouse(down ? e[0] : e[1], 0, 0, e[2]); },
    wheel(dx, dy) { // 100 px = one notch = 120 units
      restY -= dy * 1.2; restX += dx * 1.2;
      const y = Math.trunc(restY); const x = Math.trunc(restX);
      if (y) { mouse(0x0800, 0, 0, y); restY -= y; }
      if (x) { mouse(0x1000, 0, 0, x); restX -= x; }
    },
    key(code, down) {
      const k = keymap[code];
      if (!k) return;
      const dwFlags = 0x0008 | (k[1] & 0xe000 ? 0x0001 : 0) | (down ? 0 : 0x0002);
      SendInput(1, [{ type: 1, u: { ki: { wVk: 0, wScan: k[1] & 0xff, dwFlags, time: 0, dwExtraInfo: 0 } } }], size);
    },
    text(s) {
      for (const c of s) {
        if (c === '\n') { this.key('Enter', true); this.key('Enter', false); continue; }
        for (let i = 0; i < c.length; i++) for (const up of [0, 0x0002]) {
          SendInput(1, [{ type: 1, u: { ki: { wVk: 0, wScan: c.charCodeAt(i), dwFlags: 0x0004 | up, time: 0, dwExtraInfo: 0 } } }], size); // KEYEVENTF_UNICODE
        }
      }
    },
    cursor(force) {
      const ci = { cbSize: koffi.sizeof(CURSORINFO), flags: 0, hCursor: 0, pt: { x: 0, y: 0 } };
      if (!GetCursorInfo(ci)) return null;
      const css = ci.flags & 1 ? byHandle.get(String(ci.hCursor)) || 'default' : 'none';
      const out = { x: ci.pt.x, y: ci.pt.y };
      if (force || css !== last) { last = css; out.shape = { css }; }
      return out;
    },
    close() {},
  };
};
