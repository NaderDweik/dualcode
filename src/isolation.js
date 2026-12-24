'use strict';

// Git worktree isolation for parallel packages. Every function resolves to {ok, ...} and never throws.
// The user's index and files are never touched: snapshots use a throwaway index file inside .git.

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DIR = 'dualcode-worktrees';
const SHARED = ['node_modules', '.venv', 'venv', 'vendor', '.bundle'];
const IDENT = { GIT_AUTHOR_NAME: 'DualCode', GIT_AUTHOR_EMAIL: 'dualcode@localhost', GIT_COMMITTER_NAME: 'DualCode', GIT_COMMITTER_EMAIL: 'dualcode@localhost' };
const rand = () => crypto.randomBytes(4).toString('hex');

function git(args, { cwd, env, input, timeout = 120000 } = {}) {
  return new Promise(resolve => {
    try {
      const child = execFile('git', ['-c', 'core.quotepath=off', '-c', 'commit.gpgsign=false', ...args],
        { cwd, timeout, maxBuffer: 1 << 29, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env } },
        (err, out, errOut) => resolve({ ok: !err, out: String(out || ''), err: String(errOut || (err && err.message) || ''), code: err ? err.code : 0 }));
      child.stdin.on('error', () => {});
      child.stdin.end(input == null ? undefined : input);
    } catch (e) { resolve({ ok: false, out: '', err: String(e.message || e), code: -1 }); }
  });
}
const fail = (error) => ({ ok: false, error: String(error || '').trim().slice(0, 400) });
const rel = p => p.split(path.sep).join('/');

// Runs fn with a private index file (seeded from `from`, or empty) and removes it afterwards.
async function withIndex(gitdir, cwd, from, fn) {
  const file = path.join(gitdir, 'dualcode-index-' + rand());
  const env = { GIT_INDEX_FILE: file };
  try {
    if (from) { const r = await git(['read-tree', from], { cwd, env }); if (!r.ok) return fail(r.err); }
    return await fn(env);
  } finally { try { fs.rmSync(file, { force: true }); } catch {} }
}

async function snapshot(root, gitdir, from, prefix) {
  return withIndex(gitdir, root, from, async env => {
    // Everything, then DualCode's own logs and output taken out again. (An exclude pathspec that names an ignored path
    // makes git add fail, and DualCode lists .dualcode/logs in .git/info/exclude, so excluding them up front broke every
    // worktree and race in a folder DualCode had run in before.)
    const add = await git(['add', '-A', '--', '.'], { cwd: root, env });
    if (!add.ok) return fail(add.err);
    const drop = await git(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', prefix + '.dualcode/logs', prefix + '.dualcode/out'], { cwd: root, env });
    if (!drop.ok) return fail(drop.err);
    const wt = await git(['write-tree'], { cwd: root, env });
    return wt.ok ? { ok: true, tree: wt.out.trim() } : fail(wt.err);
  });
}

async function baseCommit(cwd) {
  try {
    const top = await git(['rev-parse', '--show-toplevel', '--show-prefix', '--absolute-git-dir'], { cwd });
    if (!top.ok) return fail(top.err);
    const [root, prefix, gitdir] = top.out.split('\n');
    if (!root || !gitdir) return fail('not a git folder');
    const head = await git(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root });
    const parent = head.ok ? head.out.trim() : '';
    const snap = await snapshot(root, gitdir, parent ? 'HEAD' : '', prefix);
    if (!snap.ok) return snap;
    const c = await git(['commit-tree', snap.tree, ...(parent ? ['-p', parent] : []), '-m', 'dualcode base'], { cwd: root, env: IDENT });
    if (!c.ok) return fail(c.err);
    return { ok: true, root, prefix: prefix || '', gitdir, base: c.out.trim(), tree: snap.tree };
  } catch (e) { return fail(e.message); }
}

// An ignored name (node_modules, .env …) only exists in the main tree, so the worktree gets a symlink to it.
async function share(info, dir, links) {
  const sub = info.prefix.replace(/\/$/, '');
  const bases = sub ? [sub, ''] : [''];
  const link = async (relPath, ok) => {
    const from = path.join(info.root, relPath), to = path.join(dir, relPath);
    try {
      if (!ok || !fs.existsSync(from) || fs.existsSync(to) || fs.lstatSync(from).isSymbolicLink()) return;
      if ((await git(['ls-files', '--', relPath], { cwd: info.root })).out.trim()) return;
      if (!(await git(['check-ignore', '-q', '--no-index', relPath], { cwd: info.root })).ok) return;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.symlinkSync(from, to);
      links.push(rel(relPath));
    } catch {}
  };
  for (const b of bases) for (const n of SHARED) await link(path.join(b, n), true);
  try {
    for (const n of fs.readdirSync(path.join(info.root, sub))) if (/^\.env(\..+)?$/.test(n)) await link(path.join(sub, n), true);
  } catch {}
}

async function create(info, label = 'pkg') {
  try {
    const name = String(label).replace(/[^\w.-]+/g, '-').slice(0, 30) + '-' + rand();
    const container = path.join(info.gitdir, DIR);
    const dir = path.join(container, name);
    fs.mkdirSync(container, { recursive: true });
    const r = await git(['worktree', 'add', '--detach', dir, info.base], { cwd: info.root });
    if (!r.ok) return fail(r.err);
    try { fs.writeFileSync(path.join(container, name + '.pid'), String(process.pid)); } catch {}
    const links = [];
    await share(info, dir, links);
    const cwd = path.join(dir, info.prefix.replace(/\/$/, ''));
    try { fs.mkdirSync(cwd, { recursive: true }); } catch {}
    return { ok: true, dir, cwd, links, base: info.base, tree: info.tree, root: info.root, prefix: info.prefix, gitdir: info.gitdir };
  } catch (e) { return fail(e.message); }
}

// What the worker changed under its folder, as a binary-safe patch against the base (paths relative to the repo root).
async function collect(wt) {
  try {
    const snap = await withIndex(wt.gitdir, wt.dir, wt.base, async env => {
      const add = await git(['add', '-A', '--', '.', ':(exclude,literal)' + wt.prefix + '.dualcode'], { cwd: wt.dir, env });
      if (!add.ok) return fail(add.err);
      // A symlinked folder is not matched by a `node_modules/` ignore rule, so drop the links from the snapshot explicitly.
      if (wt.links.length) await git(['rm', '--cached', '-r', '-q', '--ignore-unmatch', '--', ...wt.links.map(l => ':(literal)' + l)], { cwd: wt.dir, env });
      const w = await git(['write-tree'], { cwd: wt.dir, env });
      return w.ok ? { ok: true, tree: w.out.trim() } : fail(w.err);
    });
    if (!snap.ok) return snap;
    const scope = [wt.prefix ? ':(literal)' + wt.prefix.replace(/\/$/, '') : '.'];
    const patch = await git(['diff', '--binary', '--no-ext-diff', '--no-color', wt.tree, snap.tree, '--', ...scope], { cwd: wt.dir });
    if (!patch.ok) return fail(patch.err);
    const names = await git(['diff', '--name-only', '-z', wt.tree, snap.tree, '--', ...scope], { cwd: wt.dir });
    return { ok: true, patch: patch.out, files: names.out.split('\0').filter(Boolean) };
  } catch (e) { return fail(e.message); }
}

// Lands a patch in the main working tree only (no index, no 3-way): a patch that does not fit cleanly is a conflict.
async function apply(info, patch, files = []) {
  try {
    if (!patch) return { ok: true, files };
    const flags = ['apply', '--binary', '--whitespace=nowarn'];
    const check = await git([...flags, '--check', '-'], { cwd: info.root, input: patch });
    if (!check.ok) return { ok: false, conflict: true, files, error: check.err.trim().slice(0, 400) };
    const r = await git([...flags, '-'], { cwd: info.root, input: patch });
    return r.ok ? { ok: true, files } : { ok: false, conflict: true, files, error: r.err.trim().slice(0, 400) };
  } catch (e) { return fail(e.message); }
}

// A snapshot tree of the folder as it is now (no commit made), with what is needed to diff and revert against it.
async function tree(cwd) {
  try {
    const top = await git(['rev-parse', '--show-toplevel', '--show-prefix', '--absolute-git-dir'], { cwd });
    if (!top.ok) return fail(top.err);
    const [root, prefix, gitdir] = top.out.split('\n');
    if (!root || !gitdir) return fail('not a git folder');
    const head = await git(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: root });
    const snap = await snapshot(root, gitdir, head.ok ? 'HEAD' : '', prefix || '');
    return snap.ok ? { ok: true, root, prefix: prefix || '', gitdir, tree: snap.tree } : snap;
  } catch (e) { return fail(e.message); }
}

// Binary-safe patch between two trees, paths relative to the repo root, limited to the task folder and without .dualcode.
async function diff(info, a, b) {
  const scope = [info.prefix ? ':(literal)' + info.prefix.replace(/\/$/, '') : '.', ':(exclude,literal)' + info.prefix + '.dualcode'];
  const r = await git(['diff', '--binary', '--no-ext-diff', '--no-color', '--find-renames=0', a, b, '--', ...scope], { cwd: info.root });
  return r.ok ? { ok: true, patch: r.out } : fail(r.err);
}

// Takes a patch out of the working tree again (no index). A patch that no longer fits is a conflict.
async function revert(info, patch) {
  const flags = ['apply', '-R', '--binary', '--whitespace=nowarn'];
  const check = await git([...flags, '--check', '-'], { cwd: info.root, input: patch });
  if (!check.ok) return { ok: false, conflict: true, error: check.err.trim().slice(0, 400) };
  const r = await git([...flags, '-'], { cwd: info.root, input: patch });
  return r.ok ? { ok: true } : { ok: false, conflict: true, error: r.err.trim().slice(0, 400) };
}

async function remove(wt) {
  try {
    const dir = wt.dir;
    // Symlinks go first so nothing can ever be deleted through them.
    for (const l of wt.links || []) { try { const p = path.join(dir, l); if (fs.lstatSync(p).isSymbolicLink()) fs.unlinkSync(p); } catch {} }
    const r = await git(['worktree', 'remove', '--force', dir], { cwd: wt.root });
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(dir + '.pid', { force: true }); } catch {}
    await git(['worktree', 'prune'], { cwd: wt.root });
    return { ok: r.ok || !fs.existsSync(dir) };
  } catch (e) { return fail(e.message); }
}

// Start time of a process in ms (Linux only; 0 when unknown). Field 22 of /proc/<pid>/stat is ticks since boot.
function procStart(pid) {
  try {
    const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
    const btime = Number((fs.readFileSync('/proc/stat', 'utf8').match(/^btime (\d+)/m) || [])[1]);
    return ticks > 0 && btime > 0 ? btime * 1000 + ticks * 10 : 0;
  } catch { return 0; }
}
const DAY = 864e5;
// A pid file is trusted only while it is under a day old and its process began before the file was written (a reboot recycles pids).
function owned(pid, file) {
  let m; try { m = fs.statSync(file).mtimeMs; } catch { return false; }
  if (Date.now() - m > DAY) return false;
  const began = procStart(pid);
  return !(began && began > m + 2000);
}
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// Crash safety: delete worktrees an earlier session left behind (skipping any whose owner process is still running).
async function prune(cwd) {
  try {
    const top = await git(['rev-parse', '--show-toplevel', '--absolute-git-dir'], { cwd });
    if (!top.ok) return { ok: true, removed: 0 };
    const [root, gitdir] = top.out.split('\n');
    const container = path.join(gitdir, DIR);
    let removed = 0;
    for (const name of fs.existsSync(container) ? fs.readdirSync(container) : []) {
      if (name.endsWith('.pid')) continue;
      let pid = 0; try { pid = Number(fs.readFileSync(path.join(container, name + '.pid'), 'utf8')) || 0; } catch {}
      if (pid && pid !== process.pid && alive(pid) && owned(pid, path.join(container, name + '.pid'))) continue;
      const dir = path.join(container, name);
      let st; try { st = fs.lstatSync(dir); } catch { continue; }
      if (!st.isDirectory()) continue;
      // Unlink any symlinks at the shallow levels git would otherwise have to walk past.
      const unlink = d => { try { for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isSymbolicLink()) fs.unlinkSync(path.join(d, e.name)); } catch {} };
      unlink(dir);
      await git(['worktree', 'remove', '--force', dir], { cwd: root });
      try { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(dir + '.pid', { force: true }); removed++; } catch {}
    }
    await git(['worktree', 'prune'], { cwd: root });
    return { ok: true, removed };
  } catch (e) { return fail(e.message); }
}

module.exports = { procStart, baseCommit, create, collect, apply, tree, diff, revert, git, remove, prune };
