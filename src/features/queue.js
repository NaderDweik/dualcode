'use strict';
// Overnight queue: tasks run one after another in this folder. When no account has capacity the queue waits for the earliest reset
// and carries on by itself. The list lives in workspace state, so it survives reloads and resumes when VS Code reopens.
// A finished queue leaves one report entry with a link to every task's history record.
const { rank, nextCapacity } = require('../router');

const key = cwd => 'queue:v1:' + cwd;
const MAX = 40, MAX_TIMER = 2147483647;
const empty = () => ({ items: [], running: false, paused: false, current: '', waitUntil: 0, started: 0 });
// A task that is parked for the user, not failed: its plan waits for approval or its final pass waits for the review.
function waitingFor(job) {
  if (!job) return null;
  if (job.workflow?.phase === 'approve') return { kind: 'approve', note: 'Waiting for you: approve the plan' };
  if (!job.finished && job.reason === require('./review').HOLD) return { kind: 'review', note: 'Waiting for you: review the changes' };
  return null;
}
const uid = now => 'q' + now + Math.random().toString(36).slice(2, 6);

function createQueue({ engine, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout, notify = () => {} }) {
  let timer = null;
  const load = cwd => ({ ...empty(), ...engine.store.get(key(cwd), {}) });
  const save = (cwd, q) => engine.store.update(key(cwd), q);
  const busy = () => engine.isRunning();

  // Is any profile able to take a lead step now? When none is, the time the first one frees up (0 = unknown).
  function capacity() {
    const cfg = engine.config(), snapshots = engine.global.get('accounts:v2', {}), cooldowns = engine.global.get('cooldowns:v2', {});
    const { ranked } = rank(cfg.profiles, { role: 'lead', chains: cfg.chains, snapshots, cooldowns, reserveAbove: cfg.reserveAbove, now: now() });
    return ranked.length ? { ok: true } : { ok: false, until: nextCapacity(cfg.profiles, { snapshots, cooldowns, now: now() }) };
  }

  function wake(cwd, at) {
    clearTimer(timer);
    timer = null;
    if (at > now()) timer = setTimer(() => pump(cwd), Math.max(100, Math.min(MAX_TIMER, at - now() + 1500)));
  }

  async function finish(cwd, q, item, status, note) {
    const job = engine.job(cwd);
    item.status = status; item.note = note || ''; item.endedAt = now();
    if (job?.startedAt) item.historyId = 'h' + job.startedAt;
    q.current = ''; q.waitUntil = 0;
  }

  async function report(cwd, q) {
    const done = q.items.filter(i => i.status === 'done' || i.status === 'blocked');
    const blocked = done.filter(i => i.status === 'blocked').length;
    const text = 'Queue finished: ' + done.length + ' task' + (done.length === 1 ? '' : 's') + ' · ' + (done.length - blocked) + ' done' + (blocked ? ' · ' + blocked + ' blocked' : '');
    engine.addLog(cwd, { kind: 'result', id: 'qr' + now(), text, queue: done.map(i => ({ goal: i.prompt.slice(0, 140), status: i.status, historyId: i.historyId || '', note: i.note || '' })) });
    notify(text);
    q.items = []; q.running = false; q.started = 0;
  }

  // Moves the queue forward by one step; called after every change, every settled task and every timer.
  async function pump(cwd) {
    if (!cwd || busy()) return;
    const q = load(cwd);
    if (!q.running || q.paused) { await save(cwd, q); return; }
    const job = engine.job(cwd);
    const item = q.items.find(i => i.id === q.current);
    if (item) {
      if (job && !job.finished) {
        // An open task of ours: continue it (a reload, a stop or a capacity wait left it half way).
        const waiting = waitingFor(job);
        if (waiting) { q.paused = true; item.held = waiting.kind; item.note = waiting.note; await save(cwd, q); return; }
        if (job.wake && job.wake > now()) { q.waitUntil = job.wake; await save(cwd, q); wake(cwd, job.wake); return; }
        q.waitUntil = 0; await save(cwd, q);
        engine.launch(cwd, { type: 'resume', quiet: true }, true).catch(() => {});
        return;
      }
      await finish(cwd, q, item, job?.workflow?.phase === 'blocked' ? 'blocked' : 'done', job?.workflow?.phase === 'blocked' ? String(job.result || '').slice(0, 200) : '');
    }
    const next = q.items.find(i => i.status === 'queued');
    if (!next) { await (q.items.some(i => i.status === 'done' || i.status === 'blocked') ? report(cwd, q) : (q.running = false)); await save(cwd, q); return; }
    if (job && !job.finished) { next.note = 'Waiting for the open task in this folder.'; await save(cwd, q); return; }
    const cap = capacity();
    if (!cap.ok && cap.until > now()) { q.waitUntil = cap.until; await save(cwd, q); wake(cwd, cap.until); return; }
    next.status = 'running'; next.note = ''; next.startedAt = now(); q.current = next.id; q.waitUntil = 0;
    await save(cwd, q);
    engine.launch(cwd, { type: 'run', prompt: next.prompt, mode: next.mode, preference: next.preference, duel: !!next.duel, queued: true }).catch(() => {});
  }

  // After every run: record how the current task ended, then go on. A task the user stopped pauses the queue.
  async function settled(cwd, job) {
    const q = load(cwd);
    if (!q.running || !q.current) return;
    const item = q.items.find(i => i.id === q.current);
    if (!item) return;
    const waiting = waitingFor(job);
    if (waiting) {
      // Parked for the user (plan approval or the review hold): not a failure. Pause and carry on when the task finishes.
      q.paused = true; item.held = waiting.kind; item.note = waiting.note;
      await save(cwd, q);
      return;
    }
    if (item.held) { item.held = ''; item.note = ''; q.paused = false; await save(cwd, q); }
    if (job && !job.finished) {
      const stopped = /^Stopped\./.test(String(job.reason || ''));
      if (job.wake) { q.waitUntil = job.wake; await save(cwd, q); wake(cwd, job.wake); return; }
      if (stopped) { q.paused = true; item.note = 'Stopped. Resume the queue to continue.'; await save(cwd, q); return; }
      const why = String(job.reason || 'Stopped by an error.').slice(0, 200);
      await engine.close(cwd);
      await finish(cwd, q, item, 'blocked', why);
      await save(cwd, q);
    }
    return pump(cwd);
  }

  async function mutate(cwd, fn) {
    const q = load(cwd);
    fn(q);
    await save(cwd, q);
    return q;
  }
  const api = {
    load, pump, settled, capacity,
    async add(cwd, m) {
      const prompt = String(m.prompt || '').trim().slice(0, 24000);
      if (!prompt) return null;
      const q = load(cwd);
      if (q.items.length >= MAX) return null;
      q.items.push({ id: uid(now()), prompt, mode: m.mode === 'direct' ? 'direct' : 'workflow', preference: String(m.preference || 'auto'), duel: !!m.duel, status: 'queued', addedAt: now(), note: '' });
      await save(cwd, q);
      return q;
    },
    remove: (cwd, id) => mutate(cwd, q => { q.items = q.items.filter(i => i.id !== id || i.status === 'running'); }),
    move: (cwd, id, dir) => mutate(cwd, q => {
      const open = q.items.filter(i => i.status === 'queued'), i = open.findIndex(x => x.id === id), j = i + (dir < 0 ? -1 : 1);
      if (i < 0 || j < 0 || j >= open.length) return;
      [open[i], open[j]] = [open[j], open[i]];
      let n = 0;
      q.items = q.items.map(x => (x.status === 'queued' ? open[n++] : x));
    }),
    start: async cwd => { await mutate(cwd, q => { q.running = true; q.paused = false; q.started = q.started || now(); }); return pump(cwd); },
    pause: cwd => mutate(cwd, q => { q.paused = true; }),
    clear: cwd => mutate(cwd, q => { q.items = q.items.filter(i => i.status === 'running'); if (!q.items.length) { q.running = false; q.current = ''; } }),
    dispose: () => clearTimer(timer)
  };
  return api;
}

let Q = null;
const run = fn => async (m, ctx) => {
  const cwd = ctx.root();
  if (!cwd || !Q) return;
  const r = await fn(cwd, m);
  if (r === null) ctx.notify?.('The queue holds up to ' + MAX + ' tasks, and each needs text.');
  ctx.pushState();
};

module.exports = {
  hooks: {
    settled: ctx => Q?.settled(ctx.cwd, ctx.job),
    view(ctx) {
      const { view: v, cwd } = ctx;
      if (!Q || !cwd) return;
      const q = Q.load(cwd);
      v.ext.queue = { running: q.running, paused: q.paused, waitUntil: q.waitUntil, current: q.current,
        items: q.items.map(i => ({ id: i.id, goal: i.prompt.slice(0, 200), mode: i.mode, status: i.status, note: i.note, duel: !!i.duel, historyId: i.historyId || '' })) };
    }
  },
  messages: {
    'queue:add': run((cwd, m) => Q.add(cwd, m)),
    'queue:remove': run((cwd, m) => Q.remove(cwd, String(m.id))),
    'queue:move': run((cwd, m) => Q.move(cwd, String(m.id), m.dir < 0 ? -1 : 1)),
    'queue:start': run(cwd => Q.start(cwd)),
    'queue:pause': run(cwd => Q.pause(cwd)),
    'queue:clear': run(cwd => Q.clear(cwd))
  },
  activate(ctx) {
    Q = createQueue({ engine: ctx.engine, notify: t => ctx.notify?.(t) });
    ctx.context?.subscriptions?.push({ dispose: () => Q.dispose() });
    // A queue that was running when VS Code closed continues here; the engine's own state decides where.
    const cwd = ctx.root();
    if (cwd) setTimeout(() => Q.pump(cwd).catch(() => {}), 4000).unref?.();
  },
  createQueue, MAX
};
