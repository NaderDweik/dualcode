'use strict';
// The overnight queue in the terminal: tasks run one after another in this folder. When every plan is full it waits
// for the earliest reset and carries on. `/queue <task>` adds, `/queue` lists, `/queue run` (or `dualcode queue`) runs.
const { rank, nextCapacity } = require('../router');
const KEY = cwd => 'cli.queue:' + cwd, MAX = 40;

const load = (store, cwd) => (store.get(KEY(cwd), []) || []).filter(i => i && i.prompt);
const save = (store, cwd, list) => store.update(KEY(cwd), list.slice(-MAX * 2));
function add(store, cwd, prompt) {
  const list = load(store, cwd), text = String(prompt || '').trim();
  if (!text || list.filter(i => i.status === 'waiting').length >= MAX) return null;
  const item = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), prompt: text.slice(0, 24000), status: 'waiting', at: Date.now() };
  save(store, cwd, [...list, item]);
  return item;
}
const clear = (store, cwd) => save(store, cwd, load(store, cwd).filter(i => i.status === 'running'));
function mark(store, cwd, id, patch) { save(store, cwd, load(store, cwd).map(i => (i.id === id ? { ...i, ...patch } : i))); }

// 0 = a lead can start now; otherwise the time the first account frees up (or -1 when nothing ever will).
function waitFor(engine, now = Date.now()) {
  const cfg = engine.config(), snapshots = engine.global.get('accounts:v2', {}), cooldowns = engine.global.get('cooldowns:v2', {});
  if (rank(cfg.profiles, { role: 'lead', chains: cfg.chains, snapshots, cooldowns, reserveAbove: cfg.reserveAbove, now }).ranked.length) return 0;
  return nextCapacity(cfg.profiles, { snapshots, cooldowns, now }) || -1;
}

// Runs every waiting task. exec(prompt) → exit code; say(lines) prints; sleep(ms, signal) waits.
async function runAll({ store, cwd, engine, exec, say, sleep = ms => new Promise(r => setTimeout(r, ms)), now = () => Date.now(), signal }) {
  let ran = 0;
  for (;;) {
    if (signal?.aborted) break;
    const next = load(store, cwd).find(i => i.status === 'waiting');
    if (!next) break;
    const until = waitFor(engine, now());
    if (until < 0) { say(['! No account can take the lead. The queue stops here; /connect or /usage to check.']); break; }
    if (until > now()) {
      say(['… Every plan is full. Waiting until ' + new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' (the next reset), then the queue carries on.']);
      await sleep(Math.min(until - now() + 60e3, 2147483647), signal);
      continue;
    }
    mark(store, cwd, next.id, { status: 'running', started: now() });
    say(['', '▶ Queue ' + (ran + 1) + ': ' + next.prompt.split('\n')[0].slice(0, 100)]);
    let code = 1;
    try { code = await exec(next.prompt); } catch { code = 1; }
    mark(store, cwd, next.id, { status: code === 0 ? 'done' : code === 1 ? 'blocked' : 'failed', ended: now() });
    ran++;
    if (code === 3) break; // another run holds this folder
  }
  return ran;
}
module.exports = { KEY, MAX, load, add, clear, waitFor, runAll };
