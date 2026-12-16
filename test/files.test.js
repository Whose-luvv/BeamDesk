'use strict';
const test = require('node:test'); const assert = require('node:assert'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { files, cleanName } = require('../app/files');

test('names cannot leave the folder', () => {
  for (const [a, b] of [['../../etc/passwd', 'passwd'], ['C:\\x\\evil.exe', 'evil.exe'], ['..', 'file'], ['', 'file'], ['a\0b?.txt', 'a_b_.txt']]) assert.equal(cleanName(a), b);
});
test('writing never overwrites, and a cancelled file leaves nothing', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-')); t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'old');
  const f = await files.openWrite(dir, 'a.txt'); await files.write(f.h, Buffer.from('ne')); await files.write(f.h, Buffer.from('w')); await files.close(f.h, true);
  const g = await files.openWrite(dir, 'b.txt'); await files.write(g.h, Buffer.from('x')); await files.close(g.h, false);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['a (1).txt', 'a.txt']); assert.equal(fs.readFileSync(path.join(dir, 'a (1).txt'), 'utf8'), 'new'); assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'old');
});
