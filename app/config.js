'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULTS = {
  server: '', deviceId: null, token: null, name: '',
  salt: null, // scrypt salt for this device's passwords
  accessKey: null, // derived key of the unattended-access password (sealed)
  embeddedServer: false, embeddedPort: 8420,
  startAtLogin: true, askBeforeConnect: false,
  allowControl: true, allowClipboard: true, allowFiles: true, allowAudio: true,
  devices: [], // recent: { id, label, password (sealed)?, lastUsed }
};

class Config {
  constructor(file, safeStorage) {
    this.file = file; this.safe = safeStorage; this.data = { ...DEFAULTS };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (e) {
      // A damaged file must not stop unattended access from starting; keep it aside.
      if (e.code !== 'ENOENT') fs.renameSync(file, `${file}.broken`);
    }
    if (!this.data.token) this.data.token = crypto.randomBytes(32).toString('hex');
    if (!this.data.salt) this.data.salt = crypto.randomBytes(16).toString('hex');
    this.save();
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(`${this.file}.tmp`, this.file);
  }
  set(patch) {
    for (const k of Object.keys(patch)) if (k in DEFAULTS) this.data[k] = patch[k];
    this.save();
  }
  seal(text) {
    if (!text) return null;
    return this.safe.isEncryptionAvailable() ? `enc:${this.safe.encryptString(text).toString('base64')}` : `raw:${text}`;
  }
  unseal(value) {
    if (!value) return null;
    if (value.startsWith('raw:')) return value.slice(4);
    try { return this.safe.decryptString(Buffer.from(value.slice(4), 'base64')); } catch { return null; }
  }
}
module.exports = { Config };
