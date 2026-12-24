'use strict';
// Real temp git repos: snapshots, worktrees, patch collection and merging.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const iso = require('../src/isolation');

const made = [];
process.on('exit', () => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' });
function repo({ commit = true } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-iso-')));
  made.push(dir);
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.email', 't@t'); git(dir, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n.env\nout/\n');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src/a.js'), 'a1\na2\na3\n');
  fs.writeFileSync(path.join(dir, 'src/gone.js'), 'bye\n');
  if (commit) { git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init'); }
  return dir;
}
const worktrees = dir => git(dir, 'worktree', 'list', '--porcelain').split('\n').filter(l => l.startsWith('worktree ')).length - 1;

test('baseCommit snapshots uncommitted and untracked files and leaves the main repo untouched', async () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'src/a.js'), 'dirty\n');
  fs.writeFileSync(path.join(dir, 'new.js'), 'fresh\n');
  fs.mkdirSync(path.join(dir, 'node_modules')); fs.writeFileSync(path.join(dir, 'node_modules/x.js'), 'x');
  git(dir, 'add', 'src/gone.js'); // staged state must survive
  const before = [git(dir, 'status', '--porcelain'), git(dir, 'diff', '--cached'), git(dir, 'rev-parse', 'HEAD')];
  const b = await iso.baseCommit(dir);
  assert.ok(b.ok, b.error);
  assert.deepEqual([git(dir, 'status', '--porcelain'), git(dir, 'diff', '--cached'), git(dir, 'rev-parse', 'HEAD')], before);
  assert.equal(git(dir, 'show', b.base + ':src/a.js'), 'dirty\n');
  assert.equal(git(dir, 'show', b.base + ':new.js'), 'fresh\n');
  assert.throws(() => git(dir, 'cat-file', '-e', b.base + ':node_modules/x.js'));
  assert.equal(git(dir, 'rev-parse', b.base + '^'), git(dir, 'rev-parse', 'HEAD'));
  assert.deepEqual(fs.readdirSync(path.join(dir, '.git')).filter(f => f.startsWith('dualcode-index')), []);
});

test('baseCommit works on an unborn repo and fails outside git', async () => {
  const dir = repo({ commit: false });
  const b = await iso.baseCommit(dir);
  assert.ok(b.ok, b.error);
  assert.equal(git(dir, 'show', b.base + ':src/a.js'), 'a1\na2\na3\n');
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-plain-'));
  made.push(plain);
  assert.equal((await iso.baseCommit(plain)).ok, false);
});

test('collect + apply lands an edit, a new file and a deletion; the worktree is removed', async () => {
  const dir = repo();
  const b = await iso.baseCommit(dir);
  const wt = await iso.create(b, 'pkg0');
  assert.ok(wt.ok, wt.error);
  assert.equal(worktrees(dir), 1);
  fs.writeFileSync(path.join(wt.cwd, 'src/a.js'), 'a1\nCHANGED\na3\n');
  fs.writeFileSync(path.join(wt.cwd, 'src/new.bin'), Buffer.from([0, 1, 2, 255]));
  fs.rmSync(path.join(wt.cwd, 'src/gone.js'));
  const got = await iso.collect(wt);
  assert.ok(got.ok, got.error);
  assert.deepEqual(got.files.sort(), ['src/a.js', 'src/gone.js', 'src/new.bin']);
  const landed = await iso.apply(b, got.patch, got.files);
  assert.ok(landed.ok, landed.error);
  assert.equal(fs.readFileSync(path.join(dir, 'src/a.js'), 'utf8'), 'a1\nCHANGED\na3\n');
  assert.deepEqual([...fs.readFileSync(path.join(dir, 'src/new.bin'))], [0, 1, 2, 255]);
  assert.equal(fs.existsSync(path.join(dir, 'src/gone.js')), false);
  assert.equal(git(dir, 'diff', '--cached'), '');
  await iso.remove(wt);
  assert.equal(worktrees(dir), 0);
  assert.equal(fs.existsSync(wt.dir), false);
});

test('apply reports a conflict instead of touching the tree', async () => {
  const dir = repo();
  const b = await iso.baseCommit(dir);
  const wt = await iso.create(b, 'c');
  fs.writeFileSync(path.join(wt.cwd, 'src/a.js'), 'a1\nWORKER\na3\n');
  fs.writeFileSync(path.join(wt.cwd, 'src/n.js'), 'worker new\n');
  const got = await iso.collect(wt);
  fs.writeFileSync(path.join(dir, 'src/a.js'), 'a1\nUSER\na3\n');
  const r = await iso.apply(b, got.patch, got.files);
  assert.equal(r.ok, false); assert.equal(r.conflict, true); assert.ok(r.files.includes('src/a.js'));
  assert.equal(fs.readFileSync(path.join(dir, 'src/a.js'), 'utf8'), 'a1\nUSER\na3\n');
  assert.equal(fs.existsSync(path.join(dir, 'src/n.js')), false);
  await iso.remove(wt);
});

test('a subfolder cwd maps to the same subfolder in the worktree and only that folder is collected', async () => {
  const dir = repo();
  fs.mkdirSync(path.join(dir, 'pkg')); fs.writeFileSync(path.join(dir, 'pkg/p.js'), 'p\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'pkg');
  const sub = path.join(dir, 'pkg');
  const b = await iso.baseCommit(sub);
  assert.equal(b.prefix, 'pkg/');
  const wt = await iso.create(b, 's');
  assert.equal(wt.cwd, path.join(wt.dir, 'pkg'));
  fs.writeFileSync(path.join(wt.cwd, 'p.js'), 'p2\n');
  fs.writeFileSync(path.join(wt.dir, 'src/a.js'), 'outside\n');
  const got = await iso.collect(wt);
  assert.deepEqual(got.files, ['pkg/p.js']);
  assert.ok((await iso.apply(b, got.patch, got.files)).ok);
  assert.equal(fs.readFileSync(path.join(sub, 'p.js'), 'utf8'), 'p2\n');
  assert.equal(fs.readFileSync(path.join(dir, 'src/a.js'), 'utf8'), 'a1\na2\na3\n');
  await iso.remove(wt);
});

test('node_modules and .env are visible in the worktree through symlinks and survive remove()', async () => {
  const dir = repo();
  fs.mkdirSync(path.join(dir, 'node_modules')); fs.writeFileSync(path.join(dir, 'node_modules/dep.js'), 'dep');
  fs.writeFileSync(path.join(dir, '.env'), 'KEY=1\n');
  const b = await iso.baseCommit(dir);
  const wt = await iso.create(b, 'n');
  assert.equal(fs.readFileSync(path.join(wt.cwd, 'node_modules/dep.js'), 'utf8'), 'dep');
  assert.equal(fs.readFileSync(path.join(wt.cwd, '.env'), 'utf8'), 'KEY=1\n');
  fs.writeFileSync(path.join(wt.cwd, 'src/a.js'), 'z\n');
  const got = await iso.collect(wt);
  assert.deepEqual(got.files, ['src/a.js']); // the links are never part of the patch
  await iso.remove(wt);
  assert.equal(fs.readFileSync(path.join(dir, 'node_modules/dep.js'), 'utf8'), 'dep');
  assert.equal(fs.readFileSync(path.join(dir, '.env'), 'utf8'), 'KEY=1\n');
  assert.equal(worktrees(dir), 0);
});

test('prune removes leftovers from a dead session', async () => {
  const dir = repo();
  const b = await iso.baseCommit(dir);
  const wt = await iso.create(b, 'left');
  const live = await iso.create(b, 'live');
  fs.writeFileSync(live.dir + '.pid', String(process.ppid)); // another running process
  fs.writeFileSync(wt.dir + '.pid', '2147483646'); // not a running process
  const r = await iso.prune(dir);
  assert.equal(r.ok, true);
  assert.equal(fs.existsSync(wt.dir), false);
  assert.equal(fs.existsSync(live.dir), true); // owned by a running process: kept
  await iso.remove(live);
  assert.equal(worktrees(dir), 0);
});

test('prune treats a pid file older than 24 h as stale even if its pid is alive', async () => {
  const dir = repo();
  const wt = await iso.create(await iso.baseCommit(dir), 'old');
  const pidFile = wt.dir + '.pid';
  fs.writeFileSync(pidFile, String(process.ppid));
  const old = new Date(Date.now() - 25 * 36e5);
  fs.utimesSync(pidFile, old, old);
  await iso.prune(dir);
  assert.equal(fs.existsSync(wt.dir), false);
});

test('prune treats a pid that started after its pid file as a recycled pid', { skip: !iso.procStart(process.pid) }, async () => {
  const { spawn } = require('node:child_process');
  const dir = repo();
  const wt = await iso.create(await iso.baseCommit(dir), 'recycled');
  const child = spawn('sleep', ['30']);
  try {
    assert.ok(Math.abs(iso.procStart(child.pid) - Date.now()) < 60000);
    fs.writeFileSync(wt.dir + '.pid', String(child.pid));
    const before = new Date(Date.now() - 60000);
    fs.utimesSync(wt.dir + '.pid', before, before); // the file predates the process
    await iso.prune(dir);
    assert.equal(fs.existsSync(wt.dir), false);
  } finally { child.kill(); }
});

test('a folder DualCode ran in before (.dualcode/logs listed in .git/info/exclude) still gets worktrees', async () => {
  const dir = repo();
  fs.appendFileSync(path.join(dir, '.git/info/exclude'), '.dualcode/logs/\n');
  fs.mkdirSync(path.join(dir, '.dualcode/logs'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.dualcode/logs/run.log'), 'x\n');
  fs.writeFileSync(path.join(dir, 'src/a.js'), 'changed\n');
  const info = await iso.baseCommit(dir);
  assert.ok(info.ok, info.error);
  const files = git(dir, 'ls-tree', '-r', '--name-only', info.base);
  assert.match(files, /src\/a\.js/);
  assert.doesNotMatch(files, /\.dualcode\/logs/);
  const wt = await iso.create(info, 'duelA0');
  assert.ok(wt.ok, wt.error);
  assert.strictEqual(fs.readFileSync(path.join(wt.cwd, 'src/a.js'), 'utf8'), 'changed\n');
  await iso.remove(wt);
});
