'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { snapshotTree, diffSnapshots } = require('../src/continuity');

test('snapshotTree sees modified, untracked and deleted files; diff ignores what the task did not touch', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-git-'));
  const git = (...a) => cp.execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: dir, stdio: 'pipe' });
  try {
    git('init', '-q');
    for (const f of ['a.txt', 'b.txt', 'c.txt']) fs.writeFileSync(path.join(dir, f), f);
    git('add', '.'); git('commit', '-qm', 'init');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'dirty before');
    const before = await snapshotTree(dir);
    assert.deepEqual(Object.keys(before), ['a.txt']);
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
    assert.deepEqual(Object.keys(snap).sort(), ['dir/a.txt', 'dir/new.txt']);
    assert.notEqual(snap['dir/a.txt'].h, 'deleted');
    assert.notEqual(snap['dir/new.txt'].h, 'unreadable');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('snapshotTree is null outside a git repo and never throws', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-nogit-'));
  try { assert.equal(await snapshotTree(dir), null); assert.equal(await snapshotTree('/nonexistent-dir-x'), null); assert.deepEqual(diffSnapshots(null, {}), []); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
