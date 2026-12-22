'use strict';
// A small JSON key-value store with the same get/update shape as VS Code's Memento. Every update is written atomically
// (temp file, then rename), so a killed process never leaves half a file.
const fs = require('node:fs'), path = require('node:path');

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}
function readJson(file, fallback = null) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }

function createFileStore(file, seed = {}) {
  const data = { ...(readJson(file, {}) || {}), ...seed };
  const save = () => writeAtomic(file, JSON.stringify(data));
  if (Object.keys(seed).length) save();
  return {
    get: (k, d) => (k in data && data[k] !== undefined ? JSON.parse(JSON.stringify(data[k])) : d),
    update: async (k, v) => { if (v === undefined) delete data[k]; else data[k] = JSON.parse(JSON.stringify(v)); save(); },
    all: () => JSON.parse(JSON.stringify(data)),
    // Re-read the file: another process (a second terminal) may have written it since.
    reload: () => { const fresh = readJson(file, {}) || {}; for (const k of Object.keys(data)) delete data[k]; Object.assign(data, fresh); }
  };
}
module.exports = { createFileStore, writeAtomic, readJson };
