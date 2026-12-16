'use strict';
// File access for transfers. Incoming files are written to "<name>.part" and
// renamed when complete, and never overwrite an existing file.
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const open = new Map();
let next = 1;

const cleanName = (n) => {
  const base = String(n).split(/[/\\]/).pop().replace(/[\x00-\x1f<>:"|?*]/g, '_').replace(/[. ]+$/, '').slice(0, 200);
  return !base || base === '.' || base === '..' ? 'file' : base;
};
const exists = (p) => fsp.access(p).then(() => true, () => false);
async function freePath(dir, name) {
  const { name: stem, ext } = path.parse(cleanName(name));
  for (let i = 0; ; i++) {
    const p = path.join(dir, i ? `${stem} (${i})${ext}` : stem + ext);
    if (!(await exists(p)) && !(await exists(`${p}.part`))) return p;
  }
}

const api = {
  async list(dir) {
    if (process.platform === 'win32' && dir === '/') {
      const drives = [];
      for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') if (await exists(`${c}:\\`)) drives.push({ name: `${c}:`, path: `${c}:\\`, dir: true, size: 0, mtime: 0 });
      return { path: '/', parent: null, entries: drives };
    }
    const full = path.resolve(dir || os.homedir());
    const items = await fsp.readdir(full, { withFileTypes: true });
    const entries = (await Promise.all(items.map(async (d) => {
      const p = path.join(full, d.name);
      const st = await fsp.stat(p).catch(() => null); // follows links, skips broken ones
      if (!st || !(st.isDirectory() || st.isFile())) return null;
      return { name: d.name, path: p, dir: st.isDirectory(), size: st.size, mtime: st.mtimeMs };
    }))).filter(Boolean).sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, undefined, { numeric: true }));
    const up = path.dirname(full);
    return { path: full, parent: up !== full ? up : process.platform === 'win32' ? '/' : null, entries };
  },
  async openRead(file) {
    const fh = await fsp.open(file, 'r');
    const st = await fh.stat();
    if (!st.isFile()) { await fh.close(); throw new Error('Not a file'); }
    const h = next++;
    open.set(h, { fh });
    return { h, size: st.size, name: path.basename(file) };
  },
  async read(h, offset, length) {
    const f = open.get(h);
    if (!f) throw new Error('File is closed');
    const buf = Buffer.allocUnsafe(Math.min(length, 4 * 1024 * 1024));
    const { bytesRead } = await f.fh.read(buf, 0, buf.length, offset);
    return buf.subarray(0, bytesRead);
  },
  async openWrite(dir, name) {
    const target = await freePath(dir, name);
    const fh = await fsp.open(`${target}.part`, 'wx');
    const h = next++;
    open.set(h, { fh, target });
    return { h, path: target };
  },
  async write(h, data) {
    const f = open.get(h);
    if (!f) throw new Error('File is closed');
    await f.fh.writeFile(data); // a file handle's writeFile appends at its position
  },
  /** ok=false throws the partial file away. */
  async close(h, ok) {
    const f = open.get(h);
    if (!f) return;
    open.delete(h);
    await f.fh.close();
    if (f.target) await (ok ? fsp.rename(`${f.target}.part`, f.target) : fsp.rm(`${f.target}.part`, { force: true }));
  },
};
module.exports = { files: api, cleanName };
