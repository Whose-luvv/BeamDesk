'use strict';
// Runs as plain Node (ELECTRON_RUN_AS_NODE) next to the SYSTEM host on
// Windows (app/winhost.js). Windows has one desktop for the normal screen and
// another for the sign-in, lock and UAC screens; input and the pointer only
// work from a thread on the desktop that currently gets input. This process
// has no windows, so its thread can follow that desktop.
const koffi = require('koffi');
const { InputController } = require('./index');

const user32 = koffi.load('user32.dll');
const OpenInputDesktop = user32.func('void * __stdcall OpenInputDesktop(uint32 flags, int inherit, uint32 access)');
const SetThreadDesktop = user32.func('int __stdcall SetThreadDesktop(void *desk)');
const CloseDesktop = user32.func('int __stdcall CloseDesktop(void *desk)');
const GetUserObjectInformationW = user32.func('int __stdcall GetUserObjectInformationW(void *obj, int index, _Out_ uint8_t *info, uint32 length, _Out_ uint32 *needed)');
let SendSAS = null;
try { SendSAS = koffi.load('sas.dll').func('void __stdcall SendSAS(int asUser)'); } catch { /* older Windows */ }

const GENERIC_ALL = 0x10000000;
let current = null; let currentName = ''; let checked = 0;
function nameOf(desk) {
  const buf = Buffer.alloc(512); const needed = [0];
  return GetUserObjectInformationW(desk, 2 /* UOI_NAME */, buf, buf.length, needed) ? buf.toString('utf16le').replace(/\0.*$/s, '') : '';
}
/** Moves this thread to the input desktop when it changed (checked at most
 *  every 100 ms, or at once when `force`). */
function follow(force) {
  const now = Date.now();
  if (!force && now - checked < 100) return;
  checked = now;
  const desk = OpenInputDesktop(0, 0, GENERIC_ALL);
  if (!desk) return;
  const name = nameOf(desk);
  if (name && name === currentName) { CloseDesktop(desk); return; }
  if (SetThreadDesktop(desk)) {
    if (current) CloseDesktop(current);
    current = desk; currentName = name;
  } else CloseDesktop(desk);
}

let ctl = null;
try {
  follow(true);
  const made = InputController.create();
  if (!made.controller) throw new Error(made.error);
  ctl = made.controller;
} catch (e) { process.send?.({ error: e.message }); }

let timer = null; let first = true; let last = null;
function poll() {
  follow(false);
  const c = ctl?.cursor(first);
  if (!c || (!c.shape && last && c.x === last.x && c.y === last.y)) return;
  first = false; last = c;
  process.send?.({ cursor: c });
}

process.on('message', ([kind, a, b, c]) => {
  if (!ctl) return;
  follow(false);
  try {
    if (kind === 'move') ctl.move(a, b, c);
    else if (kind === 'button') ctl.button(a, b);
    else if (kind === 'wheel') ctl.wheel(a, b);
    else if (kind === 'key') ctl.key(a, b);
    else if (kind === 'text') ctl.text(a);
    else if (kind === 'release') ctl.releaseAll();
    else if (kind === 'sas') SendSAS?.(0);
    else if (kind === 'active') {
      clearInterval(timer); timer = null;
      if (a) { first = true; last = null; timer = setInterval(poll, 16); }
    }
  } catch (e) { process.send?.({ error: e.message }); }
});
process.on('disconnect', () => process.exit(0));
