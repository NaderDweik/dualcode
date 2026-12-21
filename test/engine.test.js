'use strict';
// The full orchestration loop with an in-memory store and scripted model runs (no CLIs, no accounts).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine } = require('../src/engine');
const { profiles, roleChains } = require('../src/profiles');
const { RECOVERY } = require('../src/playbook');

function memoryStore() {
  const m = new Map();
  return { get: (k, d) => (m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : d), update: async (k, v) => { m.set(k, JSON.parse(JSON.stringify(v))); }, m };
}

const LIST = profiles([
  { id: 'opus', cli: 'claude', model: 'opus', roles: ['lead'] },
  { id: 'sonnet', cli: 'claude', model: 'sonnet', roles: ['supervisor', 'reviewer'] },
  { id: 'codex', cli: 'codex', roles: ['worker', 'reviewer', 'lead'] },
  { id: 'gemini', cli: 'gemini', roles: ['worker'] }
]);

const PLAN = { summary: 'Two packages.', packages: [
  { goal: 'Parser', files: 'src/p.js', exclude: '-', check: 'npm test' },
  { goal: 'Panel', files: 'media/', exclude: '-', check: 'screenshot', kind: 'visual' }] };

function ok(answer, extra = {}) { return { ok: true, answer: typeof answer === 'string' ? answer : JSON.stringify(answer), usage: { input: 100, output: 50, cacheRead: 400, cacheWrite: 0 }, commands: 0, durationMs: 5, windows: [], touched: false, ...extra }; }

// Answers by phase, read from the prompt the engine built.
function scripted(overrides = {}) {
  const calls = [];
  const run = async (p, prompt, opts) => {
    const phase = /Assignment: PLAN/.test(prompt) ? 'plan' : /Assignment: BUILD/.test(prompt) ? 'work' : /Assignment: REVIEW/.test(prompt) ? 'review' : /Assignment: FINAL/.test(prompt) ? 'final' : 'direct';
    calls.push({ profile: p.id, phase, prompt, session: opts.session, readOnly: opts.readOnly });
    const o = overrides[phase]?.(calls.filter(c => c.phase === phase).length, p, opts);
    if (o) return o;
    if (phase === 'plan') return ok(PLAN);
    if (phase === 'work') return ok({ report: 'Done; check passes.' }, { touched: true });
    if (phase === 'review') return ok({ pass: true, evidence: 'Check ran: pass.' });
    if (phase === 'final') return ok({ pass: true, report: 'Everything verified.', firstLook: 'The panel.', deferred: ['Publish the VSIX'] });
    return ok('Hello from ' + p.id, { sessionId: 'native-' + p.id + '-' + calls.length, contextTokens: opts.session ? 140000 : 20000 });
  };
  return { run, calls };
}

function setup({ run, emit, snapshot, undoFiles, now = () => Date.UTC(2030, 0, 1, 10), cfg = {}, accounts = {} } = {}) {
  const store = memoryStore(), global = memoryStore();
  global.m.set('accounts:v2', accounts);
  const timers = [];
  const engine = createEngine({
    store, global, run, now, emit,
    probe: async p => ({ installed: true, connected: true, windows: [], checkedAt: new Date(now()).toISOString(), cli: p.cli }),
    git: async () => ['M src/p.js'], snapshot, ...(undoFiles ? { undoFiles } : {}),
    config: () => ({ profiles: LIST, chains: roleChains(LIST), reserveAbove: 80, strictRoles: false, maxParallel: 3, autoResume: true,
      rolloverTokens: 0, extraRules: '', progressFile: '', idleMs: 0, packetBudget: 9000, handoffBudget: 6000, limitCooldownMs: 15 * 60000,
      maxAttempts: 3, chatRole: 'supervisor', useProjectRules: false, usageRefreshMs: 300000, ...cfg }),
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {}
  });
  return { engine, store, global, timers };
}

test('workflow runs plan → build → review → final across roles and records stats per workspace', async () => {
  const s = scripted();
  const { engine, store } = setup({ run: s.run });
  await engine.launch('/w', { type: 'run', prompt: 'Ship v2', mode: 'workflow', preference: 'auto' });
  assert.deepEqual(s.calls.map(c => c.phase + ':' + c.profile), ['plan:opus', 'work:codex', 'review:sonnet', 'work:codex', 'review:sonnet', 'final:opus']);
  assert.ok(s.calls.filter(c => c.phase !== 'work').every(c => c.readOnly), 'plan, review and final are read-only');
  const view = engine.view('/w');
  assert.equal(view.job.workflow.phase, 'done');
  assert.deepEqual(view.job.workflow.deferred, ['Publish the VSIX']);
  assert.equal(view.stats.opus.turns, 2);
  assert.ok(engine.log('/w').some(e => e.kind === 'result' && e.firstLook === 'The panel.'));
  assert.ok(store.get('memory:v2:/w').summary.includes('Ship v2'), 'handoff saved for the next task');
  assert.ok(s.calls[0].prompt.includes('Autonomy: do not ask questions'), 'built-in rules go to every model');
  assert.ok(s.calls[3].prompt.includes('Taste test'), 'visual packages get the taste test');
});

test('limit on one account hands the step to the next account and cools the first down', async () => {
  const reset = new Date(Date.UTC(2030, 0, 1, 15)).toISOString();
  const s = scripted({ plan: n => (n === 1 ? { ok: false, limit: { resetsAt: reset, type: 'seven_day_opus' }, usage: {}, windows: [], touched: false, answer: '' } : null) });
  const { engine, global } = setup({ run: s.run });
  await engine.launch('/w', { type: 'run', prompt: 'Goal', mode: 'workflow', preference: 'auto' });
  assert.equal(s.calls[0].profile, 'opus');
  assert.equal(s.calls[1].profile, 'codex', 'the other subscription took over the plan');
  assert.equal(global.get('cooldowns:v2').claude, Date.parse(reset));
  assert.equal(global.get('accounts:v2').claude.windows.find(w => w.id === 'seven_day_opus').usedPercent, 100);
  assert.ok(!s.calls.slice(1).some(c => c.profile === 'opus' || c.profile === 'sonnet'), 'no more calls to the limited account');
  assert.equal(engine.view('/w').job.workflow.phase, 'done');
});

test('a limit mid-build passes partial-edit recovery to the next model', async () => {
  const s = scripted({ work: n => (n === 1 ? { ok: false, limit: { resetsAt: null }, touched: true, usage: {}, windows: [], answer: '' } : null) });
  const { engine } = setup({ run: s.run });
  await engine.launch('/w', { type: 'run', prompt: 'Goal', mode: 'workflow', preference: 'auto' });
  const works = s.calls.filter(c => c.phase === 'work');
  assert.notEqual(works[0].profile, works[1].profile);
  assert.ok(works[1].prompt.includes(RECOVERY) && works[1].prompt.includes('M src/p.js'));
});

test('stop mid-step, then resume continues from the checkpoint with recovery', async () => {
  let release;
  const s = scripted({ work: (n, p, opts) => (n === 1 ? new Promise(res => { release = () => res({ ok: false, aborted: true, usage: {}, windows: [] }); opts.signal.addEventListener('abort', () => release()); }) : null) });
  const { engine, store } = setup({ run: s.run });
  const running = engine.launch('/w', { type: 'run', prompt: 'Goal', mode: 'workflow', preference: 'auto' });
  while (!s.calls.some(c => c.phase === 'work')) await new Promise(r => setTimeout(r, 5));
  engine.stop();
  await running;
  const saved = store.get('job:v2:/w');
  assert.equal(saved.finished, false);
  assert.equal(saved.workflow.phase, 'work');
  assert.ok(Object.keys(saved.pending).length === 1, 'the interrupted step is remembered');
  assert.equal(engine.view('/w').canResume, true);
  await engine.launch('/w', { type: 'resume' });
  const second = s.calls.filter(c => c.phase === 'work')[1];
  assert.ok(second.prompt.includes(RECOVERY), 'resume tells the model to reconcile partial work');
  assert.equal(engine.view('/w').job.workflow.phase, 'done');
  assert.equal(s.calls.filter(c => c.phase === 'plan').length, 1, 'the plan is not redone');
});

test('when every account is out, the task waits for the earliest reset and resumes on its own', async () => {
  let t = Date.UTC(2030, 0, 1, 10);
  const soon = new Date(t + 36e5).toISOString(), later = new Date(t + 3 * 36e5).toISOString();
  let out = true;
  const s = scripted({ plan: (n, p) => (out ? { ok: false, limit: { resetsAt: p.cli === 'claude' ? later : soon }, usage: {}, windows: [], answer: '' } : null) });
  const { engine, timers } = setup({ run: s.run, now: () => t });
  await engine.launch('/w', { type: 'run', prompt: 'Goal', mode: 'workflow', preference: 'auto' });
  const v = engine.view('/w');
  assert.equal(v.job.wake, Date.parse(soon), 'wakes at the earliest reset');
  assert.match(v.job.next, /resumes automatically/);
  assert.equal(timers.length >= 1, true);
  out = false; t = Date.parse(soon) + 2000;
  await timers.at(-1).fn();
  await new Promise(r => setTimeout(r, 20));
  assert.ok(engine.log('/w').some(e => /Resuming automatically/.test(e.text)));
});

test('direct chat reuses the native session, then rolls over with a compact handoff', async () => {
  const s = scripted();
  const { engine, store } = setup({ run: s.run });
  await engine.launch('/w', { type: 'run', prompt: 'First question', mode: 'direct', preference: 'auto' });
  assert.equal(s.calls[0].profile, 'sonnet');
  assert.equal(s.calls[0].readOnly, false);
  const native = store.get('memory:v2:/w').native;
  assert.equal(native.profile, 'sonnet');
  await engine.launch('/w', { type: 'run', prompt: 'Second question', mode: 'direct', preference: 'auto' });
  assert.equal(s.calls[1].session, native.id, 'same model continues its own cached session');
  assert.ok(!s.calls[1].prompt.includes('Handoff from earlier work'));
  await engine.launch('/w', { type: 'run', prompt: 'Third question', mode: 'direct', preference: 'auto' });
  assert.equal(s.calls[2].session, undefined, 'session grew past the rollover point');
  assert.ok(s.calls[2].prompt.includes('Handoff from earlier work') && s.calls[2].prompt.includes('Second question'));
  assert.ok(engine.log('/w').some(e => /fresh .* session/.test(e.text)));
});

test('signed-out and missing CLIs are skipped; invalid JSON is retried once', async () => {
  const s = scripted({
    plan: (n, p) => (p.id === 'opus' ? { ok: false, authError: true, usage: {}, windows: [], answer: '' } : n === 2 ? ok('sorry, no json') : null)
  });
  const { engine, global } = setup({ run: s.run });
  await engine.launch('/w', { type: 'run', prompt: 'Goal', mode: 'workflow', preference: 'auto' });
  assert.equal(global.get('accounts:v2').claude.connected, false);
  assert.ok(s.calls.filter(c => c.phase === 'plan').at(-1).prompt.includes('not valid JSON'));
  assert.equal(engine.view('/w').job.workflow.phase, 'done');
});

test('usage refresh probes each account once and keeps last known numbers', async () => {
  const s = scripted();
  const { engine, global } = setup({ run: s.run, accounts: { claude: { windows: [{ id: 'five_hour', label: 'Current session', usedPercent: 40, appliesTo: 'all', order: 0, observedAt: '2030-01-01T09:00:00.000Z' }] } } });
  await engine.refreshUsage(true);
  const acc = global.get('accounts:v2');
  assert.deepEqual(Object.keys(acc).sort(), ['claude', 'codex', 'gemini']);
  assert.equal(acc.claude.windows[0].usedPercent, 40, 'an empty probe does not erase known windows');
  assert.equal(acc.claude.connected, true);
});

test('result and chat entries list only the files this task changed', async () => {
  const flat = o => ({ head: 'h0', files: o, clean: {} });
  const states = [{ 'a.js': { s: 'modified', h: '1' }, 'keep.js': { s: 'modified', h: '9' }, 'gone.js': { s: 'modified', h: '3' }, 'del.js': { s: 'modified', h: '4' } },
    { 'a.js': { s: 'modified', h: '2' }, 'keep.js': { s: 'modified', h: '9' }, 'new.js': { s: 'added', h: '5' }, 'del.js': { s: 'deleted', h: 'deleted' }, '.dualcode/PROGRESS.md': { s: 'added', h: '7' } }];
  for (const mode of ['workflow', 'direct']) {
    let n = 0;
    const { engine } = setup({ run: scripted().run, cfg: { progressFile: '.dualcode/PROGRESS.md' }, snapshot: async () => flat(states[Math.min(n++, 1)]) });
    await engine.launch('/w', { type: 'run', prompt: 'Go', mode, preference: 'auto' });
    const want = [{ path: 'a.js', status: 'modified' }, { path: 'del.js', status: 'deleted' }, { path: 'gone.js', status: 'modified' }, { path: 'new.js', status: 'added' }];
    const e = engine.log('/w').find(x => x.kind === (mode === 'workflow' ? 'result' : 'changes'));
    assert.deepEqual(e.files, want);
  }
  const { engine } = setup({ run: scripted().run, snapshot: async () => null });
  await engine.launch('/w', { type: 'run', prompt: 'Go', mode: 'direct', preference: 'auto' });
  assert.ok(!engine.log('/w').some(x => x.kind === 'changes'), 'silent outside git');
});

test('approve plan: job pauses after the plan, approve builds to done, revise re-plans with the notes', async () => {
  const { run, calls } = scripted();
  const { engine, store } = setup({ run, cfg: { approvePlan: true } });
  await engine.launch('/w', { type: 'run', prompt: 'Goal', mode: 'workflow', preference: 'auto' });
  let v = engine.view('/w');
  assert.equal(v.job.workflow.phase, 'approve');
  assert.equal(v.job.awaitingApproval, true);
  assert.equal(v.canResume, false);
  assert.equal(v.job.finished, false);
  assert.deepEqual(calls.map(c => c.phase), ['plan']);
  assert.equal(engine.log('/w').at(-1).kind, 'plan');
  await engine.launch('/w', { type: 'resume' });
  assert.equal(calls.length, 1);
  await engine.revise('/w', '   ');
  assert.equal(calls.length, 1);
  await engine.revise('/w', 'Add a docs package');
  assert.deepEqual(calls.map(c => c.phase), ['plan', 'plan']);
  assert.match(calls[1].prompt, /Add a docs package/);
  assert.equal(engine.view('/w').job.workflow.phase, 'approve');
  await Promise.all([engine.approve('/w'), engine.approve('/w')]);
  v = engine.view('/w');
  assert.equal(engine.log('/w').filter(e => e.text === 'Plan approved. Building.').length, 1, 'double click applies once');
  assert.ok(!engine.log('/w').some(e => /Resuming from the last checkpoint/.test(e.text || '')));
  assert.equal(v.job.workflow.phase, 'done');
  assert.ok(calls.some(c => c.phase === 'work'));
  assert.ok(engine.log('/w').some(e => e.text === 'Plan approved. Building.'));
  await engine.approve('/w');
  assert.equal(store.get('job:v2:/w').finished, true);
});

test('approve plan: off by default, the workflow goes straight to building', async () => {
  const { run, calls } = scripted();
  const { engine } = setup({ run });
  await engine.launch('/w', { type: 'run', prompt: 'Goal', mode: 'workflow', preference: 'auto' });
  assert.equal(engine.view('/w').job.workflow.phase, 'done');
  assert.ok(calls.some(c => c.phase === 'work'));
});

test('undo restores the last task once, refuses while running, and marks the entry', async () => {
  const snaps = [{ head: 'h0', files: { 'a.js': { s: 'modified', h: '1', b: 'b1' } }, clean: {} },
    { head: 'h0', files: { 'a.js': { s: 'modified', h: '2', b: 'b2' }, 'n.js': { s: 'added', h: '3', b: 'b3' } }, clean: {} }];
  let n = 0, gate, calls = [];
  const slow = scripted({ direct: () => undefined });
  const { engine, store } = setup({ run: async (...a) => { if (gate) await gate; return slow.run(...a); }, snapshot: async () => snaps[Math.min(n++, 1)],
    undoFiles: async (cwd, rec) => { calls.push(rec); return rec.files.map(f => ({ path: f.path, outcome: f.path === 'n.js' ? 'skipped' : 'restored' })); } });
  assert.equal(engine.view('/w').undo.available, false);
  let release; gate = new Promise(r => { release = r; });
  const task = engine.launch('/w', { type: 'run', prompt: 'Go', mode: 'direct', preference: 'auto' });
  await new Promise(r => setImmediate(r));
  await engine.undo('/w');
  assert.equal(calls.length, 0, 'refused while a task runs');
  release(); await task;
  const v = engine.view('/w').undo, entry = engine.log('/w').find(x => x.kind === 'changes');
  assert.deepEqual([v.available, v.entryId, v.count], [true, entry.id, 2]);
  assert.deepEqual(store.get('undo:v1:/w').files.map(f => [f.path, f.before, f.after]), [['a.js', 'b1', 'b2'], ['n.js', null, 'b3']]);
  await engine.undo('/w');
  assert.equal(calls.length, 1);
  assert.equal(engine.log('/w').at(-1).text, 'Undid the last task: restored 1 file. Left 1 alone because they changed after the task: n.js.');
  assert.equal(engine.log('/w').find(x => x.id === entry.id).undone, true);
  assert.equal(engine.view('/w').undo.available, false);
  await engine.undo('/w');
  assert.equal(calls.length, 1, 'only once');
});

test('workflow streams a rolling tail per package, resets it per attempt and exposes it in view()', async () => {
  const streams = [];
  const s = scripted({
    work: (n, p, opts) => {
      if (n === 1) {
        opts.onEvent('message', { text: 'First attempt thinking' });
        return { ok: false, error: 'boom', usage: {}, windows: [], touched: false, answer: '' };
      }
      if (n === 2) {
        opts.onEvent('message', { text: 'Reading the parser' }); opts.onEvent('command', { id: 'c1', command: 'npm test' }); opts.onEvent('tool', { name: 'Edit', detail: 'src/a.js' });
        return ok({ report: 'Parser built.' }, { touched: true });
      }
      return null;
    },
    review: (n, p, opts) => { if (n === 1) opts.onEvent('message', { text: 'Checking the parser' }); return null; }
  });
  const { engine } = setup({ run: s.run, emit: (type, d) => { if (type === 'stream') streams.push(d); } });
  await engine.launch('/w', { type: 'run', prompt: 'Goal', mode: 'workflow', preference: 'auto' });
  const work = streams.filter(x => x.index === 0 && x.phase === 'work');
  assert.ok(work.every(x => x.cwd === '/w' && x.profile));
  assert.ok(work.some(x => x.text.includes('First attempt thinking')));
  const last = work.at(-1).text;
  assert.ok(last.includes('Reading the parser') && last.includes('$ npm test') && last.includes('Edit · src/a.js'));
  assert.ok(!last.includes('First attempt'), 'tail resets on the next attempt');
  assert.ok(streams.some(x => x.index === 0 && x.phase === 'review' && x.text.includes('Checking the parser')));
  const v = engine.view('/w').job.workflow.packages;
  assert.equal(v[0].report, 'Parser built.');
  assert.equal(v[0].review, 'Check ran: pass.');
  assert.equal(v[0].phase, 'review');
  assert.ok(v[0].tail.includes('Checking the parser') && !v[0].tail.includes('npm test'));
});
