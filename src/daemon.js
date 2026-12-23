'use strict';
// Detached runner: `node src/daemon.js <folder>`. Runs one task with the same engine as the extension, with file-backed
// stores, and writes its log to <folder>/.dualcode/state/log.jsonl. Not loaded by the extension itself.
const fs = require('node:fs');
const { createFileStore, writeAtomic, readJson } = require('./filestore');
const { paths, alive, BEAT_MS, STALE_MS } = require('./background');

// Takes the folder lock. Returns false when a live daemon holds it; a stale lock (dead pid or old heartbeat) is taken over.
function lock(cwd, now = Date.now()) {
  const p = paths(cwd);
  fs.mkdirSync(p.dir, { recursive: true });
  for (let i = 0; i < 2; i++) {
    try { fs.writeFileSync(p.lock, String(process.pid), { flag: 'wx' }); return true; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const holder = Number(fs.readFileSync(p.lock, 'utf8')) || 0, info = readJson(p.info, null);
      const live = holder && alive(holder) && holder !== process.pid && (!info || info.pid !== holder || now - info.heartbeat <= STALE_MS);
      if (live) return false;
      fs.rmSync(p.lock, { force: true });
    }
  }
  return false;
}

// deps override the real pieces in tests: { run, config, createEngine }.
async function main(cwd, deps = {}) {
  const p = paths(cwd), task = readJson(p.task, null);
  if (!task) { console.error('No task file at ' + p.task); return 2; }
  if (!lock(cwd)) { console.error('Another background run holds the lock.'); return 3; }
  const startedAt = Date.now();
  const beat = status => writeAtomic(p.info, JSON.stringify({ pid: process.pid, startedAt, heartbeat: Date.now(), status }));
  beat('running');
  const timer = setInterval(() => beat('running'), deps.beatMs || BEAT_MS);
  const append = op => fs.appendFileSync(p.log, JSON.stringify(op) + '\n');
  const store = createFileStore(p.store, task.seed?.store || {}), global = createFileStore(p.global, task.seed?.global || {});
  const { createEngine } = deps.createEngine ? { createEngine: deps.createEngine } : require('./engine');
  const { createHooks } = require('./hooks'), { loadFeatures, wire } = require('./features');
  const hooks = createHooks(); wire(loadFeatures(), hooks);
  try { require('./plugins').wire(hooks, require('./plugins').load({ cwd: process.cwd(), cfg: {} }).plugins); } catch {}
  const real = deps.run ? null : { runCli: require('./runner').runCli, probe: require('./usage').probeAccount, c: require('./continuity') };
  const engine = createEngine({
    hooks, store, global,
    run: deps.run || real.runCli, probe: deps.probe || real?.probe || (async p => ({ installed: true, connected: true, windows: [], cli: p.cli })),
    git: real ? real.c.changedFiles : async () => [], snapshot: real ? (cwd, o) => real.c.snapshotTree(cwd, 8000, 2000, o?.extra) : async () => null,
    undoFiles: real ? real.c.undoFiles : async () => [], progress: real ? real.c.writeProgress : async () => {}, rules: real ? real.c.readProjectRules : async () => '',
    config: deps.config || (() => task.config),
    emit: (type, data) => {
      if (type === 'entry' && data.cwd === cwd) append({ op: 'entry', entry: data.entry });
      else if (type === 'entry-update' && data.cwd === cwd) append({ op: 'update', id: data.id, patch: data.patch });
    }
  });
  let stopping = false;
  const onTerm = () => { stopping = true; engine.stop(); };
  process.on('SIGTERM', onTerm); process.on('SIGINT', onTerm);
  let code = 0;
  try { await engine.launch(cwd, task.message); }
  catch (e) { append({ op: 'entry', entry: { t: Date.now(), kind: 'error', text: 'Background run failed: ' + String(e.message || e).slice(0, 300) } }); code = 1; }
  clearInterval(timer);
  if (stopping) append({ op: 'entry', entry: { t: Date.now(), kind: 'notice', text: 'Background run stopped. The checkpoint is saved; Resume continues from it.' } });
  engine.dispose();
  beat('finished');
  fs.rmSync(p.lock, { force: true });
  process.off('SIGTERM', onTerm); process.off('SIGINT', onTerm);
  return code;
}

module.exports = { main, lock };
if (require.main === module) main(process.argv[2]).then(c => process.exit(c), e => { console.error(e); process.exit(1); });
