'use strict';
// Copies the fake CLI to a temp folder with the executable bit set, so tests work from any checkout or zip.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
let cached;
function fakeCli() {
  if (cached) return cached;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-bin-'));
  cached = path.join(dir, 'fake-cli');
  fs.copyFileSync(path.join(__dirname, 'fake-cli.js'), cached);
  fs.chmodSync(cached, 0o755);
  return cached;
}
module.exports = { fakeCli };
