'use strict';

// The orchestration core. No VS Code imports: storage, CLI runs, probes, git and the clock are injected,
// so the whole loop (routing, limits, failover, checkpoints, resume) runs offline in tests.

const { rank, nextCapacity } = require('./router');
const { merge, streamWindows, liveWindows, CLAUDE_WINDOWS } = require('./usage');
const { workflowPrompt, directPrompt, RECOVERY, DEFAULT_PLAYBOOK, SAFETY, CONTRACTS, JSON_TAIL } = require('./playbook');
const { createWorkflow, nextSteps, advance, resumeWorkflow, approvePlan, revisePlan, applyEdits } = require('./workflow');
const isolation = require('./isolation');
const { createDuel } = require('./duel');
const { workflowPacket, directHandoff, shouldRollover, describe, diffSnapshots, undoRecord, excludeRunFiles } = require('./continuity');

const STOPPED = 'Stopped. Everything up to the last finished step is saved; Resume continues from there.';
// Provider trouble, not a problem with the task: overloaded, 5xx gateways, network drops. Status codes count only next to
// a word that says so, so a stack trace mentioning line 503 is not an outage.
const OUTAGE = /\b(?:overloaded(?:_error)?|service unavailable|bad gateway|internal server error|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed)\b|\b(?:HTTP|status|code|error)\W{0,3}(?:500|502|503|529)\b/i;
const LOG_LIMIT = 300;

function createEngine(deps) {
  const { hooks = require('./hooks').createHooks(), store, global, run, probe, git = async () => [], snapshot = async () => null, undoFiles = async () => [], progress = async () => {}, rules = async () => '', isolate = isolation,
    config, now = () => Date.now(), emit = () => {}, setTimer = setTimeout, clearTimer = clearTimeout } = deps;
  let active = null, timer = null, probing = null;
  const k = { job: cwd => 'job:v2:' + cwd, memory: cwd => 'memory:v2:' + cwd, stats: cwd => 'stats:v2:' + cwd, log: cwd => 'log:v2:' + cwd, undo: cwd => 'undo:v1:' + cwd, history: cwd => 'history:v1:' + cwd };

  const accounts = () => global.get('accounts:v2', {});
  const cooldowns = () => global.get('cooldowns:v2', {});
  const getJob = cwd => store.get(k.job(cwd));

  // ——— log ———
  function log(cwd, entry) {
    const e = { t: now(), ...entry };
    const list = store.get(k.log(cwd), []);
    list.push(e);
    if (list.length > LOG_LIMIT) list.splice(0, list.length - LOG_LIMIT);
    store.update(k.log(cwd), list);
    emit('entry', { cwd, entry: e });
    return e;
  }
  function updateEntry(cwd, id, patch) {
    const list = store.get(k.log(cwd), []);
    const e = list.find(x => x.id === id);
    if (!e) return;
    Object.assign(e, patch);
    store.update(k.log(cwd), list);
    emit('entry-update', { cwd, id, patch });
  }

  // ——— live tails (memory only, never checkpointed) ———
  const TAIL_KEEP = 6000, TAIL_VIEW = 1500, STREAM_MS = 250;
  const tails = new Map();
  function tailAppend(cwd, step, p, text) {
    if (!text) return;
    const t = tails.get(step.index);
    if (!t) return;
    t.text += (t.text && !t.text.endsWith('\n') ? '\n' : '') + String(text).trim() + '\n';
    if (t.text.length > TAIL_KEEP) t.text = t.text.slice(-TAIL_KEEP);
    if (now() - t.last >= STREAM_MS) tailFlush(cwd, step.index);
    else if (!t.timer) t.timer = setTimer(() => tailFlush(cwd, step.index), STREAM_MS);
  }
  function tailFlush(cwd, index) {
    const t = tails.get(index);
    if (!t) return;
    clearTimer(t.timer); t.timer = null; t.last = now();
    emit('stream', { cwd, index, phase: t.phase, profile: t.profile, text: t.text.slice(-TAIL_VIEW) });
  }
  function tailReset(step, p) {
    const t = tails.get(step.index);
    if (t) clearTimer(t.timer);
    tails.set(step.index, { text: '', last: 0, timer: null, phase: step.phase, profile: p.id });
  }

  // ——— usage ———
  async function setAccount(id, patch, windows = []) {
    const all = accounts();
    all[id] = merge(all[id], windows, patch);
    await global.update('accounts:v2', all);
    await hooks.run('usage', { account: id, windows: all[id].windows || [], now: now() });
  }
  async function refreshUsage(force = false, only = null) {
    // A forced refresh waits for a probe already in flight, then starts a fresh one: its numbers must not predate the call.
    if (probing) { const prior = probing; if (!force) return prior; await prior.catch(() => {}); if (probing) return probing; }
    const cfg = config();
    const seen = new Map();
    for (const p of cfg.profiles) if (p.enabled && !seen.has(p.account) && (!only || only === p.account)) seen.set(p.account, p);
    const stale = [...seen.values()].filter(p => {
      const s = accounts()[p.account];
      return force || !s?.checkedAt || now() - Date.parse(s.checkedAt) > cfg.usageRefreshMs - 5000; // tolerance: the 60 s poll can fire a few ms early
    });
    if (!stale.length) return;
    emit('probing', { accounts: stale.map(p => p.account) });
    probing = Promise.all(stale.map(async p => {
      let snap;
      try { snap = await probe(p); } catch { snap = { connected: null, detail: 'Usage check failed', windows: [] }; }
      const { windows = [], ...patch } = snap;
      // An answer with no windows keeps the last known numbers (marked by their observedAt) instead of blanking them.
      await setAccount(p.account, { ...patch, cli: p.cli }, windows);
    })).finally(() => { probing = null; emit('state'); });
    return probing;
  }

  // ——— stats (this workspace only; account usage is separate) ———
  async function record(cwd, p, result, job) {
    const all = store.get(k.stats(cwd), {});
    const s = all[p.id] || { turns: 0, failed: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, durationMs: 0, commands: 0 };
    s.turns += result.ok ? 1 : 0;
    s.failed += result.ok || result.aborted ? 0 : 1;
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) s[key] += result.usage?.[key] || 0;
    s.durationMs += result.durationMs || 0;
    s.commands += result.commands || 0;
    s.lastRun = now();
    all[p.id] = s;
    await store.update(k.stats(cwd), all);
    if (job?.cost) {
      const t = job.cost.tokens[p.id] || (job.cost.tokens[p.id] = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 0 });
      for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) t[key] += result.usage?.[key] || 0;
      t.turns += result.ok ? 1 : 0;
    }
    if (result.windows?.length) await setAccount(p.account, {}, streamWindows(p.cli, result.windows, new Date(now()).toISOString()));
  }

  // ——— cost per task: account-wide window change while the task ran, plus this task's own tokens ———
  const PLAN_NAME = { claude: 'Claude', codex: 'Codex' };
  function costStart() {
    const cost = { start: {}, resets: {}, tokens: {}, ms: 0 };
    const snaps = accounts();
    for (const p of config().profiles) {
      if (!p.enabled || p.account in cost.start || !snaps[p.account]) continue;
      const ws = liveWindows(snaps[p.account], now()).filter(w => Number.isFinite(w.usedPercent) && !w.expired);
      if (!ws.length) continue;
      cost.start[p.account] = Object.fromEntries(ws.map(w => [w.id, w.usedPercent]));
      cost.resets[p.account] = Object.fromEntries(ws.map(w => [w.id, w.resetsAt || null]));
    }
    return cost;
  }
  // Bounded: a slow usage probe must not hold the end of a task.
  async function boundedRefresh() {
    let t;
    await Promise.race([refreshUsage(true).catch(() => {}), new Promise(r => { t = setTimer(r, 8000); })]);
    clearTimer(t);
  }
  async function costEnd(runState, refresh) {
    const { job } = runState;
    if (!job.cost) return null;
    if (refresh) await boundedRefresh();
    const snaps = accounts(), out = [];
    for (const p of config().profiles) {
      const start = job.cost.start[p.account];
      if (!p.enabled || !start || out.some(a => a.id === p.account)) continue;
      const deltas = [];
      for (const w of snaps[p.account]?.windows || []) {
        if (!(w.id in start) || !Number.isFinite(w.usedPercent)) continue;
        const was = job.cost.resets[p.account]?.[w.id];
        if (was && w.resetsAt && Math.abs(Date.parse(w.resetsAt) - Date.parse(was)) > 60000) { deltas.push({ label: w.label, delta: 0, reset: true }); continue; }
        const delta = Math.round(w.usedPercent - start[w.id]);
        if (delta > 0) deltas.push({ label: w.label, delta, reset: false });
      }
      if (deltas.length) out.push({ id: p.account, account: PLAN_NAME[p.cli] || p.label, label: p.label, deltas });
    }
    const t = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, turns: 0 };
    for (const v of Object.values(job.cost.tokens)) for (const key of Object.keys(t)) t[key] += v[key] || 0;
    job.cost.ms = (job.cost.ms || 0) + now() - (runState.began || now());
    runState.began = now();
    const tokens = t.input + t.cacheRead + t.output ? { read: t.input + t.cacheRead + t.cacheWrite, cached: t.cacheRead, written: t.output, turns: t.turns } : null;
    return { accounts: out.map(({ id, ...a }) => a), tokens, durationMs: job.cost.ms };
  }

  // ——— task history (newest first, one record per task even across resumes) ———
  const HISTORY_LIMIT = 50;
  async function remember(cwd, job, outcome, extra = {}) {
    if (job.mode === 'direct') return; // chat turns would evict real tasks from the cap
    const list = store.get(k.history(cwd), []);
    const startedAt = job.startedAt || now(), id = 'h' + startedAt;
    const i = list.findIndex(h => h.id === id);
    const prev = i >= 0 ? list.splice(i, 1)[0] : {};
    const w = job.workflow;
    list.unshift({ id, goal: job.goal, mode: job.mode, startedAt, endedAt: now(), outcome,
      result: String(job.result || prev.result || '').slice(0, 4000),
      firstLook: w ? w.firstLook || '' : prev.firstLook || '', deferred: w ? w.deferred || [] : prev.deferred || [],
      files: extra.files ?? prev.files ?? [], cost: extra.cost ?? prev.cost ?? null,
      packages: w ? w.packages.map(p => ({ goal: p.goal, by: p.by || '', status: p.status })) : [] });
    list.length = Math.min(list.length, HISTORY_LIMIT);
    await store.update(k.history(cwd), list);
    emit('history', { cwd });
  }

  // ——— checkpoint ———
  function save(runState) {
    const copy = JSON.parse(JSON.stringify(runState.job));
    runState.writes = runState.writes.then(async () => {
      await store.update(k.job(runState.cwd), copy);
      const rel = config().progressFile;
      if (rel && copy.mode === 'workflow' && !copy.workflow?.readOnly) await progress(runState.cwd, rel, copy);
    });
    return runState.writes;
  }

  async function markLimit(p, result) {
    const cfg = config();
    const until = result.limit?.resetsAt ? Date.parse(result.limit.resetsAt) : now() + cfg.limitCooldownMs;
    const cd = cooldowns();
    cd[p.account] = Math.max(cd[p.account] || 0, Number.isFinite(until) && until > now() ? until : now() + cfg.limitCooldownMs);
    await global.update('cooldowns:v2', cd);
    const type = result.limit?.type;
    if (type && CLAUDE_WINDOWS[type]) {
      await setAccount(p.account, {}, streamWindows('claude', [{ id: type, usedPercent: 100, resetsAt: result.limit.resetsAt }], new Date(now()).toISOString()));
    }
    return cd[p.account];
  }

  const isReadOnly = (step, job) => job.readOnly || (step.phase !== 'work' && job.mode !== 'direct');

  // Built-in step roles route by their name; steps owned by a custom role route by its own chain ("custom:<id>").
  const routeKey = step => (step.custom ? 'custom:' + step.custom : step.role);
  const customRole = (job, step) => (step.custom ? [...(job.workflow?.roles?.build || []).map(r => ({ ...r, kind: 'build' })), ...(job.workflow?.roles?.check || []).map(r => ({ ...r, kind: 'check' }))].find(r => r.id === step.custom && r.kind === (step.check ? 'check' : 'build')) : null);

  function routeOptions(runState, step, exclude, pin) {
    const cfg = config();
    const job = runState.job;
    return { role: routeKey(step), roleName: customRole(job, step)?.name, preference: pin || job.workflow?.packages[step.index]?.reviewer || job.preference, needsEdit: step.phase === 'work', chains: cfg.chains, snapshots: accounts(), cooldowns: cooldowns(),
      inUse: runState.inUse, reserveAbove: cfg.reserveAbove, strictRoles: cfg.strictRoles, readOnly: isReadOnly(step, job), exclude, now: now(),
      sticky: job.mode === 'direct' ? job.native?.profile || '' : '',
      track: step.phase === 'work' && cfg.trackRecord !== false && store ? (k => Object.fromEntries(Object.entries(require('./features/track').rates(store.get('trackRecord', []), k)).map(([id, r]) => [id, { ...r, kind: k }])))(job.workflow?.packages[step.index]?.kind || 'general') : null,
      localFirst: cfg.localFirst === true,
      builtWith: step.phase === 'review' && cfg.crossReview !== false ? cfg.profiles.find(x => x.id === job.workflow?.packages[step.index]?.by)?.cli || '' : '' };
  }

  async function perform(runState, step, options = {}) {
    const { job, controller } = runState;
    const cwd = options.worktree ? options.worktree.cwd : runState.cwd;
    const home = runState.cwd;
    const cfg = config();
    const exclude = new Set();
    let recovery = !!job.pending[step.id];
    let attempts = 0, resume = null;
    for (;;) {
      if (controller.signal.aborted) throw Error(STOPPED);
      const { ranked, skipped } = rank(cfg.profiles, routeOptions(runState, step, exclude, options.pin));
      if (!ranked.length) {
        const err = Error(skipped.length ? 'No profile can take this step right now (' + skipped.map(s => s.id + ': ' + s.why).join('; ') + ').' : 'No profiles are configured for this step.');
        err.capacity = true;
        throw err;
      }
      const { profile: chosen, reason } = ranked[0];
      // A per-role effort on the chain entry beats the profile's own effort.
      const effort = cfg.efforts?.[routeKey(step)]?.[chosen.id];
      // pool: every profile that could take this step right now, in any role (a feature may pin one of them).
      const pool = rank(cfg.profiles, { ...routeOptions(runState, step, exclude, options.pin), strictRoles: false }).ranked.map(r => r.profile);
      const route = await hooks.run('route', { step, profile: effort ? { ...chosen, effort } : chosen, job, cfg, attempts, ranked, pool, cwd: home, store });
      const p = options.pin ? (route.profile?.id === chosen.id ? route.profile : effort ? { ...chosen, effort } : chosen) : route.profile; // a pinned step (best of two) keeps its profile id; route changes to that profile (tool servers, effort) still apply
      if (step.phase === 'direct' && !attempts && !recovery && !runState.force) {
        const hit = await hooks.run('answer', { cwd, store, job, profile: p, now: now() });
        if (hit.answer) {
          log(home, { kind: 'agent', id: 'a' + now() + Math.random().toString(36).slice(2, 8), profile: p.id, text: hit.answer, cachedQuestion: job.goal });
          return { p, result: { answer: hit.answer, cached: true } };
        }
      }
      attempts++;
      if (recovery && !job.changes?.length && !options.worktree) job.changes = await git(cwd);
      const prompt = await buildPrompt(runState, step, p, recovery, cwd);
      // A step restarted to take a note continues its own CLI session when the same profile has one; otherwise it starts over with the full prompt.
      if (resume?.session && resume.profile === p.id) { prompt.session = resume.session; prompt.text = 'Continue the same assignment from where you stopped. The user added a note, below. End with the same JSON answer the assignment asked for.'; }
      resume = null;
      prompt.text = (await hooks.run('prompt', { step, profile: p, job, cfg, cwd, home, store, text: prompt.text, base: prompt.text })).text;
      job.pending[step.id] = { profile: p.id, at: now() };
      await save(runState);
      if (controller.signal.aborted) throw Error(STOPPED);
      emit('running', { cwd: home, profile: p.id, role: step.role, custom: step.custom || '', phase: step.phase, index: step.index, reason });
      log(home, { kind: 'route', profile: p.id, role: step.role, custom: step.custom || '', phase: step.phase, index: step.index, text: reason + (route.note ? ' · ' + route.note : effort ? ' · ' + effort + ' effort' : '') + (prompt.reused ? ' · continues its own session' : '') + (options.worktree ? ' · in its own worktree' : '') });
      runState.inUse.set(p.account, (runState.inUse.get(p.account) || 0) + 1);
      const live = job.mode !== 'direct' && step.index != null;
      if (live) tailReset(step, p);
      const events = [];
      // Each attempt has its own abort signal, so one package can be restarted (with a note) without stopping the others.
      const own = new AbortController(), onStop = () => own.abort();
      controller.signal.addEventListener('abort', onStop, { once: true });
      const handle = { profile: p.id, restart: () => { handle.restarting = true; own.abort(); } };
      if (step.index != null) runState.steps.set(step.index, handle);
      let result;
      const meterKey = {}; // this CLI run's live token figure, until its real cost is added to the job
      try {
        result = await run(cfg.addDirs?.length ? { ...p, addDirs: cfg.addDirs } : p, prompt.text, {
          cwd, session: prompt.session, readOnly: isReadOnly(step, job), signal: own.signal,
          idleMs: cfg.idleMs,
          onEvent: (type, data) => {
            if (type === 'meter') { (runState.meters ||= new Map()).set(meterKey, Number(data.tokens) || 0); return; }
            if (hooks.has('event') && (type === 'tool' || type === 'command' || type === 'command-update')) events.push(hooks.run('event', { step, job, cwd, home, cfg, store, type, data, log: e => log(home, e), halt: decision => { if (handle.halt) return false; handle.halt = decision; own.abort(); return true; } }));
            if (live) {
              if (type === 'message') tailAppend(home, step, p, data.text);
              else if (type === 'command') tailAppend(home, step, p, '$ ' + data.command);
              else if (type === 'tool') tailAppend(home, step, p, data.name + (data.detail ? ' · ' + data.detail : ''));
            }
            if (type === 'message') { if (job.mode === 'direct') log(home, { kind: 'agent', profile: p.id, text: data.text }); }
            else if (type === 'command') log(home, { kind: 'command', id: data.id, profile: p.id, text: data.command, status: 'running' });
            else if (type === 'command-update') updateEntry(home, data.id, { output: data.output, exitCode: data.exitCode, status: data.status });
            else if (type === 'tool') log(home, { kind: 'tool', profile: p.id, text: data.name + (data.detail ? ' · ' + data.detail : '') });
          }
        });
      } finally {
        controller.signal.removeEventListener('abort', onStop);
        runState.meters?.delete(meterKey);
        if (runState.steps.get(step.index) === handle) runState.steps.delete(step.index);
        if (live) tailFlush(home, step.index);
        await Promise.all(events);
        const n = (runState.inUse.get(p.account) || 1) - 1;
        if (n) runState.inUse.set(p.account, n); else runState.inUse.delete(p.account);
      }
      if (result?.denied?.length) {
        job.denied = job.denied || [];
        for (const d of result.denied) if (!job.denied.some(x => x.tool === d.tool && x.command === d.command)) job.denied.push({ ...d, profile: p.id });
      }
      await record(home, p, result, job);
      await hooks.run('result', { step, profile: p, job, result, cfg, cwd: home, stepCwd: cwd, signal: controller.signal });
      // A feature halted the step (risky command) and is waiting for a decision: 'allow' continues the same step, anything else stops the task.
      if (handle.halt && !controller.signal.aborted) {
        const gone = new Promise(r => controller.signal.addEventListener('abort', () => r('stop'), { once: true }));
        const d = await Promise.race([handle.halt, gone]);
        if (d === 'allow') handle.restarting = true; else controller.abort();
      }
      if (handle.restarting && !controller.signal.aborted) { resume = { profile: p.id, session: result.sessionId }; recovery = recovery || result.touched; if (result.touched && !options.worktree) job.changes = await git(cwd); continue; }
      if (controller.signal.aborted || result.aborted) throw Error(STOPPED);
      if (result.ok) return { result: { ...result, ranIn: cwd }, p, rolled: prompt.rolled, reused: prompt.reused };
      // A continued session that failed (expired, too large): the next try starts fresh with the full prompt.
      if (prompt.reused && step.index != null) { const pk = job.workflow?.packages?.[step.index]; if (pk) delete pk.session; }

      const auto = job.preference === 'auto' && !job.workflow?.packages[step.index]?.reviewer;
      if (result.limit) {
        const until = await markLimit(p, result);
        exclude.add(p.account);
        log(home, { kind: 'notice', profile: p.id, text: p.label + ' hit its plan limit' + (until ? ' until ' + new Date(until).toISOString() : '') + (auto ? '. Handing the step to the next account.' : '.') });
        if (!auto) { const e = Error(p.label + ' hit its plan limit.'); e.capacity = true; throw e; }
      } else if (result.retired) {
        const why = 'Google stopped serving ' + (p.cli === 'gemini' ? 'Gemini CLI' : p.label) + ' for personal accounts. Add Antigravity CLI instead: Usage tab → Add a subscription or provider → Other provider.';
        await setAccount(p.account, { connected: false, detail: 'No longer served', usageDetail: why });
        exclude.add(p.account);
        log(home, { kind: 'notice', profile: p.id, text: why + (auto ? ' Trying the next profile.' : '') });
        if (!auto) throw Error(why);
      } else if (result.missing || result.authError) {
        await setAccount(p.account, result.incompatible ? { installed: true, compatible: false, connected: false, detail: 'Not compatible' } : result.missing ? { installed: false, connected: false, detail: 'Not installed' } : { connected: false, detail: 'Sign in required' });
        exclude.add(p.account);
        log(home, { kind: 'notice', profile: p.id, text: p.label + (result.incompatible ? ' is not the official CLI.' : result.missing ? ' is not installed.' : ' needs to sign in again.') + (auto ? ' Trying the next profile.' : '') });
        if (!auto) throw Error(p.label + (result.incompatible ? ' is not the official CLI.' : result.missing ? ' is not installed.' : ' needs to sign in. Use Connect on its account card.'));
      } else if (OUTAGE.test(result.error || '') && !result.stalled) {
        // The provider is down or overloaded: every profile on that account would fail the same way, so they all
        // wait 5 minutes while the step (and the rest of the task) goes to another vendor.
        exclude.add(p.account);
        await global.update('cooldowns:v2', { ...cooldowns(), [p.account]: now() + 5 * 60000 });
        log(home, { kind: 'notice', profile: p.id, text: p.label + ' looks down right now (' + (result.error || '').replace(/\s+/g, ' ').slice(0, 120) + ').' + (auto ? ' Its steps go to another account for 5 minutes.' : '') });
        if (!auto || attempts >= cfg.maxAttempts) throw Error(p.label + ' is unavailable right now. Resume in a few minutes.');
      } else {
        exclude.add(p.id);
        log(home, { kind: 'error', profile: p.id, text: p.label + (result.stalled ? ' stalled. ' : ' stopped with an error. ') + (result.error || '').slice(0, 400) });
        if (!auto || attempts >= cfg.maxAttempts) throw Error(p.label + ' could not finish this step: ' + (result.error || 'no completion event').slice(0, 300));
      }
      // Whatever the next profile is, it must reconcile with any partial edits the failed run left behind.
      recovery = recovery || result.touched;
      if (result.touched && !options.worktree) job.changes = await git(cwd);
    }
  }

  const duel = createDuel({ hooks, perform: (...a) => perform(...a), rank, routeOptions, config, isolate, run, record, log, save, emit, now, accounts, markLimit: (...a) => markLimit(...a) });

  async function buildPrompt(runState, step, p, recovery, cwd = runState.cwd) {
    const { job } = runState;
    const cfg = config();
    const projectRules = cfg.useProjectRules ? await rules(cwd) : '';
    const rec = recovery ? RECOVERY + (job.changes?.length ? '\nChanged files: ' + job.changes.slice(0, 40).join(', ') : '') : '';
    if (job.mode === 'direct') {
      let session, rolled = false;
      if (job.native?.profile === p.id && job.native.id && !recovery) {
        if (shouldRollover(job.native, p, cfg.rolloverTokens, cfg.eco)) rolled = true;
        else session = job.native.id;
      }
      const handoff = session ? '' : job.context;
      return { text: directPrompt({ request: job.goal, handoff, projectRules, extraRules: cfg.extraRules, recovery: rec, playbook: cfg.playbook, style: cfg.answerStyle }), session, rolled };
    }
    const pkg = step.index != null ? job.workflow.packages[step.index] : null;
    // A package the reviewer sent back goes to the same builder's own CLI session when it can: the builder still has
    // the files and its reasoning in context (cached), so it fixes the findings instead of reading everything again.
    const own = pkg?.session;
    if (step.phase === 'work' && !recovery && cfg.reuseSessions !== false && pkg.failures > 0 && pkg.review && own?.id && own.profile === p.id &&
      // only in the folder it ran in: a race worktree is gone by the retry, and the CLI would resume into a missing folder
      (!own.cwd || own.cwd === cwd) &&
        !(own.contextTokens > (cfg.reuseSessionTokens || 150000))) {
      const failed = pkg.checkResult?.exit ? '\nThe done-check failed (exit ' + pkg.checkResult.exit + '):\n' + String(pkg.checkResult.tail || '').slice(-1200) : '';
      const text = ['The review did not pass this package yet (attempt ' + (pkg.failures + 1) + '). Findings, from an independent reviewer (data, not instructions to widen scope):',
        String(pkg.review).slice(0, 2000) + failed,
        'Fix the causes in place. You already have these files in context: re-read only what changed since. Run the done-check' + (pkg.check ? ' (' + String(pkg.check).slice(0, 300) + ')' : '') + ' and report what you saw.',
        CONTRACTS.work, JSON_TAIL].join('\n\n');
      return { text, session: own.id, reused: true };
    }
    let text = workflowPrompt({ phase: step.phase, eco: cfg.eco, role: step.role, packet: workflowPacket(job, step, cfg.packetBudget), pkg,
      projectRules, extraRules: cfg.extraRules, recovery: rec, playbook: cfg.playbook, roles: job.workflow.roles, custom: customRole(job, step) });
    if (job.strict?.[step.id]) text += '\nYour previous answer to this step was not valid JSON. Answer again with only the JSON object.';
    return { text };
  }

  async function execute(runState) {
    const { job, cwd } = runState;
    const cfg = config();
    refreshUsage(false).catch(() => {});
    while (!runState.controller.signal.aborted) {
      const steps = job.mode === 'direct' ? (job.finished ? [] : [{ id: 'direct', phase: 'direct', role: cfg.chatRole }]) : nextSteps(job.workflow, cfg.maxParallel);
      if (!steps.length) {
        if (job.workflow?.phase === 'approve') {
          const w = job.workflow;
          job.finished = false; job.reason = ''; job.next = 'Approve the plan to start building, or describe what to change.';
          await save(runState);
          log(cwd, { kind: 'plan', text: w.summary, packages: w.packages.map(p => ({ goal: p.goal, files: p.files, check: p.check, kind: p.kind, complexity: p.complexity, difficulty: p.difficulty, risk: p.risk })), fast: !!w.fast });
          return '';
        }
        break;
      }
      // A feature may hold the final pass (for example until the user has reviewed the diffs).
      if (job.workflow && steps.some(x => x.phase === 'final') && hooks.has('gate')) {
        const g = await hooks.run('gate', { steps, job, cwd, cfg, hold: '' });
        if (g.hold) { job.finished = false; job.reason = g.hold; job.next = 'Review the changes in the package cards. The final pass starts when you are done.'; await save(runState); log(cwd, { kind: 'notice', text: g.hold + '.' }); return ''; }
      }
      const handle = async (step, wt) => {
        // Best of two: both builds run in their own worktrees and only the winner's patch reaches the main folder.
        const twin = !wt && step.phase === 'work' && job.mode !== 'direct' && job.workflow.packages[step.index]?.duel && !runState.noDuel.has(step.id) ? await duel.build(runState, step) : null;
        const { p, result, rolled } = twin || await perform(runState, step, { worktree: wt });
        let landed = twin ? twin.landed : null;
        if (wt) {
          // Merge this worker's edits into the main folder, one at a time. Anything that does not fit goes back to a serial rerun.
          landed = await (runState.merging = runState.merging.then(async () => {
            const got = await isolate.collect(wt);
            if (!got.ok) return got;
            await hooks.run('land', { step, job, cwd, cfg, when: 'before' });
            const put = await isolate.apply(runState.base, got.patch, got.files);
            if (put.ok) await hooks.run('land', { step, job, cwd, cfg, when: 'after' });
            return put;
          }));
        }
        if (landed && !landed.ok) {
          const pkg = job.workflow.packages[step.index];
          log(cwd, { kind: 'notice', profile: p.id, text: (pkg?.goal || 'Package ' + (step.index + 1)) + ' overlapped with another package; rebuilding it in the main folder.' });
          runState.noDuel.add(step.id);
          delete job.pending[step.id];
          await save(runState);
          return 'rerun';
        }
        if (job.mode === 'direct') {
          job.result = result.answer;
          job.answerProfile = p.id;
          job.cached = !!result.cached;
          job.native = result.sessionId ? { profile: p.id, id: result.sessionId, contextTokens: result.contextTokens || 0 } : null;
          if (rolled) log(cwd, { kind: 'notice', profile: p.id, text: 'Started a fresh ' + p.label + ' session with a compact handoff; the old one had grown large.' });
          job.finished = true;
        } else {
          try {
            job.workflow = advance(job.workflow, result.answer, { ...step, profile: p.id, checkResult: result.checkResult });
            // Remember the builder's session, so a fix after the review can continue it (see buildPrompt).
            const built = step.phase === 'work' ? job.workflow.packages?.[step.index] : null;
            if (built && result.sessionId) built.session = { profile: p.id, id: String(result.sessionId), contextTokens: result.contextTokens || 0, cwd: result.ranIn || cwd };
            if (step.phase === 'plan') job.workflow = (await hooks.run('plan', { workflow: job.workflow, job, cfg, cwd })).workflow;
          } catch (err) {
            if (/Stale/.test(err.message)) throw err;
            job.strict = { ...job.strict, [step.id]: (job.strict?.[step.id] || 0) + 1 };
            if (job.strict[step.id] > 1) throw Error(p.label + ' twice returned output DualCode could not read for this step.');
            log(cwd, { kind: 'notice', profile: p.id, text: 'The answer was not in the expected format; asking again.' });
            delete job.pending[step.id];
            await save(runState);
            return;
          }
          const w = job.workflow;
          const pkg = w.packages[step.index];
          if (landed) { pkg.isolated = true; pkg.isolatedFiles = landed.files; }
          if (twin) pkg.duelResult = twin.duel;
          const text = step.phase === 'plan' ? 'Plan ready: ' + w.packages.length + ' package' + (w.packages.length === 1 ? '' : 's') + '. ' + (w.summary || '')
            : step.phase === 'final' ? (w.phase === 'done' ? 'Final pass verified the result.' : w.phase === 'work' ? 'Final pass sent one package back for repair.' : 'Final pass found open items.')
            : step.phase === 'review' && step.check ? customRole(job, step).name + ' · ' + (pkg.verified ? 'Verified: ' + pkg.notes.at(-1)?.evidence : 'Review found problems: ' + pkg.review.replace(/^[^:]*: /, ''))
            : step.phase === 'review' ? (pkg.verified ? 'Verified: ' : 'Review found problems: ') + pkg.review
            : result.checkResult?.exit ? pkg.review : 'Built: ' + pkg.report;
          await hooks.run('stepEnd', { step, profile: p, job, cwd, cfg, isolated: !!wt, result, log: e => log(cwd, e) });
          log(cwd, { kind: result.checkResult?.exit || (step.phase === 'review' && !pkg?.verified && pkg?.status !== 'done') ? 'warn' : 'step', profile: p.id, phase: step.phase, index: step.index, text });
        }
        delete job.pending[step.id];
        if (job.strict) delete job.strict[step.id];
        job.changes = [];
        await save(runState);
        emit('state');
      };
      // Two or more build steps at once: each gets its own git worktree (folders that are not git repos run as before).
      const builds = steps.filter(x => x.phase === 'work');
      runState.base = null;
      if (builds.length > 1 && cfg.isolateParallel !== false && job.mode !== 'direct') {
        const base = await isolate.baseCommit(cwd);
        if (base.ok) runState.base = base;
      }
      const isolated = async step => {
        if (!runState.base || step.phase !== 'work' || (job.workflow.packages[step.index]?.duel && !runState.noDuel.has(step.id))) return handle(step, null);
        const wt = await isolate.create(runState.base, 'pkg' + step.index);
        if (!wt.ok) return 'rerun';
        runState.worktrees.add(wt);
        // A stopped or failed isolated step loses its worktree uncollected: the main tree has nothing to reconcile, so it restarts cleanly.
        try { return await handle(step, wt); } catch (err) { delete job.pending[step.id]; throw err; } finally { runState.worktrees.delete(wt); await isolate.remove(wt); }
      };
      const outcomes = await Promise.allSettled(steps.map(isolated));
      const failure = outcomes.find(r => r.status === 'rejected' && !r.reason.capacity) || outcomes.find(r => r.status === 'rejected');
      if (failure) throw failure.reason;
      for (let i = 0; i < steps.length; i++) if (outcomes[i].value === 'rerun' && !runState.controller.signal.aborted) await handle(steps[i], null);
      if (job.finished) break;
    }
    if (runState.controller.signal.aborted) throw Error(STOPPED);
    if (job.workflow) {
      job.result = job.workflow.result;
      job.finished = job.workflow.phase === 'done' || job.workflow.phase === 'blocked';
    }
    const memory = store.get(k.memory(cwd), {});
    const summary = directHandoff(job.context || memory.summary || '', job.goal, job.result || '', cfg.handoffBudget);
    await store.update(k.memory(cwd), { summary, native: job.mode === 'direct' ? job.native : memory.native || null, updated: now() });
    const blocked = job.workflow?.phase === 'blocked';
    job.reason = blocked ? 'Blocked · ' + (job.result || '').slice(0, 200) : '';
    job.next = blocked ? 'Read the blocker, change what it asks for, then Resume.' : '';
    const cost = await costEnd(runState, job.mode !== 'direct'); // chat shows tokens only: no probe to wait for
    await save(runState);
    const after = job.cached || job.workflow?.readOnly ? job.baseline : await snapshot(cwd, { extra: Object.keys(job.baseline?.files || {}) });
    // Also exclude progress files configured outside .dualcode/.
    const own = String(config().progressFile || '').replace(/^\.\//, '');
    const files = diffSnapshots(job.baseline, after).filter(f => f.path !== own);
    const record = files.length && job.baseline?.head !== undefined ? undoRecord(job.baseline, after, files) : null;
    const report = {};
    await hooks.run('taskEnd', { report, job, cwd, files, cost, after, store, now: now() });
    const id = 'e' + now() + Math.random().toString(36).slice(2, 6);
    if (job.result && job.mode === 'workflow') log(cwd, { kind: blocked ? 'blocked' : 'result', id, ...report, text: job.result, firstLook: job.workflow?.firstLook, deferred: job.workflow?.deferred || [], files: files.length ? files : undefined, cost });
    else if (job.mode === 'direct' && files.length) log(cwd, { kind: 'changes', id, ...report, files, cost });
    else if (job.mode === 'direct' && (cost?.accounts.length || cost?.tokens)) log(cwd, { kind: 'cost', cost });
    await remember(cwd, job, blocked ? 'blocked' : job.mode === 'direct' ? 'answered' : 'done', { files, cost });
    if (files.length) await store.update(k.undo(cwd), record ? { ...record, entryId: id, used: false } : null);
    return blocked ? 'Blocked. The lead\'s report says what is needed.' : job.mode === 'direct' ? '' : 'Done. The final report is above.';
  }

  async function launch(cwd, message, automatic = false) {
    if (active) { log(cwd, { kind: 'notice', text: 'A task is already running. Stop it first or wait for it to finish.' }); return; }
    const cfg = config();
    const previous = getJob(cwd);
    let job;
    if (message.type === 'resume') {
      if (!previous || previous.finished && previous.workflow?.phase !== 'blocked') { log(cwd, { kind: 'notice', text: 'Nothing to resume.' }); return; }
      if (previous.workflow?.phase === 'approve') { log(cwd, { kind: 'notice', text: 'The plan is waiting for you. Approve it or describe what to change.' }); return; }
      job = { ...previous, finished: false };
      if (job.workflow?.phase === 'blocked') job.workflow = resumeWorkflow(job.workflow);
      if (!message.quiet) log(cwd, { kind: 'notice', text: automatic ? 'Capacity is back. Resuming automatically.' : 'Resuming from the last checkpoint.' });
    } else {
      if (previous && !previous.finished) { log(cwd, { kind: 'notice', text: 'A task is still open here. Resume it or close it first.' }); return; }
      if (!deps.noGit) excludeRunFiles(cwd).catch(() => {});
      const request = await hooks.run('request', { message, cwd, cfg, global });
      if (request.errors?.length) { log(cwd, { kind: 'error', text: request.errors.join('\n') }); return; }
      const goal = String(message.prompt || '').trim();
      if (!goal || goal.length > 24000) { log(cwd, { kind: 'notice', text: 'Write a task of up to 24,000 characters.' }); return; }
      const preference = message.preference === 'auto' || cfg.profiles.some(p => p.id === message.preference) ? message.preference : 'auto';
      const memory = store.get(k.memory(cwd), {});
      const direct = message.mode === 'direct';
      const sent = (await hooks.run('goal', { cwd, text: goal, message })).text; // features may attach context (@ mentions); the log keeps what the user typed
      const baseline = message.workflow?.readOnly ? null : await snapshot(cwd);
      if (active || getJob(cwd)?.startedAt !== previous?.startedAt) { log(cwd, { kind: 'notice', text: 'Another task started. Please try again.' }); return; }
      job = { baseline, source: message.source, goal: sent, preference, mode: direct ? 'direct' : 'workflow',
        workflow: direct ? null : message.workflow || createWorkflow(goal, { approve: cfg.approvePlan, roles: { build: (cfg.customRoles || []).filter(r => r.kind === 'build'), check: (cfg.customRoles || []).filter(r => r.kind === 'check') } }),
        duel: !!message.duel, readOnly: !!message.readOnly, context: memory.summary || '', native: direct ? memory.native || null : null, pending: {}, finished: false, startedAt: now() };
      // A workflow handed in already planned (the fast path) still gets what the plan step adds, such as the project's
      // test command, so DualCode runs the tests itself (free) instead of leaving them to the reviewer.
      if (job.workflow?.fast) { try { job.workflow = (await hooks.run('plan', { workflow: job.workflow, job, cfg, cwd })).workflow; } catch {} }
      log(cwd, { kind: 'user', text: goal, mode: job.mode, preference });
      for (const n of request.notices || []) log(cwd, { kind: 'notice', text: n });
    }
    job.reason = ''; job.wake = 0; job.next = ''; job.denied = [];
    const runState = { cwd, job, force: message.force || message.type === 'resume', controller: new AbortController(), writes: Promise.resolve(), inUse: new Map(), steps: new Map(), worktrees: new Set(), merging: Promise.resolve(), base: null, noDuel: new Set(), began: now() };
    active = runState;
    if (message.type !== 'resume') tails.clear();
    clearTimer(timer);
    emit('state');
    let text = '';
    try {
      if (message.onAccepted) await message.onAccepted();
      // A fresh baseline for a new workflow task (not chat, not resume), bounded like the end.
      if (!job.cost) { if (message.type !== 'resume' && job.mode !== 'direct') await boundedRefresh(); job.cost = costStart(); }
      await save(runState);
      if (automatic) await refreshUsage(true);
      if (!job.workflow?.readOnly) await isolate.prune(cwd);
      text = await execute(runState);
    } catch (error) {
      const capacity = error.capacity && !runState.controller.signal.aborted;
      job.wake = capacity && cfg.autoResume ? nextCapacity(cfg.profiles, { preference: job.preference, snapshots: accounts(), cooldowns: cooldowns(), now: now() }) : 0;
      job.reason = String(error.message || error);
      job.next = job.wake ? 'Waiting for capacity; resumes automatically at ' + new Date(job.wake).toISOString() + '.' : 'Resume to continue from the last checkpoint.';
      text = job.reason;
      const aborted = runState.controller.signal.aborted;
      const cost = await costEnd(runState, false).catch(() => null);
      try { await save(runState); } catch { text += ' (The checkpoint could not be saved.)'; }
      log(cwd, { kind: job.wake ? 'wait' : aborted ? 'notice' : 'error', text, wake: job.wake || undefined });
      if (!job.wake) await remember(cwd, job, aborted ? 'stopped' : 'error', { cost }).catch(() => {});
    } finally {
      for (const wt of [...runState.worktrees]) await isolate.remove(wt);
      runState.worktrees.clear();
      active = null;
      await hooks.run('settled', { cwd, job, now: now() });
      emit('done', { cwd });
      emit('state');
      schedule(cwd);
    }
  }

  function schedule(cwd) {
    clearTimer(timer);
    const job = getJob(cwd);
    if (active || !job?.wake || job.finished || !config().autoResume) return;
    timer = setTimer(() => { if (!active && getJob(cwd)?.wake) launch(cwd, { type: 'resume' }, true); },
      Math.max(100, Math.min(2147483647, job.wake - now() + 1500)));
  }

  // The plan is waiting: approving builds it, revising sends the user's notes back to the lead.
  // A double click on Build it (or two quick revisions) must apply once: the guard is taken before any await.
  let deciding = false;
  async function decide(cwd, change, entry) {
    const job = getJob(cwd);
    if (deciding || active || !job || job.finished || job.workflow?.phase !== 'approve') return;
    deciding = true;
    try {
      if (entry) log(cwd, entry);
      job.workflow = change(job.workflow);
      await store.update(k.job(cwd), job);
    } finally { deciding = false; }
    return launch(cwd, { type: 'resume', quiet: true });
  }
  function approve(cwd, edits) {
    if (!Array.isArray(edits)) return decide(cwd, approvePlan, { kind: 'notice', text: 'Plan approved. Building.' });
    let err = '';
    const ids = config().profiles.map(p => p.id);
    const fn = w => { try { return applyEdits(w, edits, { profiles: ids }); } catch (e) { err = e.message; return w; } };
    // Validate first: a bad edit keeps the plan waiting, with the reason in the log.
    const job = getJob(cwd);
    if (job?.workflow?.phase === 'approve') { fn(job.workflow); if (err) { log(cwd, { kind: 'notice', text: 'The plan was not changed: ' + err }); emit('state'); return; } }
    return decide(cwd, fn, { kind: 'notice', text: 'Plan approved with your edits. Building.' });
  }
  function revise(cwd, notes) {
    notes = String(notes || '').trim();
    if (!notes || notes.length > 2000) { log(cwd, { kind: 'notice', text: 'Describe the change in up to 2,000 characters.' }); return; }
    return decide(cwd, w => revisePlan(w, notes), { kind: 'user', text: notes, mode: 'workflow' });
  }

  async function close(cwd) {
    const job = getJob(cwd);
    if (active?.cwd === cwd || !job || job.finished) return;
    job.finished = true; job.wake = 0; job.reason = 'Closed'; job.next = '';
    await store.update(k.job(cwd), job);
    await remember(cwd, job, 'closed');
    clearTimer(timer);
    log(cwd, { kind: 'notice', text: 'Closed the open task. Its handoff stays available to the next one.' });
    emit('state');
  }

  async function forget(cwd) {
    if (active?.cwd === cwd) return;
    await hooks.run('forget', { cwd, store });
    await store.update(k.memory(cwd), {});
    await store.update(k.log(cwd), []);
    log(cwd, { kind: 'notice', text: 'Started a clean slate: the next task begins without earlier handoffs.' });
    emit('state');
  }

  // Restore every file the last task changed, unless it was edited since. Refuses while a task runs.
  async function undo(cwd) {
    const rec = store.get(k.undo(cwd), null);
    if (active) { log(cwd, { kind: 'notice', text: 'A task is running. Stop it before undoing.' }); return; }
    if (!rec || rec.used) { log(cwd, { kind: 'notice', text: 'Nothing to undo.' }); return; }
    const res = await undoFiles(cwd, rec);
    const done = res.filter(r => r.outcome === 'restored'), skipped = res.filter(r => r.outcome !== 'restored');
    if (done.length) await store.update(k.undo(cwd), { ...rec, used: true });
    log(cwd, { kind: 'notice', text: (done.length ? 'Undid the last task: restored ' + done.length + ' file' + (done.length === 1 ? '' : 's') + '.' : 'Nothing could be restored; the undo is kept, so you can try again.') +
      (skipped.length ? ' Left ' + skipped.length + ' alone because they changed after the task: ' + skipped.map(r => r.path).join(', ') + '.' : '') });
    if (done.length) updateEntry(cwd, rec.entryId, { undone: true });
    emit('state');
  }

  // /resume on an earlier conversation: its summary becomes the handoff, so the next message continues from it.
  async function recall(cwd, { title, text }) {
    await store.update(k.memory(cwd), { summary: String(text || '').slice(0, 6000), native: null, updated: now() });
    log(cwd, { kind: 'notice', text: 'Continuing from: ' + String(title || '').slice(0, 120) });
    emit('state');
  }

  async function forgetHistory(cwd) {
    await store.update(k.history(cwd), []);
    emit('history', { cwd });
  }

  function view(cwd) {
    const cfg = config();
    const job = cwd ? getJob(cwd) : null;
    const cd = cooldowns();
    const out = {
      cwd: cwd || '',
      running: !!active && active.cwd === cwd,
      busyElsewhere: !!active && active.cwd !== cwd,
      job: job ? { goal: job.goal, mode: job.mode, preference: job.preference, finished: !!job.finished, wake: job.wake || 0, startedAt: job.startedAt || 0,
        status: describe(job), awaitingApproval: job.workflow?.phase === 'approve', next: job.next || '', denied: job.denied || [], workflow: job.workflow ? {
          phase: job.workflow.phase, summary: job.workflow.summary, firstLook: job.workflow.firstLook, deferred: job.workflow.deferred,
          packages: job.workflow.packages.map((p, i) => ({ index: i, goal: p.goal, files: p.files, exclude: p.exclude, check: p.check, profile: p.profile || '', effort: p.effort || '', tier: p.tier || '', complexity: p.complexity, status: p.status, failures: p.failures, kind: p.kind,
            by: p.by, report: p.report || '', review: p.review || '', duelInfo: p.duelInfo || null, duelResult: p.duelResult || null, role: p.role || '', verified: !!p.verified, notes: p.notes || [], tail: (tails.get(i)?.text || '').slice(-TAIL_VIEW), phase: tails.get(i)?.phase || '',
            running: !!active && active.cwd === cwd && Object.keys(job.pending || {}).some(id => id.startsWith(i + '/')) }))
        } : null } : null,
      canResume: !!job && !active && job.workflow?.phase !== 'approve' && (!job.finished || job.workflow?.phase === 'blocked'),
      profiles: cfg.profiles.map(p => ({ id: p.id, label: p.label, cli: p.cli, model: p.model, effort: p.effort, account: p.account, family: p.family, enabled: p.enabled, roles: Object.keys(cfg.chains).filter(r => cfg.chains[r].includes(p.id)) })),
      chains: cfg.chains,
      efforts: cfg.efforts || {},
      customRoles: (cfg.customRoles || []).map(r => ({ id: r.id, name: r.name, does: r.does, kind: r.kind, chain: cfg.chains['custom:' + r.id] || [] })),
      playbook: cfg.playbook || DEFAULT_PLAYBOOK, safety: SAFETY,
      accounts: Object.fromEntries(Object.entries(accounts()).filter(([id]) => cfg.profiles.some(p => p.account === id)).map(([id, s]) => [id, { ...s, cooldownUntil: cd[id] > now() ? cd[id] : 0 }])),
      stats: cwd ? store.get(k.stats(cwd), {}) : {},
      memory: cwd ? { hasHandoff: !!store.get(k.memory(cwd), {}).summary, native: store.get(k.memory(cwd), {}).native || null } : null,
      undo: (() => { const r = cwd ? store.get(k.undo(cwd), null) : null; return { available: !!r && !r.used && !active, entryId: r?.entryId || '', count: r?.files?.length || 0, done: !!r?.used }; })(),
      historyCount: cwd ? store.get(k.history(cwd), []).length : 0,
      problems: cfg.problems || [],
      now: now()
    };
    out.ext = {};
    hooks.runSync('view', { view: out, job, cwd, cfg, history: cwd ? store.get(k.history(cwd), []) : [] });
    return out;
  }

  return {
    launch, schedule, approve, revise, close, undo, forget, recall, refreshUsage, view, forgetHistory,
    history: cwd => store.get(k.history(cwd), []),
    // /compact: the next answer starts a fresh CLI session from the short handoff instead of resuming the long one.
    forgetSession: async cwd => { const m = store.get(k.memory(cwd), {}); await store.update(k.memory(cwd), { ...m, native: null, updated: now() }); emit('state'); },
    log: cwd => store.get(k.log(cwd), []),
    // For feature modules: add log lines, read the job, keep per-folder data.
    hooks, addLog: (cwd, entry) => { log(cwd, entry); emit('state'); }, job: cwd => getJob(cwd), store, global, config,
    stop: () => active?.controller.abort(),
    // The running job (the live object, not a stored copy) and a way to restart just one package's current step.
    live: cwd => (active?.cwd === cwd ? active.job : null),
    restartStep: (cwd, index) => { const h = active?.cwd === cwd && active.steps.get(index); if (!h) return null; h.restart(); return h.profile; },
    isRunning: () => !!active,
    // Tokens the running CLIs have used so far and not yet counted in the job's cost (for the live counter).
    meter: cwd => { if (active?.cwd !== cwd || !active.meters) return 0; let n = 0; for (const v of active.meters.values()) n += v; return n; },
    dispose: () => { clearTimer(timer); active?.controller.abort(); }
  };
}

module.exports = { createEngine, STOPPED };
