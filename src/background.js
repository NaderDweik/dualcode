'use strict';
// Background runs: one detached daemon per folder. The extension starts it, watches its heartbeat, tails its log and
// imports its state when it ends. Files live in <folder>/.dualcode/state/.
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const { writeAtomic, readJson } = require('./filestore');
const BEAT_MS = 5000, STALE_MS = 30000;

const paths = cwd => { const d = path.join(cwd, '.dualcode', 'state'); return { dir: d, task: path.join(d, 'task.json'), info: path.join(d, 'daemon.json'), done: path.join(d, 'daemon.done.json'), lock: path.join(d, 'daemon.lock'),
  store: path.join(d, 'store.json'), global: path.join(d, 'global.json'), log: path.join(d, 'log.jsonl'), out: path.join(d, 'daemon.log') }; };
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// { running, ended, pid, since, heartbeat } — running only with a fresh heartbeat and a live process.
function status(cwd, now = Date.now(), isAlive = alive) {
  const info = readJson(paths(cwd).info);
  if (!info) return { running: false, ended: false };
  const fresh = info.status === 'running' && now - info.heartbeat <= STALE_MS && isAlive(info.pid);
  return { running: fresh, ended: !fresh, pid: info.pid, since: info.startedAt, heartbeat: info.heartbeat, finished: info.status === 'finished' };
}

// Starts the daemon for one task. spawn is injectable for tests.
function start(cwd, task, { spawn = cp.spawn, node = process.execPath, script = path.join(__dirname, 'daemon.js') } = {}) {
  const p = paths(cwd);
  if (status(cwd).running) return { ok: false, error: 'A background run is already active in this folder.' };
  fs.mkdirSync(p.dir, { recursive: true });
  for (const f of [p.log, p.info, p.done, p.store, p.global]) fs.rmSync(f, { force: true });
  writeAtomic(p.task, JSON.stringify({ ...task, cwd }));
  const out = fs.openSync(p.out, 'a');
  const child = spawn(node, [script, cwd], { cwd, detached: true, stdio: ['ignore', out, out], windowsHide: true });
  child.unref();
  fs.closeSync(out);
  return { ok: true, pid: child.pid };
}

function stop(cwd) {
  const s = status(cwd);
  if (!s.running) return false;
  try { process.kill(s.pid, 'SIGTERM'); return true; } catch { return false; }
}

// New log operations since a byte offset. Partial last lines wait for the next read.
function readLog(cwd, offset = 0) {
  let buf;
  try { buf = fs.readFileSync(paths(cwd).log); } catch { return { ops: [], offset: 0 }; }
  if (offset > buf.length) offset = 0;
  const text = buf.subarray(offset).toString('utf8'), end = text.lastIndexOf('\n');
  if (end < 0) return { ops: [], offset };
  const ops = text.slice(0, end).split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  return { ops, offset: offset + Buffer.byteLength(text.slice(0, end + 1)) };
}
// Applies log operations to a list of entries.
function replay(list, ops) {
  const out = list.slice();
  for (const o of ops) {
    if (o.op === 'entry') out.push(o.entry);
    else if (o.op === 'update') { const e = out.find(x => x.id === o.id); if (e) Object.assign(e, o.patch); }
  }
  return out;
}

// After a run ends: the daemon's final stores. Returns null when there is nothing to import. Marks the run as imported.
function takeResult(cwd) {
  const p = paths(cwd);
  if (!fs.existsSync(p.info)) return null;
  const info = readJson(p.info, {});
  const res = { info, store: readJson(p.store, {}), global: readJson(p.global, {}), crashed: info.status !== 'finished' };
  fs.renameSync(p.info, p.done);
  return res;
}
const taskSeed = cwd => readJson(paths(cwd).task, {}).seed || {};

module.exports = { paths, status, start, stop, readLog, replay, takeResult, taskSeed, alive, BEAT_MS, STALE_MS };
