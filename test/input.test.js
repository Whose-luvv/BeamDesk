'use strict';
const test = require('node:test'); const assert = require('node:assert'); const koffi = require('koffi');
const keymap = require('../app/input/keymap'); const { InputController } = require('../app/input');

test('every key has distinct native codes', () => {
  for (const i of [0, 1, 2]) { const v = Object.values(keymap).map((k) => k[i]).filter((x) => x !== null); assert.equal(new Set(v).size, v.length, `column ${i}`); }
});
test('Windows input records match the documented x64 layout', () => {
  const sent = []; const real = koffi.load; const metrics = { 76: -1920, 77: 0, 78: 3840, 79: 1080 };
  koffi.load = () => ({ func: (sig) => (/SendInput/.test(sig) ? (n, [rec], size) => { const b = Buffer.alloc(size); koffi.encode(b, 'INPUT', rec); sent.push(b); return n; } : /GetSystemMetrics/.test(sig) ? (i) => metrics[i] : /LoadCursor/.test(sig) ? (i, id) => id : () => 1) });
  let w; try { w = require('../app/input/win32')(); } finally { koffi.load = real; }
  w.move(0, 540); let b = sent.pop(); assert.equal(b.length, 40); assert.equal(b.readUInt32LE(0), 0);
  assert.equal(b.readInt32LE(8), Math.round((1920 * 65535) / 3839)); assert.equal(b.readInt32LE(12), Math.round((540 * 65535) / 1079)); assert.equal(b.readUInt32LE(20), 0xc001);
  w.wheel(0, 100); b = sent.pop(); assert.equal(b.readInt32LE(16), -120); assert.equal(b.readUInt32LE(20), 0x0800);
  w.key('ArrowLeft', false); b = sent.pop(); assert.equal(b.readUInt32LE(0), 1); assert.equal(b.readUInt16LE(8), 0); assert.equal(b.readUInt16LE(10), 0x4b); assert.equal(b.readUInt32LE(12), 0x8 | 0x1 | 0x2);
  w.key('KeyA', true); b = sent.pop(); assert.equal(b.readUInt16LE(10), 0x1e); assert.equal(b.readUInt32LE(12), 0x8);
  w.text('é'); assert.equal(sent.at(-2).readUInt16LE(10), 0xe9); assert.equal(sent.at(-2).readUInt32LE(12), 4);
});
test('controller clamps, ignores nonsense and releases everything', () => {
  const log = []; const b = new Proxy({ autoRepeats: true }, { get: (t, k) => (k in t ? t[k] : (...a) => log.push([k, ...a])) }); const c = new InputController(b);
  c.move({ x: 100, y: 0, width: 200, height: 100 }, 2, -1); assert.deepEqual(log.pop(), ['move', 299, 0]); c.move({ x: 0, y: 0, width: 1, height: 1 }, NaN, 0); c.key('constructor', 1); c.key('KeyA', 0); c.button(9, 1); c.button(1.5, 1); assert.equal(log.length, 0);
  c.key('KeyA', 1); c.key('KeyA', 1); c.button(0, 1); assert.equal(log.length, 2); c.releaseAll(); assert.deepEqual(log.slice(2), [['key', 'KeyA', false], ['button', 0, false]]);
});
