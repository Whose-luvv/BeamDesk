'use strict';
// Windows: BeamDesk at the sign-in screen, the lock screen and UAC prompts.
//
// The BeamDesk Windows service (native/winservice) runs "BeamDesk.exe
// --system-host" as SYSTEM in the console session. That hidden host is the
// one viewers connect to, at every screen. The BeamDesk window of whoever is
// signed in is only its face (app/link.js). This file has the Windows parts
// both sides need.
const fs = require('node:fs');
const path = require('node:path');
const { execFile, execFileSync, fork } = require('node:child_process');

const SERVICE = 'BeamDesk';
const DATA = path.join(process.env.ProgramData || 'C:\\ProgramData', 'BeamDesk');
const LINK_FILE = path.join(DATA, 'link.json');
const sys32 = (exe) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', exe);

/** 'running', 'stopped', 'disabled' or null when the service is not installed. */
function serviceState() {
  if (process.platform !== 'win32') return null;
  try {
    const q = execFileSync(sys32('sc.exe'), ['qc', SERVICE], { timeout: 8000, windowsHide: true }).toString();
    if (/START_TYPE\s*:\s*4/.test(q)) return 'disabled';
    const s = execFileSync(sys32('sc.exe'), ['query', SERVICE], { timeout: 8000, windowsHide: true }).toString();
    return /STATE\s*:\s*4/.test(s) ? 'running' : 'stopped';
  } catch { return null; }
}

/** Turns the service on or off; Windows asks for administrator approval. */
function setService(on) {
  const steps = on
    ? `sc.exe config ${SERVICE} start= auto; sc.exe start ${SERVICE}`
    : `sc.exe stop ${SERVICE}; sc.exe config ${SERVICE} start= disabled`;
  const ps = `Start-Process -FilePath powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-Command','${steps}'`;
  return new Promise((resolve) => {
    execFile(sys32('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 180_000, windowsHide: true }, (err) => {
      const now = serviceState();
      resolve(on ? (now === 'running' ? null : err ? 'Not changed: administrator approval was not given.' : 'The BeamDesk service did not start.')
        : (now === 'disabled' || now === null ? null : 'Not changed: administrator approval was not given.'));
    });
  });
}

/** Where the window finds the host: { port, secret, pid } or null. */
function readLink() {
  try { const l = JSON.parse(fs.readFileSync(LINK_FILE, 'utf8')); return Number.isInteger(l.port) && typeof l.secret === 'string' ? l : null; } catch { return null; }
}

// --- the SYSTEM host's side ---------------------------------------------------

let win32 = null;
function api() {
  if (win32) return win32;
  const koffi = require('koffi');
  const kernel32 = koffi.load('kernel32.dll'); const wtsapi = koffi.load('wtsapi32.dll'); const advapi = koffi.load('advapi32.dll');
  const SA = koffi.struct('BEAMDESK_SECURITY_ATTRIBUTES', { nLength: 'uint32', lpSecurityDescriptor: 'void *', bInheritHandle: 'int' });
  win32 = {
    koffi, SA,
    ProcessIdToSessionId: kernel32.func('int __stdcall ProcessIdToSessionId(uint32 pid, _Out_ uint32 *session)'),
    GetCurrentProcessId: kernel32.func('uint32 __stdcall GetCurrentProcessId()'),
    WTSQueryUserToken: wtsapi.func('int __stdcall WTSQueryUserToken(uint32 session, _Out_ void **token)'),
    GetTokenInformation: advapi.func('int __stdcall GetTokenInformation(void *token, int cls, _Out_ uint8_t *info, uint32 length, _Out_ uint32 *needed)'),
    ConvertSidToStringSidW: advapi.func('int __stdcall ConvertSidToStringSidW(void *sid, _Out_ void **text)'),
    ConvertSDDL: advapi.func('int __stdcall ConvertStringSecurityDescriptorToSecurityDescriptorW(const char16_t *sddl, uint32 revision, _Out_ void **sd, void *size)'),
    CreateFileW: kernel32.func('void * __stdcall CreateFileW(const char16_t *name, uint32 access, uint32 share, BEAMDESK_SECURITY_ATTRIBUTES *sa, uint32 disposition, uint32 flags, void *template)'),
    WriteFile: kernel32.func('int __stdcall WriteFile(void *file, const uint8_t *data, uint32 length, _Out_ uint32 *written, void *overlapped)'),
    CloseHandle: kernel32.func('int __stdcall CloseHandle(void *handle)'),
    LocalFree: kernel32.func('void * __stdcall LocalFree(void *memory)'),
    GetLastError: kernel32.func('uint32 __stdcall GetLastError()'),
  };
  return win32;
}
/** Who is signed in on this host's session, as their SID ('S-1-5-21-...'),
 *  or '' at the sign-in screen. Locked counts as signed in. */
function consoleUser() {
  const w = api(); const s = [0];
  if (!w.ProcessIdToSessionId(w.GetCurrentProcessId(), s)) return '';
  const token = [null];
  if (!w.WTSQueryUserToken(s[0], token) || !token[0]) return ''; // nobody signed in
  try {
    const buf = Buffer.alloc(256); const needed = [0];
    if (!w.GetTokenInformation(token[0], 1 /* TokenUser */, buf, buf.length, needed)) return '';
    const sid = w.koffi.decode(buf, 'void *'); // TOKEN_USER.User.Sid
    const text = [null];
    if (!w.ConvertSidToStringSidW(sid, text) || !text[0]) return '';
    try { return w.koffi.decode.string16(text[0]); } finally { w.LocalFree(text[0]); }
  } finally { w.CloseHandle(token[0]); }
}

/** Writes link.json readable only by SYSTEM, administrators and the person
 *  with SID `user`. The folder is closed to normal users (installer), so
 *  nobody can plant a link there; the file is created with its rights already
 *  set (no icacls: starting programs every few seconds shows the busy cursor)
 *  and then gets its final name. */
function writeLink(link, user) {
  if (user && !/^S-1-[0-9-]+$/.test(user)) throw new Error(`Not a SID: ${user}`);
  fs.mkdirSync(DATA, { recursive: true });
  const w = api();
  const tmp = `${LINK_FILE}.${process.pid}.tmp`;
  fs.rmSync(tmp, { force: true });
  const sddl = `D:P(A;;FA;;;SY)(A;;FA;;;BA)${user ? `(A;;FR;;;${user})` : ''}`;
  const sd = [null];
  if (!w.ConvertSDDL(sddl, 1, sd, null) || !sd[0]) throw new Error(`Security descriptor: error ${w.GetLastError()}`);
  try {
    const sa = { nLength: w.koffi.sizeof(w.SA), lpSecurityDescriptor: sd[0], bInheritHandle: 0 };
    // GENERIC_WRITE, no sharing, CREATE_NEW, FILE_ATTRIBUTE_NORMAL
    const h = w.CreateFileW(tmp, 0x40000000, 0, sa, 1, 0x80, null);
    if (!h || w.koffi.address(h) === 0xFFFFFFFFFFFFFFFFn) throw new Error(`Link file: error ${w.GetLastError()}`);
    try {
      const data = Buffer.from(JSON.stringify(link)); const written = [0];
      if (!w.WriteFile(h, data, data.length, written, null) || written[0] !== data.length) throw new Error(`Link file write: error ${w.GetLastError()}`);
    } finally { w.CloseHandle(h); }
  } finally { w.LocalFree(sd[0]); }
  fs.renameSync(tmp, LINK_FILE);
}

/** Input from a helper process that keeps its thread on the desktop that
 *  gets input (sign-in, lock and UAC screens are a different desktop than
 *  the normal one). The main process owns windows and so cannot switch. */
function deskInput(onCursor) {
  let child = null; let last = null; let gone = false;
  const start = () => {
    if (gone) return;
    child = fork(path.join(__dirname, 'input', 'desk-helper.js'), [], { execPath: process.execPath, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    child.on('message', (m) => { if (m?.cursor) { last = m.cursor; onCursor?.(m.cursor); } else if (m?.error) console.error('Input helper:', m.error); });
    child.on('exit', () => { child = null; setTimeout(start, 1000); });
  };
  start();
  const send = (...m) => { try { child?.send(m); } catch { /* restarting */ } };
  const keys = new Set();
  return {
    b: { backend: 'win32-desktop' },
    move: (rect, x, y) => send('move', rect, x, y),
    button: (b, down) => send('button', b, down),
    wheel: (dx, dy) => send('wheel', dx, dy),
    key(code, down) {
      if (down) keys.add(code); else keys.delete(code);
      // Ctrl+Alt+Del cannot be typed by a program; Windows offers it to SYSTEM.
      if (down && code === 'Delete' && [...keys].some((k) => k.startsWith('Control')) && [...keys].some((k) => k.startsWith('Alt'))) { send('sas'); return; }
      send('key', code, down);
    },
    text: (s) => send('text', s),
    releaseAll: () => { keys.clear(); send('release'); },
    active: (on) => send('active', on),
    cursor() { const c = last; if (c) last = c.shape ? { x: c.x, y: c.y } : c; return c; },
    close() { gone = true; child?.kill(); },
  };
}

module.exports = { SERVICE, DATA, LINK_FILE, serviceState, setService, readLink, consoleUser, writeLink, deskInput };
