'use strict';
// Keep running when the editor closes: with dualcode.background on, a task runs in a detached daemon (src/daemon.js).
// This side starts it, shows "Running in the background", tails its log and imports its state when it ends.
const bg = require('../background');
let ctx = null, timer = null;
const watch = new Map(); // cwd -> { offset, base, running }

const enabled = c => { try { return c.vscode.workspace.getConfiguration('dualcode').get('background') === true; } catch { return false; } };
const json = v => JSON.parse(JSON.stringify(v));
function seedFrom(memento) { const o = {}; for (const k of memento.keys()) { const v = memento.get(k); if (v !== undefined) o[k] = json(v); } return o; }

// Run a task in the daemon instead of the editor. Returns true when it took the task.
async function intercept(cwd, msg, c = ctx, start = bg.start) {
  if (!c?.context || !c.vscode || !enabled(c) || !cwd) return false;
  if (msg.type !== 'run' && msg.type !== 'resume') return false;
  if (c.engine.isRunning()) return false;
  if (bg.status(cwd).running) { c.post('toast', { text: 'A background run is already active in this folder.' }); return true; }
  const note = 'Running in the background. You can close the editor; DualCode keeps working and shows the result when you come back.';
  c.engine.addLog(cwd, { kind: 'notice', text: note });
  const res = start(cwd, { message: msg, config: json(c.settings()), seed: { store: seedFrom(c.context.workspaceState), global: seedFrom(c.context.globalState) } });
  if (!res.ok) { c.engine.addLog(cwd, { kind: 'error', text: res.error }); return true; }
  watch.set(cwd, { offset: 0, base: c.engine.log(cwd), running: true });
  c.pushState();
  return true;
}

async function importResult(cwd, c = ctx) {
  const r = bg.takeResult(cwd);
  if (!r) return;
  for (const [mem, data] of [[c.context.workspaceState, r.store], [c.context.globalState, r.global]]) {
    for (const [k, v] of Object.entries(data || {})) if (JSON.stringify(mem.get(k)) !== JSON.stringify(v)) await mem.update(k, v);
  }
  if (r.crashed) c.engine.addLog(cwd, { kind: 'error', text: 'The background run ended without finishing. Its last checkpoint was imported; Resume continues from it.' });
  c.post('log', { entries: c.engine.log(cwd) });
  c.pushState();
}

function tick(c = ctx) {
  const cwd = c.root();
  if (!cwd) return;
  const s = bg.status(cwd), w = watch.get(cwd);
  if (s.running) {
    let st = w;
    if (!st) { st = { offset: 0, base: json(bg.taskSeed(cwd).store?.['log:v2:' + cwd] || []), running: true }; watch.set(cwd, st); c.post('log', { entries: bg.replay(st.base, bg.readLog(cwd, 0).ops) }); st.offset = bg.readLog(cwd, 0).offset; c.pushState(); return; }
    const r = bg.readLog(cwd, st.offset);
    st.offset = r.offset;
    for (const o of r.ops) c.post(o.op === 'entry' ? 'entry' : 'entry-update', o.op === 'entry' ? { entry: o.entry } : { id: o.id, patch: o.patch });
    c.pushState();
  } else if (s.ended) {
    // The daemon finished (or died): take its final state, once.
    const r = bg.readLog(cwd, w?.offset || 0);
    watch.delete(cwd);
    importResult(cwd, c).then(() => r && c.notify?.('Background run finished.')).catch(() => {});
  } else if (w) { watch.delete(cwd); }
}

module.exports = {
  intercept, importResult, tick,
  activate(c) {
    if (!c?.context || !c?.vscode) return;
    ctx = c;
    tick(c);
    timer = setInterval(() => { try { tick(c); } catch {} }, 3000);
    timer.unref?.();
    c.context.subscriptions.push({ dispose: () => clearInterval(timer) }); // the daemon keeps running; only the watcher stops
  },
  hooks: {
    view({ view, cwd }) {
      const s = cwd ? bg.status(cwd) : { running: false };
      view.ext.background = { running: !!s.running, since: s.since || 0, heartbeat: s.heartbeat || 0, on: ctx ? enabled(ctx) : false };
      if (s.running) view.running = true;
    }
  },
  messages: {
    stop: (m, c) => { const cwd = c.root(); if (cwd && bg.status(cwd).running) { bg.stop(cwd); c.post('toast', { text: 'Stopping the background run. It saves a checkpoint first.' }); } else c.engine.stop(); },
    bgSetting: async (m, c) => { await c.vscode.workspace.getConfiguration('dualcode').update('background', !!m.on, c.vscode.ConfigurationTarget.Global); c.pushState(); }
  }
};
