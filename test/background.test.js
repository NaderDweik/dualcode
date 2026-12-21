'use strict';
// Background runs: file store, folder lock, heartbeat, daemon in a child process (fake engine), import.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { createFileStore, writeAtomic } = require('../src/filestore');
const bg = require('../src/background');
const daemon = require('../src/daemon');
const background = require('../src/features/background');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dc-bg-'));
const FAKE = path.join(__dirname, 'fixtures', 'daemon-fake.js');
const until = async (fn, ms = 8000) => { const t = Date.now(); for (;;) { const v = fn(); if (v) return v; if (Date.now() - t > ms) throw new Error('timeout'); await new Promise(r => setTimeout(r, 25)); } };

test('file store: updates are atomic, survive a reopen, and leave no temp files', async () => {
  const dir = tmp(), file = path.join(dir, 'sub', 's.json');
  const s = createFileStore(file, { a: 1 });
  await s.update('b', { x: [1, 2] });
  await s.update('a', undefined);
  assert.deepEqual(createFileStore(file).all(), { b: { x: [1, 2] } });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['s.json']);
  s.get('b').x.push(3); // copies, not references
  assert.deepEqual(s.get('b'), { x: [1, 2] });
  writeAtomic(file, '{"z":1}');
  assert.deepEqual(createFileStore(file).all(), { z: 1 });
});

test('lock: a live holder keeps it, a dead or stale one is taken over', async () => {
  const cwd = tmp(), p = bg.paths(cwd);
  const sleeper = cp.spawn(process.execPath, ['-e', 'setTimeout(()=>{},20000)'], { stdio: 'ignore' });
  try {
    fs.mkdirSync(p.dir, { recursive: true });
    fs.writeFileSync(p.lock, String(sleeper.pid));
    fs.writeFileSync(p.info, JSON.stringify({ pid: sleeper.pid, heartbeat: Date.now(), status: 'running' }));
    assert.equal(daemon.lock(cwd), false);
    fs.writeFileSync(p.info, JSON.stringify({ pid: sleeper.pid, heartbeat: Date.now() - 60000, status: 'running' }));
    assert.equal(daemon.lock(cwd), true); // heartbeat is old: taken over
    fs.rmSync(p.lock);
    sleeper.kill(); await new Promise(r => sleeper.once('exit', r));
    fs.writeFileSync(p.lock, String(sleeper.pid));
    assert.equal(daemon.lock(cwd), true); // dead pid
  } finally { sleeper.kill(); }
});

test('status: fresh heartbeat and live pid = running; old heartbeat or dead pid = ended', () => {
  const cwd = tmp(), p = bg.paths(cwd);
  assert.deepEqual(bg.status(cwd), { running: false, ended: false });
  fs.mkdirSync(p.dir, { recursive: true });
  const put = o => fs.writeFileSync(p.info, JSON.stringify({ pid: 42, startedAt: 1, heartbeat: 1000, status: 'running', ...o }));
  put({});
  assert.equal(bg.status(cwd, 20000, () => true).running, true);
  assert.equal(bg.status(cwd, 40000, () => true).running, false);
  assert.equal(bg.status(cwd, 20000, () => false).ended, true);
  put({ status: 'finished' });
  assert.equal(bg.status(cwd, 1500, () => true).finished, true);
});

test('daemon in a child process: runs, logs, heartbeats, finishes and is imported once', async () => {
  const cwd = tmp();
  const r = bg.start(cwd, { message: { type: 'run', prompt: 'build it' }, seed: { store: { keep: 1 } } }, { script: FAKE });
  assert.ok(r.ok);
  await until(() => bg.status(cwd).finished);
  const { ops } = bg.readLog(cwd);
  assert.deepEqual(ops.map(o => o.op), ['entry', 'entry', 'update']);
  const list = bg.replay([], ops);
  assert.equal(list[1].status, 'done');
  const res = bg.takeResult(cwd);
  assert.equal(res.crashed, false);
  assert.equal(res.store['job:v2:' + cwd].finished, true);
  assert.equal(res.store.keep, 1);
  assert.equal(bg.takeResult(cwd), null);
  assert.ok(!fs.existsSync(bg.paths(cwd).lock));
});

test('only one daemon per folder; Stop sends SIGTERM and the checkpoint is saved', async () => {
  const cwd = tmp();
  assert.ok(bg.start(cwd, { message: { type: 'run', prompt: 'hang' } }, { script: FAKE }).ok);
  await until(() => bg.status(cwd).running);
  const first = bg.status(cwd).heartbeat;
  await until(() => bg.status(cwd).heartbeat > first); // heartbeat advances
  assert.equal(bg.start(cwd, { message: { type: 'run', prompt: 'x' } }, { script: FAKE }).ok, false);
  const second = cp.spawnSync(process.execPath, [FAKE, cwd], { encoding: 'utf8' });
  assert.equal(second.status, 3); // lock refuses a second process
  assert.equal(bg.stop(cwd), true);
  await until(() => bg.status(cwd).finished);
  const ops = bg.readLog(cwd).ops;
  assert.ok(ops.some(o => /stopped/.test(o.entry?.text || '')));
  assert.equal(bg.takeResult(cwd).store['job:v2:' + cwd].checkpoint, true);
});

test('a daemon that died is imported as crashed', () => {
  const cwd = tmp(), p = bg.paths(cwd);
  fs.mkdirSync(p.dir, { recursive: true });
  fs.writeFileSync(p.info, JSON.stringify({ pid: 2 ** 22 + 7, startedAt: 1, heartbeat: Date.now(), status: 'running' }));
  fs.writeFileSync(p.store, JSON.stringify({ a: 1 }));
  assert.equal(bg.status(cwd).ended, true);
  assert.equal(bg.takeResult(cwd).crashed, true);
});

test('the extension side: intercept starts the daemon only when enabled; import writes changed keys', async () => {
  const cwd = tmp();
  const mem = init => { const m = new Map(Object.entries(init)); return { keys: () => [...m.keys()], get: (k, d) => (m.has(k) ? m.get(k) : d), update: async (k, v) => { m.set(k, v); }, m }; };
  const ws = mem({ ['log:v2:' + cwd]: [] }), gl = mem({ 'accounts:v2': { claude: {} } });
  const logs = [], posts = [];
  let on = true;
  const ctx = { context: { workspaceState: ws, globalState: gl, subscriptions: [] }, engine: { isRunning: () => false, addLog: (c, e) => logs.push(e), log: () => [] }, root: () => cwd, post: (t, d) => posts.push([t, d]), pushState() {}, settings: () => ({ eco: 'balanced' }),
    vscode: { workspace: { getConfiguration: () => ({ get: () => on }) } } };
  let started;
  const start = (c, task) => { started = task; return { ok: true, pid: 1 }; };
  assert.equal(await background.intercept(cwd, { type: 'run', prompt: 'x' }, ctx, start), true);
  assert.equal(started.message.prompt, 'x');
  assert.deepEqual(started.seed.global['accounts:v2'], { claude: {} });
  assert.equal(started.config.eco, 'balanced');
  assert.ok(logs.some(e => /Running in the background/.test(e.text)));
  on = false; started = null;
  assert.equal(await background.intercept(cwd, { type: 'run', prompt: 'x' }, ctx, start), false);
  assert.equal(started, null);
  on = true;
  assert.equal(await background.intercept(cwd, { type: 'approve' }, ctx, start), false);

  const p = bg.paths(cwd);
  fs.mkdirSync(p.dir, { recursive: true });
  fs.writeFileSync(p.info, JSON.stringify({ pid: 1, startedAt: 1, heartbeat: 1, status: 'finished' }));
  fs.writeFileSync(p.store, JSON.stringify({ ['job:v2:' + cwd]: { finished: true }, ['log:v2:' + cwd]: [{ kind: 'result' }] }));
  fs.writeFileSync(p.global, JSON.stringify({ 'accounts:v2': { claude: {} } }));
  await background.importResult(cwd, ctx);
  assert.deepEqual(ws.get('job:v2:' + cwd), { finished: true });
  assert.ok(posts.some(([t]) => t === 'log'));
  assert.ok(fs.existsSync(p.done) && !fs.existsSync(p.info));
});
