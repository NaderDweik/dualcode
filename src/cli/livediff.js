'use strict';
// The live edit stream: while a run works, the lines the team adds to the project, as they land. Every 1.5 s it reads
// `git diff` (and the start of new untracked files) and keeps the added lines that were not there when it started,
// so changes you had before the run never show. Cheap and quiet: async, capped output, off outside a git repo.

const { execFile } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path');

const git = (cwd, args) => new Promise(resolve => execFile('git', args, { cwd, timeout: 2500, maxBuffer: 2 * 1024 * 1024, windowsHide: true }, (e, out) => resolve(e ? null : String(out))));

// Added lines of a unified diff: [{ file, text }]. Blank lines and lines of only punctuation are skipped.
function added(diff) {
  const out = [];
  let file = '';
  for (const line of String(diff || '').split('\n')) {
    if (line.startsWith('+++ ')) { file = line.slice(4).replace(/^b\//, ''); continue; }
    if (!line.startsWith('+') || line.startsWith('+++') || !file || file === '/dev/null') continue;
    const text = line.slice(1).replace(/\t/g, '  ').replace(/\s+$/, '');
    if (/[\w]/.test(text)) out.push({ file, text: text.trim() ? text.replace(/^\s{8,}/, '        ') : text });
  }
  return out;
}

// The first lines of new files git does not track yet, as added lines.
function untracked(cwd, list) {
  const out = [];
  for (const f of String(list || '').split('\n').filter(Boolean).slice(0, 20)) {
    try {
      const full = path.join(cwd, f), st = fs.statSync(full);
      if (!st.isFile() || st.size > 200 * 1024) continue;
      const text = fs.readFileSync(full, 'utf8');
      if (text.includes('\u0000')) continue;
      for (const l of text.split('\n').slice(0, 60)) { const t = l.replace(/\t/g, '  ').replace(/\s+$/, ''); if (/\w/.test(t)) out.push({ file: f, text: t }); }
    } catch {}
  }
  return out;
}

// start(cwd) → { feed, stop() }. feed: [{ file, text, at }] newest last, at most `keep` entries. read: for tests.
function watch(cwd, { every = 1500, keep = 40, now = Date.now, read = null } = {}) {
  const feed = [], seen = new Map();
  let timer = null, busy = false, first = true, stopped = false;
  const key = e => e.file + '\u0000' + e.text;
  const snapshot = async () => {
    if (read) return read();
    const [d, u] = await Promise.all([git(cwd, ['diff', '-U0', '--no-color', '--no-ext-diff']), git(cwd, ['ls-files', '--others', '--exclude-standard'])]);
    if (d === null) return null;
    return [...added(d), ...untracked(cwd, u)];
  };
  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      const lines = await snapshot();
      if (!lines) { if (first) api.stop(); return; }
      const count = new Map();
      for (const e of lines) count.set(key(e), (count.get(key(e)) || 0) + 1);
      const fresh = [];
      for (const e of lines) {
        const k = key(e), had = seen.get(k) || 0, has = count.get(k);
        if (has > had) { if (!first) fresh.push(e); seen.set(k, had + 1); }
      }
      // A burst of many lines (a whole new file) shows its last few, spread over the next moments.
      const t = now();
      fresh.slice(-8).forEach((e, i, a) => feed.push({ ...e, at: t + (i - a.length + 1) * 60 }));
      if (feed.length > keep) feed.splice(0, feed.length - keep);
      first = false;
    } finally { busy = false; }
  };
  const api = { feed, tick, stop() { stopped = true; if (timer) clearInterval(timer); timer = null; } };
  tick();
  timer = setInterval(tick, every);
  timer.unref?.();
  return api;
}

module.exports = { watch, added, untracked };
