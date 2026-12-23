'use strict';

const fs = require('node:fs/promises'), path = require('node:path'), crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { snapshotTree } = require('./continuity');

const MAX_FILES = 20000;
const SKIP = /(?:^|\/)(?:node_modules|vendor|vendored|third[_-]party|dist|build|target|coverage|generated|__pycache__|\.next|out|\.git)(?:\/|$)|(?:^|\/)(?:package-lock|npm-shrinkwrap|composer\.lock|go\.sum|.*[.-]lock)(?:\.[^/]*)?$|\.(?:min|generated|bundle|g)\.[^/]+$|\.(?:lock|map|png|jpe?g|gif|ico|webp|svg|bmp|avif|tiff?|pdf|woff2?|ttf|otf|eot|zip|gz|tar|rar|7z|jar|class|o|so|a|dll|exe|bin|wasm|mp[34]|mov|webm|wav|pyc)$|[\x00-\x1f]/i;
const JS = /\.[cm]?[jt]sx?$/i;
const languages = [
  [JS, /\b(?:function\b\s*\*?\s*|class\s+|export\s+(?:declare\s+)?const\s+)([A-Za-z_$][\w$]*)|(?:^|[;{}])\s*(?:(?:static|public|private|protected|readonly|override|async|get|set)\s+)*\*?\s*(?!if\b|for\b|while\b|switch\b|catch\b|function\b)(#?[A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\([^;{}]*\)\s*(?::[^;{]+)?\s*(?=\{)/g],
  [/\.pyi?$/i, /^\s*(?:async\s+)?(?:class|def)\s+(\w+)/g],
  [/\.go$/i, /^\s*(?:func\b\s*(?:\([^)]*\)\s*)?|type\s+)(\w+)/g],
  [/\.rs$/i, /\b(?:fn|struct|enum|trait|impl(?:<[^>]*>)?)\s+(\w+)/g],
  [/\.(?:java|kt|kts|cs|swift|php|rb)$/i, /\b(?:class|interface|struct|enum|trait|def|fun|func|function)\s+(?:self\.)?&?([\w$]+[!?]?)|(?:^|[;{}])\s*(?:(?:public|private|protected|static|final|abstract|virtual|override|async)\s+)*[\w<>[\].?]+\s+(\w+)\s*\([^;{}]*\)\s*(?=\{)/g]
];

function symbols(file, source, limit = 24) {
  const re = languages.find(([ext]) => ext.test(file))?.[1];
  if (!re) return [];
  const names = new Set();
  for (const line of source.split('\n')) {
    if (line.length > 2000 || /^\s*(?:\/\/|\/\*|\* |# )/.test(line)) continue;
    for (const m of line.matchAll(re)) {
      const name = m[1] || m[2];
      if (name.length <= 80) names.add(name);
      if (names.size >= limit) return [...names];
    }
  }
  return [...names];
}

const sha1 = bytes => crypto.createHash('sha1').update(bytes).digest('hex');
function revision(tree, cap = 2000) {
  if (!tree || tree.head === undefined || !tree.files) return null;
  const files = Object.keys(tree.files).sort();
  if (files.length >= cap || files.some(f => !tree.files[f].h || /^(?:big:|dir$|unreadable$)/.test(tree.files[f].h))) return null;
  return (tree.head || 'unborn') + ':' + sha1(JSON.stringify(files.map(f => [f, tree.files[f].s, tree.files[f].h])));
}

// Runner paths and tracked symlinks must never lead outside the workspace.
async function readFile(root, file, max = 512 * 1024) {
  try {
    const full = path.resolve(root, file);
    if (!full.startsWith(root + path.sep) || await fs.realpath(full) !== full) return null;
    const st = await fs.lstat(full);
    if (!st.isFile() || st.size > max) return null;
    const bytes = await fs.readFile(full);
    return bytes.includes(0) ? null : bytes;
  } catch { return null; }
}

function git(cwd, args) {
  return new Promise(resolve => execFile('git', args, { cwd, timeout: 10000, maxBuffer: 16 << 20 },
    (err, out) => resolve(err ? [] : out.split('\0').filter(Boolean))));
}

async function indexFiles(cwd, previous, dirty) {
  const [files, recent, root] = await Promise.all([
    git(cwd, ['ls-files', '-z', '--cached', '--deduplicate']),
    git(cwd, ['log', '--relative', '--name-only', '-z', '--format=', '-n', '30', '--', '.']),
    fs.realpath(cwd)
  ]);
  const recentPaths = new Set(recent);
  const reuse = new Map((previous?.rows || []).map(row => [row[0], row]));
  const changed = new Set([...(previous?.dirty || []), ...dirty]);
  const rows = [], paths = files.filter(f => !SKIP.test(f)).slice(0, MAX_FILES);
  let next = 0;
  async function scan() {
    while (next < paths.length) {
      const file = paths[next++];
      if (reuse.has(file) && !changed.has(file)) { const r = reuse.get(file); rows.push([r[0], r[1], recentPaths.has(file)]); continue; }
      const bytes = await readFile(root, file);
      if (!bytes) continue;
      const source = bytes.toString();
      if (source.split('\n').some(line => line.length > 10000) || /(?:@generated|DO NOT EDIT)/i.test(source.slice(0, 300))) continue;
      rows.push([file, symbols(file, source), recentPaths.has(file)]);
    }
  }
  await Promise.all(Array.from({ length: 12 }, scan));
  return rows;
}

function imports(file, source) {
  const refs = new Set();
  const re = /\b(?:from|import|require)\s*\(?\s*['"]([^'"\n]+)['"]|^\s*(?:from|import)\s+([.\w]+)/gm;
  for (const m of source.matchAll(re)) {
    const spec = m[1] || m[2].replace(/^\./, './').replace(/(\w)\./g, '$1/');
    refs.add(spec.startsWith('.') ? path.posix.join(path.posix.dirname(file), spec) : spec);
  }
  return refs;
}

async function render(cwd, rows, focus, tokens) {
  const text = focus.replace(/\\/g, '/');
  const names = new Set((text.match(/[\w@.+/-]+/g) || []).map(f => f.replace(/^\.\//, '').replace(/\.$/, '')));
  const named = new Set(), refs = new Set();
  for (const [file] of rows) {
    if (names.has(file) || names.has(path.posix.basename(file)) || file.includes(' ') && text.includes(file)) named.add(file);
  }
  const root = await fs.realpath(cwd);
  for (const file of [...named].slice(0, 40)) {
    const bytes = await readFile(root, file);
    if (bytes) for (const ref of imports(file, bytes.toString())) refs.add(ref);
  }
  function rank([file, , recent]) {
    const base = file.replace(/\.[^/.]+$/, '').replace(/\/(?:index|__init__)$/, '');
    return named.has(file) ? 0 : refs.has(file) || refs.has(base) ? 1 : recent ? 2 : 3;
  }
  const ranked = rows.map(row => ({ row, rank: rank(row), depth: row[0].split('/').length }));
  ranked.sort((a, b) => a.rank - b.rank || a.depth - b.depth || a.row[0].localeCompare(b.row[0]));
  let out = '';
  for (const { row: [file, list] } of ranked) {
    const line = (out ? '\n' : '') + file + (list.length ? ': ' + list.join(', ') : '');
    if (out.length + line.length <= tokens * 4) out += line;
    if (out.length >= tokens * 4 - 2) break;
  }
  return out;
}

const pending = new Map();
async function repoMap({ cwd, home = cwd, store, focus = '', eco = 'balanced', work = false }) {
  const tree = await snapshotTree(cwd, { cap: MAX_FILES, write: false });
  if (!tree) return '';
  const rev = revision(tree, MAX_FILES), key = 'repomap:v1:' + home;
  const cached = store.get(key);
  let rows = cached?.rev === rev && rev ? cached.rows : null;
  if (!rows) {
    const id = home + '\0' + rev;
    let dirty = Object.keys(tree.files), previous = rev && cached?.head === tree.head ? cached : null;
    // A new commit: re-read only the files that changed between the two commits, reuse the rest.
    if (rev && !previous && cached?.rows && cached.head && tree.head && cached.head !== 'unborn') {
      const moved = await new Promise(r => execFile('git', ['diff', '--name-only', '-z', '--relative', cached.head, tree.head], { cwd, timeout: 10000, maxBuffer: 16 << 20 },
        (err, out) => r(err ? null : out.split('\0').filter(Boolean)))); // null when the old commit is gone (rebase, gc): full re-read
      if (moved && moved.length < 2000) { previous = cached; dirty = [...dirty, ...moved]; }
    }
    if (!pending.has(id)) pending.set(id, indexFiles(cwd, previous, dirty).then(async rows => {
      if (rev) await store.update(key, { rev, head: tree.head, dirty, rows });
      return rows;
    }).finally(() => pending.delete(id)));
    rows = await pending.get(id);
  }
  const budget = eco === 'max' ? 5000 : eco === 'eco' ? 1500 : 3000;
  return render(cwd, rows, focus, work ? budget * 0.6 : budget);
}

module.exports = { repoMap, symbols, readFile, sha1, revision };
