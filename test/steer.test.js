'use strict';
// Steering a running task, the plan editor's validation and routing, and the file-ownership constraint.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine } = require('../src/engine');
const { createHooks } = require('../src/hooks');
const { loadFeatures, wire } = require('../src/features');
const { profiles, roleChains } = require('../src/profiles');
const { createWorkflow, advance, nextSteps, applyEdits, fileTokens } = require('../src/workflow');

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
const PLAN = { summary: 'Two.', packages: [
  { goal: 'Parser', files: 'src/p.js', exclude: '-', check: 'npm test' },
  { goal: 'Panel', files: 'media/panel.js', exclude: '-', check: 'screenshot', kind: 'visual' }] };
const ok = (answer, extra = {}) => ({ ok: true, answer: typeof answer === 'string' ? answer : JSON.stringify(answer), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, commands: 0, durationMs: 1, windows: [], touched: false, ...extra });
const phaseOf = p => (/^Continue the same assignment/.test(p) ? 'work' : /Assignment: PLAN/.test(p) ? 'plan' : /Assignment: BUILD/.test(p) ? 'work' : /Assignment: REVIEW/.test(p) ? 'review' : /Assignment: FINAL/.test(p) ? 'final' : 'direct');

function rig({ work, approvePlan = false, plan = PLAN } = {}) {
  const calls = [];
  const run = async (p, prompt, opts) => {
    const phase = phaseOf(prompt);
    const call = { profile: p.id, effort: p.effort, phase, prompt, session: opts.session };
    calls.push(call);
    if (phase === 'work' && work) { const o = await work(call, opts, calls.filter(c => c.phase === 'work').length); if (o) return o; }
    if (phase === 'plan') return ok(plan);
    if (phase === 'work') return ok({ report: 'Done.' }, { touched: true });
    if (phase === 'review') return ok({ pass: true, evidence: 'Checked.' });
    return ok({ pass: true, report: 'All verified.', firstLook: '', deferred: [] });
  };
  const hooks = createHooks(), store = memoryStore(), global = memoryStore();
  const logs = [];
  const engine = createEngine({ store, global, run, hooks, now: () => Date.UTC(2030, 0, 1, 10), emit: () => {},
    probe: async p => ({ installed: true, connected: true, windows: [], checkedAt: new Date(Date.UTC(2030, 0, 1, 10)).toISOString(), cli: p.cli }),
    git: async () => [], snapshot: async () => null,
    config: () => ({ profiles: LIST, chains: roleChains(LIST), reserveAbove: 80, strictRoles: false, maxParallel: 3, autoResume: true, rolloverTokens: 0, extraRules: '', progressFile: '',
      idleMs: 0, packetBudget: 9000, handoffBudget: 6000, limitCooldownMs: 900000, maxAttempts: 3, chatRole: 'supervisor', useProjectRules: false, usageRefreshMs: 300000, approvePlan }),
    setTimer: () => 1, clearTimer: () => {} });
  const features = loadFeatures();
  wire(features, hooks);
  const posts = [], ctx = { engine, root: () => '/w', post: (type, data) => posts.push({ type, ...data }) };
  for (const f of features) f.activate?.(ctx);
  const steer = features.find(f => f.id === 'steer');
  return { engine, store, calls, steer, ctx, posts, log: () => engine.log('/w'), start: () => engine.launch('/w', { type: 'run', prompt: 'Build it', mode: 'workflow', preference: 'auto' }) };
}

test('a note queues on the job and reaches the next step for that package, once', async () => {
  const r = rig({ work: async (call, opts, n) => { if (n === 1) r.steer.queue({ text: 'Use the existing helper.', index: 0 }, r.ctx); } });
  await r.start();
  const review0 = r.calls.find(c => c.phase === 'review');
  assert.match(review0.prompt, /Notes from the user \(follow them\):\n- Use the existing helper\./);
  assert.equal(r.calls.filter(c => /Use the existing helper/.test(c.prompt)).length, 1);
  assert.ok(r.log().some(e => /Note queued for package 1/.test(e.text)));
  assert.ok(r.log().some(e => /Note delivered to /.test(e.text)));
  const job = r.store.get('job:v2:/w');
  assert.ok(job.notes[0].done);
});

test('a note for the whole team goes to the next step, whichever package it is', async () => {
  const r = rig({ work: async (call, opts, n) => { if (n === 1) r.steer.queue({ text: 'Keep it small.', index: null }, r.ctx); } });
  await r.start();
  assert.equal(r.calls.filter(c => /Keep it small/.test(c.prompt)).length, 1);
  assert.ok(r.log().some(e => /Note queued for the team/.test(e.text)));
});

test('a note for a package that is not running is ignored by other packages', async () => {
  const r = rig({ work: async (call, opts, n) => { if (n === 1) r.steer.queue({ text: 'Only for the panel.', index: 1 }, r.ctx); } });
  await r.start();
  const hits = r.calls.filter(c => /Only for the panel/.test(c.prompt));
  assert.equal(hits.length, 1); // package 2's build only: delivered once
  assert.equal(hits[0].phase, 'work');
  assert.match(hits[0].prompt, /Panel/);
});

test('Apply now stops just that step and re-runs it with the note, resuming the CLI session', async () => {
  const r = rig({ work: async (call, opts, n) => {
    if (n !== 1) return null;
    r.steer.queue({ text: 'Skip the refactor.', index: 0, apply: true }, r.ctx);
    if (!opts.signal.aborted) await new Promise(res => opts.signal.addEventListener('abort', res, { once: true }));
    return { ok: false, aborted: true, usage: {}, windows: [], answer: '', touched: true, sessionId: 'sess-7' };
  } });
  await r.start();
  const works = r.calls.filter(c => c.phase === 'work');
  assert.equal(works[1].session, 'sess-7');
  assert.match(works[1].prompt, /^Continue the same assignment/);
  assert.match(works[1].prompt, /- Skip the refactor\./);
  assert.ok(r.log().some(e => /Restarting package 1 with your note/.test(e.text)));
  assert.equal(r.store.get('job:v2:/w').finished, true);
});

test('Apply now without a session starts the step over with the full prompt and the note', async () => {
  const r = rig({ work: async (call, opts, n) => {
    if (n !== 1) return null;
    r.steer.queue({ text: 'Use tabs.', index: 0, apply: true }, r.ctx);
    if (!opts.signal.aborted) await new Promise(res => opts.signal.addEventListener('abort', res, { once: true }));
    return { ok: false, aborted: true, usage: {}, windows: [], answer: '', touched: false };
  } });
  await r.start();
  const again = r.calls.filter(c => c.phase === 'work')[1];
  assert.equal(again.session, undefined);
  assert.match(again.prompt, /Assignment: BUILD/);
  assert.match(again.prompt, /- Use tabs\./);
});

test('a stopped task still stops everything, even with a note pending', async () => {
  const r = rig({ work: async (call, opts) => { r.engine.stop(); return { ok: false, aborted: true, usage: {}, windows: [], answer: '', touched: false }; } });
  await r.start();
  assert.equal(r.calls.filter(c => c.phase === 'work').length, 1);
});

test('notes need a running task', async () => {
  const r = rig();
  r.steer.queue({ text: 'Hello', index: null }, r.ctx);
  assert.match(r.posts[0].text, /No task is running/);
});

// ——— plan editor ———
function awaiting(plan = PLAN, roles) {
  let w = createWorkflow('Goal', { approve: true, roles });
  w = advance(w, plan, { id: 'plan', phase: 'plan', role: 'lead' });
  assert.equal(w.phase, 'approve');
  return w;
}
const three = { summary: 's', packages: [
  { goal: 'A', files: 'a.js', exclude: '-', check: 'ca', scope: ['a.js'], dependsOn: [] },
  { goal: 'B', files: 'b.js', exclude: '-', check: 'cb', scope: ['b.js'], dependsOn: [] },
  { goal: 'C', files: 'c.js', exclude: '-', check: 'cc', scope: ['c.js'], dependsOn: [0, 1] }] };
const edit = (p, extra = {}) => ({ from: p, goal: 'g' + p, files: 'f' + p + '.js', check: 'c', ...extra });

test('applyEdits reorders, deletes and keeps scope and dependencies only where still valid', () => {
  const w = awaiting(three);
  const s = applyEdits(w, [{ from: 1, goal: 'B', files: 'b.js', check: 'cb' }, { from: 0, goal: 'A', files: 'a.js', check: 'ca' }, { from: 2, goal: 'C', files: 'c.js', check: 'cc' }]);
  assert.equal(s.phase, 'work');
  assert.deepEqual(s.packages.map(p => p.goal), ['B', 'A', 'C']);
  assert.deepEqual(s.packages[0].scope, ['b.js']);
  assert.deepEqual(s.packages[2].dependencies, [0, 1]);
  const d = applyEdits(w, [{ from: 0, goal: 'A', files: 'a.js', check: 'ca' }, { from: 2, goal: 'C', files: 'c.js', check: 'cc' }]);
  assert.deepEqual(d.packages[1].dependencies, [0]);
  const moved = applyEdits(w, [{ from: 2, goal: 'C', files: 'c.js', check: 'cc' }, { from: 0, goal: 'A', files: 'a.js', check: 'ca' }]);
  assert.equal(moved.packages[0].scope, null); // its dependency now comes later: serial
});

test('applyEdits makes split, merged and re-filed packages serial', () => {
  const w = awaiting(three);
  const s = applyEdits(w, [{ from: 0, goal: 'A', files: 'a.js', check: 'ca' }, { from: null, goal: 'A again', files: 'a.js', check: 'ca' }, { from: 1, goal: 'B', files: 'other.js', check: 'cb' }]);
  assert.deepEqual(s.packages[0].scope, ['a.js']);
  assert.equal(s.packages[1].scope, null);
  assert.equal(s.packages[2].scope, null);
  assert.deepEqual(s.packages[2].dependencies, [0, 1]);
});

test('applyEdits validates like a plan: counts, required text, roles, models, effort', () => {
  const w = awaiting(PLAN, { build: [{ id: 'docs', name: 'Docs', does: 'Writes docs' }] });
  const bad = (edits, re, opts) => assert.throws(() => applyEdits(w, edits, opts), re);
  bad([], /1–8/);
  bad(Array.from({ length: 9 }, (_, i) => edit(0)), /1–8/);
  bad([{ goal: '', files: 'a.js', check: 'c' }], /needs a goal/);
  bad([{ goal: 'g', files: ' ', check: 'c' }], /needs files/);
  bad([{ goal: 'g', files: 'a.js' }], /done-check/);
  bad([{ ...edit(0), role: 'ghost' }], /role that does not exist/);
  bad([{ ...edit(0), profile: 'nope' }], /not set up/, { profiles: ['codex'] });
  bad([{ ...edit(0), effort: 'ultra high!' }], /invalid effort/);
  assert.throws(() => applyEdits({ ...w, phase: 'work' }, [edit(0)]), /not waiting/);
  const s = applyEdits(w, [{ ...edit(0), role: 'docs', profile: 'codex', effort: 'high' }, { ...edit(1), role: 'supervisor' }], { profiles: ['codex'] });
  assert.equal(s.packages[0].role, 'docs'); assert.equal(s.packages[0].profile, 'codex'); assert.equal(s.packages[0].effort, 'high');
  assert.equal(s.packages[1].tier, 'supervisor');
  assert.equal(w.packages.length, 2); // the original is untouched
});

test('engine.approve with edits runs the edited plan; a bad edit keeps the plan waiting', async () => {
  const r = rig({ approvePlan: true });
  await r.start();
  assert.equal(r.store.get('job:v2:/w').workflow.phase, 'approve');
  await r.engine.approve('/w', [{ from: 0, goal: '', files: 'x.js', check: 'c' }]);
  assert.equal(r.store.get('job:v2:/w').workflow.phase, 'approve');
  assert.ok(r.log().some(e => /The plan was not changed: Package 1 needs a goal/.test(e.text)));
  await r.engine.approve('/w', [{ from: 1, goal: 'Panel only', files: 'media/panel.js', check: 'look' }]);
  const works = r.calls.filter(c => c.phase === 'work');
  assert.equal(works.length, 1);
  assert.match(works[0].prompt, /Panel only/);
  assert.equal(r.store.get('job:v2:/w').finished, true);
});

test('a package pinned to a model and effort is routed there; an unavailable pin falls back to normal routing', async () => {
  const pinned = rig({ approvePlan: true });
  await pinned.start();
  await pinned.engine.approve('/w', [{ from: 0, goal: 'Parser', files: 'src/p.js', check: 'c', profile: 'gemini', effort: 'high' }, { from: 1, goal: 'Panel', files: 'media/panel.js', check: 'c' }]);
  const [a, b] = pinned.calls.filter(c => c.phase === 'work');
  assert.equal(a.profile, 'gemini'); assert.equal(a.effort, 'high');
  assert.notEqual(b.profile, 'gemini');
  const off = rig({ approvePlan: true });
  await off.start();
  LIST.find(p => p.id === 'gemini').enabled = false;
  try { await off.engine.approve('/w', [{ from: 0, goal: 'Parser', files: 'src/p.js', check: 'c', profile: 'gemini' }]); } finally { LIST.find(p => p.id === 'gemini').enabled = true; }
  assert.equal(off.calls.find(c => c.phase === 'work').profile, 'codex');
});

// ——— file ownership ———
const pk = (files, extra = {}) => ({ files, scope: null, dependencies: [], status: 'work', failures: 0, complexity: 'routine', ...extra });
const state = packages => ({ phase: 'work', packages });

test('file tokens read paths out of free text', () => {
  assert.deepEqual(fileTokens('`src/a.js`, test/a.test.js and media/'), ['src/a.js', 'test/a.test.js', 'media/']);
  assert.deepEqual(fileTokens('the shared file, v1.2'), []);
});

test('packages that share a file never run in parallel, even with disjoint scopes', () => {
  const s = state([pk('src/a.js, src/b.js', { scope: ['src/a.js'] }), pk('src/b.js', { scope: ['src/other.js'] }), pk('src/c.js', { scope: ['src/c.js'] })]);
  assert.deepEqual(nextSteps(s).map(x => x.index), [0, 2]);
});

test('a folder claim covers the files inside it, and an earlier waiting package keeps its place', () => {
  const dir = state([pk('media/', { scope: ['media/x.css'] }), pk('media/panel.js', { scope: ['media/panel.js'] })]);
  assert.deepEqual(nextSteps(dir).map(x => x.index), [0]);
  const wait = state([pk('src/a.js', { scope: ['src/a.js'], dependencies: [1] }), pk('src/z.js', { scope: ['src/z.js'], status: 'review', verified: true }), pk('src/a.js', { scope: ['src/q.js'] })]);
  wait.packages[0].dependencies = []; wait.packages[1].dependencies = [];
  wait.packages[0].status = 'work';
  assert.deepEqual(nextSteps(wait).map(x => x.index), [0, 1]); // package 3 waits for package 1: they share src/a.js
});

test('disjoint scoped packages still run together', () => {
  const s = state([pk('a.js', { scope: ['a.js'] }), pk('b.js', { scope: ['b.js'] })]);
  assert.deepEqual(nextSteps(s).map(x => x.index), [0, 1]);
});
