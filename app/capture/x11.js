'use strict';
// Screen capture for Linux/X11. Loaded by ui/capture-worker.js, a worker thread
// of the process that also encodes the video: passing raw frames between
// processes instead costs about 45 ms each at 1080p.
//
// Chromium's own X11 capture compares whole frames and manages about 30 fps at
// 1080p. Here the X server tells us what changed (XDamage); the changed band of
// rows is read through shared memory within milliseconds of being drawn. The
// mouse pointer is never part of the picture.
const path = require('node:path');
const koffi = require('koffi');

/** The C converter is optional: without it frames go out as RGB, a bit slower. */
function loadConverter() {
  const file = path.join(__dirname, `convert-${process.arch}.so`).replace('app.asar', 'app.asar.unpacked');
  try { return koffi.load(file).func('void beamdesk_i420(void *src, int stride, void *dst, int w, int h, int y0, int rows)'); } catch { return null; }
}

module.exports = function createCapture(rect) {
  const x11 = koffi.load('libX11.so.6'); const xext = koffi.load('libXext.so.6');
  const xdmg = koffi.load('libXdamage.so.1'); const xfix = koffi.load('libXfixes.so.3'); const libc = koffi.load('libc.so.6');
  koffi.struct('XShmSegmentInfo', { shmseg: 'ulong', shmid: 'int', shmaddr: 'void *', readOnly: 'int' });
  const XRectangle = koffi.struct('XRectangle', { x: 'short', y: 'short', width: 'ushort', height: 'ushort' });
  const XImage = koffi.struct('XImageHead', { width: 'int', height: 'int', xoffset: 'int', format: 'int', data: 'void *', byte_order: 'int', bitmap_unit: 'int', bitmap_bit_order: 'int', bitmap_pad: 'int', depth: 'int', bytes_per_line: 'int', bits_per_pixel: 'int' });

  const XOpenDisplay = x11.func('void *XOpenDisplay(const char *n)');
  const XDefaultScreen = x11.func('int XDefaultScreen(void *d)');
  const XDefaultRootWindow = x11.func('ulong XDefaultRootWindow(void *d)');
  const XDefaultVisual = x11.func('void *XDefaultVisual(void *d, int s)');
  const XDefaultDepth = x11.func('int XDefaultDepth(void *d, int s)');
  const XSync = x11.func('int XSync(void *d, int discard)');
  const XPending = x11.func('int XPending(void *d)');
  const XNextEvent = x11.func('int XNextEvent(void *d, void *ev)');
  const XFree = x11.func('int XFree(void *p)');
  const XShmQueryExtension = xext.func('int XShmQueryExtension(void *d)');
  const XShmCreateImage = xext.func('void *XShmCreateImage(void *d, void *vis, uint depth, int fmt, void *data, void *info, uint w, uint h)');
  const XShmAttach = xext.func('int XShmAttach(void *d, void *info)');
  const XShmGetImage = xext.func('int XShmGetImage(void *d, ulong win, void *img, int x, int y, ulong planes)');
  const XDamageQueryExtension = xdmg.func('int XDamageQueryExtension(void *d, _Out_ int *ev, _Out_ int *err)');
  const XDamageCreate = xdmg.func('ulong XDamageCreate(void *d, ulong win, int level)');
  const XDamageSubtract = xdmg.func('void XDamageSubtract(void *d, ulong damage, ulong repair, ulong parts)');
  const XFixesQueryExtension = xfix.func('int XFixesQueryExtension(void *d, _Out_ int *ev, _Out_ int *err)');
  const XFixesCreateRegion = xfix.func('ulong XFixesCreateRegion(void *d, void *rects, int n)');
  const XFixesFetchRegionAndBounds = xfix.func('void *XFixesFetchRegionAndBounds(void *d, ulong region, _Out_ int *n, _Out_ XRectangle *bounds)');
  const shmget = libc.func('int shmget(int key, size_t size, int flags)');
  const shmat = libc.func('void *shmat(int id, void *addr, int flags)');
  const shmctl = libc.func('int shmctl(int id, int cmd, void *buf)');

  const memcpy = libc.func('void *memcpy(void *dst, void *src, size_t n)');

  // Xlib's default reaction to an error, such as a screen that just shrank, is
  // to exit the process. Any harmless function will do as a replacement; the
  // failed call then reports the problem through its return value.
  const XSetErrorHandler = x11.func('void *XSetErrorHandler(void *fn)');
  XSetErrorHandler(libc.symbol('getpid', 'void *'));
  const XCloseDisplay = x11.func('int XCloseDisplay(void *d)');
  const shmdt = libc.func('int shmdt(void *p)');

  const d = XOpenDisplay(null);
  if (!d) throw new Error('Cannot open the X display');
  if (!XShmQueryExtension(d) || !XFixesQueryExtension(d, [0], [0]) || !XDamageQueryExtension(d, [0], [0])) throw new Error('The X server lacks MIT-SHM, XFIXES or DAMAGE');
  const screen = XDefaultScreen(d); const root = XDefaultRootWindow(d); const depth = XDefaultDepth(d, screen);
  if (depth !== 24 && depth !== 32) throw new Error(`Unsupported colour depth ${depth}`);

  // Video codecs need even sizes.
  const width = rect.width & ~1; const height = rect.height & ~1; const stride = width * 4;
  const id = shmget(0, stride * height, 0o1600); // IPC_CREAT | rw-------
  if (id < 0) throw new Error('No shared memory for the screen image');
  const mem = shmat(id, null, 0); const base = BigInt(koffi.address(mem));
  const info = koffi.alloc('XShmSegmentInfo', 1);
  koffi.encode(info, 'XShmSegmentInfo', { shmseg: 0, shmid: id, shmaddr: mem, readOnly: 0 });
  const img = XShmCreateImage(d, XDefaultVisual(d, screen), depth, 2 /* ZPixmap */, null, info, width, height);
  const head = koffi.decode(img, XImage);
  if (head.bits_per_pixel !== 32 || head.bytes_per_line !== stride) throw new Error('Unsupported pixel layout');
  XShmAttach(d, info); XSync(d, 0);
  shmctl(id, 0 /* IPC_RMID: freed once everybody detached */, null);

  const convert = loadConverter();
  koffi.struct('pollfd', { fd: 'int', events: 'short', revents: 'short' });
  const pollFd = libc.func('int poll(_Inout_ pollfd *fds, ulong n, int ms)');
  const usleep = libc.func('int usleep(uint us)');
  const socket = [{ fd: x11.func('int XConnectionNumber(void *d)')(d), events: 1 /* POLLIN */, revents: 0 }];

  const damage = XDamageCreate(d, root, 3 /* XDamageReportNonEmpty */);
  const region = XFixesCreateRegion(d, null, 0);
  const event = koffi.alloc('long', 24); // XEvent
  let top = 0; let bottom = height; // rows waiting to be read; all at first

  return {
    width, height,
    format: convert ? 'I420' : 'BGRX',
    bytes: convert ? (width * height * 3) / 2 : width * height * 4,
    /** Sleeps until the screen changes, or for `ms` when a change is waiting. */
    wait(ms) {
      if (ms <= 0) return;
      if (bottom > top) usleep(Math.round(ms * 1000));
      else if (!XPending(d)) pollFd(socket, 1, Math.ceil(ms));
    },
    /** Collects changes; true when something inside our area changed. */
    poll() {
      if (XPending(d)) {
        while (XPending(d)) XNextEvent(d, event); // damage is all we subscribed to
        XDamageSubtract(d, damage, 0, region);
        const n = [0]; const b = [{}];
        const rects = XFixesFetchRegionAndBounds(d, region, n, b);
        if (rects) {
          for (const r of koffi.decode(rects, koffi.array(XRectangle, n[0]))) {
            const y0 = Math.max(0, r.y - rect.y); const y1 = Math.min(height, r.y + r.height - rect.y);
            if (y1 <= y0 || r.x + r.width <= rect.x || r.x >= rect.x + width) continue;
            top = Math.min(top, y0); bottom = Math.max(bottom, y1);
          }
          XFree(rects);
        }
      }
      return bottom > top;
    },
    /** Copies the changed rows into `pixels`, a buffer for the whole picture. */
    grab(pixels) {
      const y = top & ~1; const h = ((bottom + 1) & ~1) - y; // whole 2x2 blocks
      top = height; bottom = 0;
      const addr = base + BigInt(y * stride);
      // Shrink the image to the band; its data pointer selects the shm offset.
      koffi.encode(img, 4, 'int', h); koffi.encode(img, 16, 'void *', addr);
      if (!XShmGetImage(d, root, img, rect.x, rect.y + y, 0xffffffffn)) throw new Error('Reading the screen failed');
      if (convert) convert(addr, stride, pixels, width, height, y, h);
      else memcpy(pixels.subarray(y * stride, (y + h) * stride), addr, h * stride);
    },
    close() { XCloseDisplay(d); shmdt(mem); },
  };
};
