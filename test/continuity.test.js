'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { snapshotTree, diffSnapshots, undoRecord, undoFiles } = require('../src/continuity');

test('snapshotTree sees modified, untracked and deleted files; diff ignores what the task did not touch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-git-'));
  const git = (...a) => cp.execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: dir, stdio: 'pipe' });
  try {
    git('init', '-q');
    for (const f of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(dir, f), f);
    git('add', '.'); git('commit', '-qm', 'init');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'dirty before');
    const before = await snapshotTree(dir);
    assert.deepEqual(Object.keys(before.files), ['a.txt']);
    assert.match(before.head, /^[0-9a-f]{40}/);
    assert.match(before.files['a.txt'].b, /^[0-9a-f]{40}/);
    fs.writeFileSync(path.join(dir, 'b.txt'), 'changed');
    fs.rmSync(path.join(dir, 'c.txt'));
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'sub', 'new.txt'), 'x');
    const after = await snapshotTree(dir);
    assert.deepEqual(diffSnapshots(before, after), [{ path: 'b.txt', status: 'modified' }, { path: 'c.txt', status: 'deleted' }, { path: 'sub/new.txt', status: 'added' }]);
    git('checkout', 'a.txt');
    assert.deepEqual(diffSnapshots(before, await snapshotTree(dir)).find(f => f.path === 'a.txt'), { path: 'a.txt', status: 'modified' }, 'dirty file that became clean');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('snapshotTree from a subfolder lists only its files, relative to that folder', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-sub-'));
  const git = (...a) => cp.execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: dir, stdio: 'pipe' });
  try {
    git('init', '-q');
    fs.mkdirSync(path.join(dir, 'sub', 'dir'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'root.txt'), 'r');
    fs.writeFileSync(path.join(dir, 'sub', 'dir', 'a.txt'), 'a');
    git('add', '.'); git('commit', '-qm', 'init');
    fs.writeFileSync(path.join(dir, 'root.txt'), 'changed');
    fs.writeFileSync(path.join(dir, 'sub', 'dir', 'a.txt'), 'changed');
    fs.writeFileSync(path.join(dir, 'sub', 'dir', 'new.txt'), 'x');
    const snap = await snapshotTree(path.join(dir, 'sub'));
    assert.deepEqual(Object.keys(snap.files).sort(), ['dir/a.txt', 'dir/new.txt']);
    assert.notEqual(snap.files['dir/a.txt'].h, 'deleted');
    assert.notEqual(snap.files['dir/new.txt'].h, 'unreadable');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('snapshotTree is null outside a git repo and never throws', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-nogit-'));
  try { assert.equal(await snapshotTree(dir), null); assert.equal(await snapshotTree('/nonexistent-dir-x'), null); assert.deepEqual(diffSnapshots(null, {}), []); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('undoFiles restores each file to its pre-task state and skips files edited after the task', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-undo-'));
  const git = (...a) => cp.execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: dir, stdio: 'pipe' });
  const w = (f, c) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); };
  const r = f => fs.readFileSync(path.join(dir, f), 'utf8');
  try {
    git('init', '-q');
    for (const f of ['dirty.txt', 'clean.txt', 'gone.txt', 'late.txt']) w(f, f + ' head');
    git('add', '.'); git('commit', '-qm', 'init');
    w('dirty.txt', 'dirty before'); w('loose.txt', 'loose before');
    const before = await snapshotTree(dir);
    w('dirty.txt', 'dirty during'); w('clean.txt', 'clean during'); w('added/new.txt', 'new'); w('loose.txt', 'loose during'); w('late.txt', 'late during');
    fs.rmSync(path.join(dir, 'gone.txt'));
    const after = await snapshotTree(dir, 8000, 2000, Object.keys(before.files));
    assert.deepEqual(await snapshotTree(dir, { extra: Object.keys(before.files) }), after, 'options-object call shape gives the same snapshot');
    const files = diffSnapshots(before, after);
    const rec = undoRecord(before, after, files);
    assert.equal(rec.files.length, 6);
    assert.equal(rec.files.find(f => f.path === 'clean.txt').before, null);
    w('late.txt', 'edited after the task');
    const res = await undoFiles(dir, rec);
    assert.deepEqual(res.filter(x => x.outcome === 'skipped').map(x => x.path), ['late.txt']);
    assert.equal(res.filter(x => x.outcome === 'restored').length, 5);
    assert.equal(r('dirty.txt'), 'dirty before');
    assert.equal(r('clean.txt'), 'clean.txt head');
    assert.equal(r('gone.txt'), 'gone.txt head');
    assert.equal(r('loose.txt'), 'loose before');
    assert.ok(!fs.existsSync(path.join(dir, 'added/new.txt')), 'file the task added is removed');
    assert.equal(r('late.txt'), 'edited after the task');
    assert.deepEqual((await undoFiles(dir, { head: null, files: [{ path: '../x', before: null, after: 'deleted' }, { path: '/etc/x', before: null, after: 'deleted' }] })).map(x => x.outcome), ['failed', 'failed']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
