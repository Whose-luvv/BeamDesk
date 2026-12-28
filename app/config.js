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
  // Secrets stay out of the OS keychain: after an automatic sign-in the
  // keychain is locked, and asking it would freeze BeamDesk until somebody
  // typed the password at the computer. The file itself is readable only by
  // this user.
  plainSecrets: false,
  // Windows SYSTEM host: took over the ID of the first window that connected.
  adopted: false,
  // Two-factor authentication (app/totp.js): the authenticator secret
  // (sealed), hashes of unused backup codes, and the last code step used.
  totpSecret: null, backupCodes: [], totpUsed: 0,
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
    return !this.data.plainSecrets && this.safe.isEncryptionAvailable() ? `enc:${this.safe.encryptString(text).toString('base64')}` : `raw:${text}`;
  }
  /** Switches plainSecrets and stores every secret again that way. */
  reseal(plain) {
    const open = { accessKey: this.unseal(this.data.accessKey), totp: this.unseal(this.data.totpSecret), passwords: this.data.devices.map((d) => this.unseal(d.password)) };
    this.data.plainSecrets = plain;
    this.data.accessKey = this.seal(open.accessKey);
    this.data.totpSecret = this.seal(open.totp);
    this.data.devices = this.data.devices.map((d, i) => ({ ...d, password: this.seal(open.passwords[i]) }));
    this.save();
  }
  unseal(value) {
    if (!value) return null;
    if (value.startsWith('raw:')) return value.slice(4);
    try { return this.safe.decryptString(Buffer.from(value.slice(4), 'base64')); } catch { return null; }
  }
}
module.exports = { Config };
