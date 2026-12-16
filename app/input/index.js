'use strict';
const keymap = require('./keymap');

/** Platform input backend, plus bookkeeping so nothing stays stuck down. */
class InputController {
  constructor(backend) { this.b = backend; this.keys = new Set(); this.buttons = new Set(); }

  static create() {
    const wayland = process.platform === 'linux' && (process.env.XDG_SESSION_TYPE === 'wayland' || process.env.WAYLAND_DISPLAY);
    if (wayland) return { controller: null, error: 'Remote control needs an X11 session. On this Wayland session others can only view the screen; pick "Ubuntu on Xorg" (or similar) at login to allow control.' };
    const file = { linux: './x11', win32: './win32', darwin: './darwin' }[process.platform];
    if (!file) return { controller: null, error: `Remote control is not supported on ${process.platform}` };
    try { return { controller: new InputController(require(file)()), error: null }; } catch (e) { return { controller: null, error: e.message }; }
  }

  /** x and y are 0..1 inside `rect`, the display's area in native pixels. */
  move(rect, x, y) {
    const clamp = (v) => Math.min(1, Math.max(0, v));
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    this.b.move(rect.x + clamp(x) * (rect.width - 1), rect.y + clamp(y) * (rect.height - 1));
  }
  button(b, down) {
    if (!Number.isInteger(b) || b < 0 || b > 4 || this.buttons.has(b) === !!down) return;
    if (down) this.buttons.add(b); else this.buttons.delete(b);
    this.b.button(b, !!down);
  }
  wheel(dx, dy) {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    const lim = (v) => Math.min(2000, Math.max(-2000, v));
    this.b.wheel(lim(dx), lim(dy));
  }
  key(code, down) {
    if (!Object.hasOwn(keymap, code)) return;
    const held = this.keys.has(code);
    if (!down && !held) return;
    if (down && held && this.b.autoRepeats) return;
    if (down) this.keys.add(code); else this.keys.delete(code);
    this.b.key(code, !!down);
  }
  text(s) { if (typeof s === 'string') this.b.text(s.replace(/\r\n?/g, '\n').slice(0, 5000)); }
  releaseAll() {
    for (const k of this.keys) this.b.key(k, false);
    for (const b of this.buttons) this.b.button(b, false);
    this.keys.clear(); this.buttons.clear();
  }
  cursor(force) { return this.b.cursor(force); }
}
module.exports = { InputController };
