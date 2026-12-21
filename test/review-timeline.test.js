'use strict';
// Review before apply (pending hunks, hold before the final pass) and timeline restore points, in real temp git repos with scripted runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createEngine } = require('../src/engine');
const { createHooks } = require('../src/hooks');
const { profiles, roleChains } = require('../src/profiles');
const review = require('../src/features/review');
const timeline = require('../src/features/timeline');
const iso = require('../src/isolation');
const { snapshotTree, undoFiles } = require('../src/continuity');

const made = [];
process.on('exit', () => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' });
const LIST = profiles([{ id: 'opus', cli: 'claude', model: 'opus', roles: ['lead'] }, { id: 'sonnet', cli: 'claude', model: 'sonnet', roles: ['supervisor', 'reviewer'] }, { id: 'codex', cli: 'codex', roles: ['worker', 'reviewer', 'lead'] }, { id: 'gemini', cli: 'gemini', roles: ['worker'] }]);
const ok = a => ({ ok: true, answer: typeof a === 'string' ? a : JSON.stringify(a), usage: {}, commands: 0, durationMs: 5, windows: [], touched: true });
const memoryStore = () => { const m = new Map(); return { get: (k, d) => (m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : d), update: async (k, v) => { m.set(k, JSON.parse(JSON.stringify(v))); } }; };
const lines = n => Array.from({ length: n }, (_, i) => 'line ' + (i + 1)).join('\n') + '\n';
function repo() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-rv-')));
  made.push(dir);
  git(dir, 'init', '-q'); git(dir, 'config', 'user.email', 't@t'); git(dir, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), lines(30));
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init');
  return dir;
}
const PLAN = { summary: 'One.', packages: [{ goal: 'Edit a', files: 'a.txt', exclude: '-', check: 'look' }] };

function rig(dir, cfg = {}, plan = PLAN) {
  const calls = [], hooks = createHooks();
  let builds = 0;
  for (const f of [review, timeline]) for (const [p, fn] of Object.entries(f.hooks)) hooks.on(p, fn);
  const run = async (p, prompt, opts) => {
    const phase = /Assignment: PLAN/.test(prompt) ? 'plan' : /Assignment: BUILD/.test(prompt) ? 'work' : /Assignment: REVIEW/.test(prompt) ? 'review' : 'final';
    calls.push(phase);
    if (phase === 'plan') return ok(plan);
    if (phase === 'work') {
      if (plan.packages.length > 1 && ++builds === 2) { fs.writeFileSync(path.join(opts.cwd, 'c.txt'), 'c\n'); return ok({ report: 'Done.' }); }
      const f = path.join(opts.cwd, 'a.txt'), t = fs.readFileSync(f, 'utf8').split('\n');
      t[1] = 'CHANGED 2'; t[27] = 'CHANGED 28';
      fs.writeFileSync(f, t.join('\n')); fs.writeFileSync(path.join(opts.cwd, 'b.txt'), 'new\n');
      return ok({ report: 'Done.' });
    }
    if (phase === 'review') return { ...ok({ pass: true, evidence: 'ok' }), touched: false };
    return { ...ok({ pass: true, report: 'All good.', firstLook: '', deferred: [] }), touched: false };
  };
  const engine = createEngine({ store: memoryStore(), global: memoryStore(), run, hooks, now: () => Date.now(), snapshot: (cwd, o) => snapshotTree(cwd, 8000, 2000, o?.extra), undoFiles,
    probe: async p => ({ installed: true, connected: true, windows: [], checkedAt: new Date().toISOString(), cli: p.cli }),
    config: () => ({ profiles: LIST, chains: roleChains(LIST), reserveAbove: 80, strictRoles: false, maxParallel: 3, autoResume: true, rolloverTokens: 0, extraRules: '', progressFile: '', idleMs: 0,
      packetBudget: 9000, handoffBudget: 6000, limitCooldownMs: 900000, maxAttempts: 3, chatRole: 'supervisor', useProjectRules: false, usageRefreshMs: 300000, reviewBeforeApply: true, ...cfg }),
    setTimer: () => 1, clearTimer: () => {} });
  review.bind(engine); timeline.bind(engine);
  const notes = [];
  const ctx = { root: () => dir, notify: m => notes.push(m), pushState() {}, post() {}, vscode: {} };
  return { engine, calls, ctx, notes };
}
const go = (r, dir) => r.engine.launch(dir, { type: 'run', prompt: 'Edit a', mode: 'workflow', preference: 'auto' });
const items = (r, dir) => r.engine.view(dir).ext.review;

test('parsePatch splits files and hunks; a hunk patch reverts exactly that hunk', async () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'a.txt'), lines(30).replace('line 2\n', 'X\n').replace('line 28\n', 'Y\n'));
  fs.writeFileSync(path.join(dir, 'n.txt'), 'hi\n');
  const t0 = await iso.tree(dir); git(dir, 'stash', '-q', '-u'); const t1 = await iso.tree(dir); git(dir, 'stash', 'pop', '-q');
  const d = await iso.diff(t0, t1.tree, t0.tree);
  const files = review.parsePatch(d.patch);
  assert.deepEqual(files.map(f => [f.path, f.status, f.hunks.length, f.add, f.del]), [['a.txt', 'modified', 2, 2, 2], ['n.txt', 'added', 1, 1, 0]]);
  const r = await iso.revert(t0, review.hunkPatch(files[0], files[0].hunks[1]));
  assert.ok(r.ok);
  const now = fs.readFileSync(path.join(dir, 'a.txt'), 'utf8');
  assert.ok(now.includes('X') && now.includes('line 28') && !now.includes('Y'));
});

test('review on: package changes stay applied but pending, the task waits, per-hunk reject then accept lets the final pass run', async () => {
  const dir = repo(), r = rig(dir);
  await go(r, dir);
  assert.ok(!r.calls.includes('final'), 'no final pass yet');
  let v = r.engine.view(dir);
  assert.equal(v.job.status, 'Waiting for your review');
  assert.equal(v.ext.review.holding, true);
  const it = v.ext.review.items[0];
  assert.equal(it.pending, true); assert.deepEqual(it.files.map(f => [f.path, f.hunks.length]), [['a.txt', 2], ['b.txt', 1]]);
  assert.equal(it.add, 3); assert.equal(it.del, 2);
  assert.ok(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8').includes('CHANGED 2'), 'changes are in the folder');
  await review.decide({ index: 0, file: 'a.txt', hunk: 0, decision: 'reject' }, r.ctx);
  let txt = fs.readFileSync(path.join(dir, 'a.txt'), 'utf8');
  assert.ok(txt.includes('line 2\n') && txt.includes('CHANGED 28'), 'only the first hunk was reverted');
  assert.ok(!r.calls.includes('final'), 'still waiting');
  await review.decide({ index: 0, decision: 'accept' }, r.ctx);
  assert.ok(r.calls.includes('final'), 'final pass ran after every hunk was decided');
  v = r.engine.view(dir);
  assert.equal(v.job.workflow.phase, 'done');
  assert.deepEqual(v.ext.review.items[0].files.flatMap(f => f.hunks), ['rejected', 'accepted', 'accepted']);
});

test('reject package takes out every hunk and a new file; a hunk the user edited since is reported, not forced', async () => {
  const dir = repo(), r = rig(dir);
  await go(r, dir);
  await review.decide({ index: 0, decision: 'reject' }, r.ctx);
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), lines(30));
  assert.ok(!fs.existsSync(path.join(dir, 'b.txt')));
  assert.ok(r.calls.includes('final'));
  const d2 = repo(), r2 = rig(d2);
  await go(r2, d2);
  fs.writeFileSync(path.join(d2, 'a.txt'), fs.readFileSync(path.join(d2, 'a.txt'), 'utf8').replace('CHANGED 2\n', 'MINE\n'));
  await review.decide({ index: 0, file: 'a.txt', hunk: 0, decision: 'reject' }, r2.ctx);
  assert.ok(fs.readFileSync(path.join(d2, 'a.txt'), 'utf8').includes('MINE'), 'user edit kept');
  assert.equal(items(r2, d2).items[0].conflicts, 1); assert.equal(r2.notes.length, 1);
});

test('review off: nothing is held and no review data exists', async () => {
  const dir = repo(), r = rig(dir, { reviewBeforeApply: false });
  await go(r, dir);
  assert.ok(r.calls.includes('final'));
  assert.equal(r.engine.view(dir).ext.review, undefined);
});

test('timeline: a restore point per step; restore puts files back, skips files edited after the task', async () => {
  const dir = repo(), r = rig(dir, { reviewBeforeApply: false });
  await go(r, dir);
  const tl = r.engine.view(dir).ext.timeline;
  assert.deepEqual(tl.current.map(p => p.phase), ['plan', 'work', 'review', 'final']);
  assert.deepEqual(tl.current.map(p => p.n), [0, 2, 0, 0]);
  assert.deepEqual(tl.current[1].changed, ['a.txt', 'b.txt']);
  const id = 'h' + r.engine.job(dir).startedAt, plan = await timeline.plan(dir, id, tl.current[0].id);
  assert.deepEqual(plan.files, ['a.txt', 'b.txt']); assert.deepEqual(plan.skipped, []);
  // The user edits a.txt after the task: restoring skips it and lists it.
  fs.appendFileSync(path.join(dir, 'a.txt'), 'later\n');
  const res = await timeline.restore(dir, id, tl.current[0].id);
  assert.deepEqual(res.restored, ['b.txt']); assert.deepEqual(res.skipped, ['a.txt']);
  assert.ok(!fs.existsSync(path.join(dir, 'b.txt')));
  assert.ok(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8').includes('later'));
});

test('timeline: restore to the last point is a no-op, restore to the plan point puts tracked files back', async () => {
  const dir = repo(), r = rig(dir, { reviewBeforeApply: false });
  await go(r, dir);
  const id = 'h' + r.engine.job(dir).startedAt, pts = r.engine.view(dir).ext.timeline.current;
  assert.equal((await timeline.plan(dir, id, pts[3].id)).files.length, 0, 'already at the last point');
  const res = await timeline.restore(dir, id, pts[0].id);
  assert.deepEqual(res.restored.sort(), ['a.txt', 'b.txt']);
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), lines(30));
});

test('parallel (worktree) packages are reviewable too: both land, both wait, rejecting one leaves the other', async () => {
  const dir = repo();
  const two = { summary: 'Two.', packages: [{ goal: 'Edit a', files: 'a.txt', exclude: '-', check: 'look', scope: ['a.txt', 'b.txt'] }, { goal: 'Edit c', files: 'c.txt', exclude: '-', check: 'look', scope: ['c.txt'] }] };
  const r = rig(dir, {}, two);
  await go(r, dir);
  assert.ok(!r.calls.includes('final'));
  const v = r.engine.view(dir).ext.review;
  assert.deepEqual(v.items.map(i => i.files.map(f => f.path)).sort(), [['a.txt', 'b.txt'], ['c.txt']]);
  assert.ok(fs.existsSync(path.join(dir, 'c.txt')));
  const c = v.items.find(i => i.files[0].path === 'c.txt').index;
  await review.decide({ index: c, decision: 'reject' }, r.ctx);
  assert.ok(!fs.existsSync(path.join(dir, 'c.txt')) && fs.existsSync(path.join(dir, 'b.txt')));
  assert.ok(!r.calls.includes('final'), 'one package still waits');
  await review.decide({ index: 1 - c, decision: 'accept' }, r.ctx);
  assert.ok(r.calls.includes('final'));
});
