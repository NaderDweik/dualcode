'use strict';
// Regression tests for seams between features: queue holds, best of two through review, retries, log names, composer flag,
// team restore, @ mention symlinks and issue references.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createEngine } = require('../src/engine');
const { createHooks } = require('../src/hooks');
const { profiles, roleChains } = require('../src/profiles');
const { createQueue } = require('../src/features/queue');
const bestof = require('../src/features/bestof');
const review = require('../src/features/review');
const checks = require('../src/features/checks');
const presets = require('../src/features/presets');
const recipes = require('../src/features/recipes');
const mentions = require('../src/features/mentions');
const { operations } = require('../src/shipping');

const made = [];
process.on('exit', () => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-seams-'))); made.push(d); return d; };
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' });
const repo = () => {
  const dir = tmp();
  git(dir, 'init', '-q'); git(dir, 'config', 'user.email', 't@t'); git(dir, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init');
  return dir;
};
function memoryStore() {
  const m = new Map();
  return { get: (k, d) => (m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : d), update: async (k, v) => { m.set(k, JSON.parse(JSON.stringify(v))); }, m };
}

// ——— 1. queue: a task parked for the user is not a failure ———
const NOW = Date.UTC(2030, 0, 1, 10);
const LIST = profiles([
  { id: 'opus', cli: 'claude', model: 'opus', roles: ['lead'] },
  { id: 'sonnet', cli: 'claude', model: 'sonnet', roles: ['supervisor', 'reviewer'] },
  { id: 'codex', cli: 'codex', roles: ['worker', 'reviewer', 'lead'] },
  { id: 'gemini', cli: 'gemini', roles: ['worker'] }
]);
function fakeEngine() {
  const store = memoryStore(), global = memoryStore(), launches = [], closed = [];
  let job = null;
  return { store, global, launches, closed, setJob: j => { job = j; }, jobRef: () => job,
    config: () => ({ profiles: LIST, chains: roleChains(LIST), reserveAbove: 80 }),
    isRunning: () => false, job: () => job, addLog() {}, close: async () => { closed.push(1); job.finished = true; },
    launch: async (cwd, m) => { launches.push(m); if (m.type === 'run') job = { goal: m.prompt, startedAt: NOW + launches.length, finished: false, workflow: { phase: 'work' } }; } };
}
const mkQueue = e => createQueue({ engine: e, now: () => NOW, setTimer: () => 1, clearTimer() {} });

for (const [name, park, note] of [
  ['plan approval', j => { j.workflow.phase = 'approve'; }, /approve the plan/],
  ['the review hold', j => { j.reason = review.HOLD; }, /review the changes/]
]) {
  test('queue pauses without closing a task waiting for ' + name + ', and carries on when it finishes', async () => {
    const dir = '/w', e = fakeEngine(), Q = mkQueue(e);
    await Q.add(dir, { prompt: 'one' }); await Q.add(dir, { prompt: 'two' });
    await Q.start(dir);
    park(e.jobRef());
    await Q.settled(dir, e.jobRef());
    const q = Q.load(dir);
    assert.equal(e.closed.length, 0, 'the task stays open');
    assert.equal(q.paused, true);
    assert.deepEqual(q.items.map(i => i.status), ['running', 'queued']);
    assert.match(q.items[0].note, /^Waiting for you/); assert.match(q.items[0].note, note);
    assert.deepEqual(e.launches.map(l => l.prompt), ['one'], 'the next item did not start');
    // The user finishes the task (approve → build → done): the queue resumes by itself.
    Object.assign(e.jobRef(), { finished: true, reason: '' }); e.jobRef().workflow.phase = 'done';
    await Q.settled(dir, e.jobRef());
    assert.equal(Q.load(dir).items[0].status, 'done');
    assert.equal(e.launches.at(-1).prompt, 'two');
  });
}

// ——— 2. best of two lands through review-before-apply ———
test('a best-of-two winner becomes pending hunks when reviewBeforeApply is on', async () => {
  const dir = repo(), store = memoryStore(), global = memoryStore(), hooks = createHooks();
  require('../src/features').wire([review], hooks);
  const ok = a => ({ ok: true, answer: JSON.stringify(a), usage: {}, commands: 0, durationMs: 5, windows: [], touched: true });
  const plan = { summary: 'One.', packages: [{ goal: 'write out.txt', files: 'out.txt', exclude: '-', check: 'c', duel: true }] };
  const run = async (p, prompt, opts) => {
    if (/Assignment: PLAN/.test(prompt)) return ok(plan);
    if (/Assignment: BUILD/.test(prompt)) { fs.writeFileSync(path.join(opts.cwd, 'out.txt'), 'by ' + p.id + '\n'); return ok({ report: 'Wrote.' }); }
    if (/PICK THE BETTER BUILD/.test(prompt)) return { ...ok({ winner: 'A', why: 'ok' }), touched: false };
    return { ...ok({ pass: true, evidence: 'ok', report: 'Good.', firstLook: '', deferred: [] }), touched: false };
  };
  const engine = createEngine({ store, global, run, hooks, now: () => NOW, emit: () => {},
    probe: async p => ({ installed: true, connected: true, windows: [], checkedAt: new Date(NOW).toISOString(), cli: p.cli }),
    config: () => ({ profiles: LIST, chains: roleChains(LIST), reserveAbove: 80, strictRoles: false, maxParallel: 3, autoResume: true, rolloverTokens: 0, extraRules: '', progressFile: '', idleMs: 0,
      packetBudget: 9000, handoffBudget: 6000, limitCooldownMs: 900000, maxAttempts: 3, chatRole: 'supervisor', useProjectRules: false, usageRefreshMs: 300000, reviewBeforeApply: true }) });
  review.bind(engine);
  await engine.launch(dir, { type: 'run', prompt: 'Make out.txt', mode: 'workflow', preference: 'auto' });
  const rec = store.get('review:v1:' + dir);
  assert.ok(rec?.items[0], 'the duel winner was recorded for review');
  assert.deepEqual(rec.items[0].files.map(f => [f.path, f.hunks[0].state]), [['out.txt', 'pending']]);
  assert.equal(engine.job(dir).reason, review.HOLD, 'the final pass waits for the decision');
});

// ——— 3. a retry keeps the first starting point ———
test('review keeps the tree from before the first attempt, so a killed attempt\'s edits stay in the diff', async () => {
  const dir = repo(), store = memoryStore(), job = { startedAt: 7 };
  review.bind({ store, job: () => job, isRunning: () => false });
  const cfg = { reviewBeforeApply: true }, step = { id: 'work/0', phase: 'work', index: 0 };
  await review.hooks.prompt({ step, job, cfg, cwd: dir, home: dir });
  fs.writeFileSync(path.join(dir, 'partial.txt'), 'edited by the attempt that was killed\n');
  await review.hooks.prompt({ step, job, cfg, cwd: dir, home: dir }); // the retry starts
  fs.writeFileSync(path.join(dir, 'final.txt'), 'second attempt\n');
  await review.hooks.stepEnd({ step, job, cwd: dir, cfg, isolated: false });
  const files = store.get('review:v1:' + dir).items[0].files.map(f => f.path).sort();
  assert.deepEqual(files, ['final.txt', 'partial.txt']);
});

// ——— 4. check logs of the two duel sides ———
test('check logs are named after the profile, so best-of-two sides do not share one', () => {
  const job = { startedAt: 5 }, step = { index: 0 };
  const a = checks.logPath(job, step, { id: 'codex' }), b = checks.logPath(job, step, { id: 'gemini' });
  assert.notEqual(a, b);
  assert.match(a, /5-1-codex\.log$/);
  assert.ok(!checks.logPath(job, step, { id: '../x' }).includes('..'));
});

// ——— 5. the armed flag belongs to the next composer launch only ———
test('the best-of-two flag moves onto the composer launch; direct and queued launches neither take nor leak it', async () => {
  const store = memoryStore(), hooks = createHooks(), cwd = '/w';
  require('../src/features').wire([bestof], hooks);
  bestof.activate({ engine: { store } });
  await store.update(bestof.flagKey(cwd), true);
  const queued = { type: 'run', prompt: 'q', queued: true, duel: false }, direct = { type: 'run', prompt: 'd', mode: 'direct' }, normal = { type: 'run', prompt: 'n', mode: 'workflow' };
  await hooks.run('goal', { cwd, text: 'q', message: queued });
  assert.equal(queued.duel, false); assert.equal(store.get(bestof.flagKey(cwd)), true, 'a queued item leaves the flag armed');
  await hooks.run('goal', { cwd, text: 'd', message: direct });
  assert.equal(direct.duel, undefined); assert.equal(store.get(bestof.flagKey(cwd)), false, 'the user\'s flag is spent on their direct task');
  await store.update(bestof.flagKey(cwd), true);
  await hooks.run('goal', { cwd, text: 'n', message: normal });
  assert.equal(normal.duel, true); assert.equal(store.get(bestof.flagKey(cwd)), false);
  // The plan reads job.duel, which the engine copies from the message; the flag is not consulted there.
  await store.update(bestof.flagKey(cwd), true);
  const w = (await hooks.run('plan', { workflow: { packages: [{ kind: 'code' }] }, job: {}, cfg: {}, cwd })).workflow;
  assert.ok(!w.packages[0].duel); assert.equal(store.get(bestof.flagKey(cwd)), true);
});
test('a queued duel item launches with duel on its message and does not touch the composer flag', async () => {
  const dir = '/w', e = fakeEngine(), Q = mkQueue(e);
  await e.store.update(bestof.flagKey(dir), true);
  await Q.add(dir, { prompt: 'x', duel: true }); await Q.start(dir);
  assert.equal(e.launches[0].duel, true); assert.equal(e.launches[0].queued, true);
  assert.equal(e.store.get(bestof.flagKey(dir)), true);
});

// ——— 7. team restore and recipe teams ———
function fakeCtx() {
  const g = new Map(), conf = { roles: { lead: ['opus'] } }, cwd = tmp();
  const cfg = { profiles: LIST, chains: roleChains(LIST), efforts: {}, customRoles: [] };
  const ctx = { root: () => cwd, cwd, post() {}, pushState() {}, settings: () => cfg, engine: { job: () => null },
    context: { globalState: { get: k => g.get(k), update: async (k, v) => { if (v === undefined) g.delete(k); else g.set(k, v); } }, subscriptions: [] },
    vscode: { ConfigurationTarget: { Global: 1 }, workspace: { isTrusted: true, getConfiguration: () => ({ inspect: () => ({ globalValue: conf.roles }), update: async (k, v) => { conf[k] = v; } }) }, window: {} } };
  return { ctx, conf, cwd };
}
test('the team restore at task end leaves roles the user changed meanwhile alone', async () => {
  const { ctx, conf } = fakeCtx();
  presets.activate(ctx);
  await presets.messages['team:apply']({ id: 'fast', mode: 'next' }, ctx);
  conf.roles = { lead: ['codex'] }; // the user edits their chains while the task runs
  await presets.hooks.taskEnd();
  assert.deepEqual(conf.roles, { lead: ['codex'] });
  await presets.messages['team:apply']({ id: 'fast', mode: 'next' }, ctx);
  await presets.hooks.taskEnd(); // untouched since: the old chains return
  assert.deepEqual(conf.roles, { lead: ['codex'] });
});
test('a recipe team is applied only once the launch is accepted', async () => {
  const { ctx, cwd } = fakeCtx(), launched = [];
  fs.mkdirSync(path.join(cwd, '.dualcode/recipes'), { recursive: true });
  fs.writeFileSync(path.join(cwd, '.dualcode/recipes/t.md'), '---\nname: T\nmode: direct\nteam: Fast and cheap\n---\nDo it');
  presets.activate(ctx);
  const before = JSON.stringify(ctx.context.globalState.get('dualcode.teamRestore'));
  ctx.engine.launch = async (c, m) => { launched.push(m); }; // the engine refuses: never calls onAccepted
  await recipes.messages['recipe:run']({ id: 't', values: {} }, ctx);
  assert.equal(typeof launched[0].onAccepted, 'function');
  assert.equal(ctx.vscode.workspace.getConfiguration().inspect().globalValue.lead[0], 'opus');
  assert.equal(JSON.stringify(ctx.context.globalState.get('dualcode.teamRestore')), before);
  await launched[0].onAccepted();
  assert.notDeepEqual(ctx.vscode.workspace.getConfiguration().inspect().globalValue, { lead: ['opus'] });
});

// ——— 8. @ mentions do not follow symlinks out of the folder ———
test('@ mentions skip a symlink that leaves the workspace', async () => {
  const dir = tmp(), outside = tmp();
  fs.writeFileSync(path.join(outside, 'id_rsa'), 'SECRET-KEY');
  fs.writeFileSync(path.join(dir, 'ok.txt'), 'fine');
  fs.symlinkSync(outside, path.join(dir, 'link'));
  fs.symlinkSync(path.join(outside, 'id_rsa'), path.join(dir, 'key'));
  const out = await mentions.expand('look at @link/id_rsa and @key and @ok.txt', dir, { selection: () => null });
  assert.ok(!out.includes('SECRET-KEY'));
  assert.ok(out.includes('fine'));
});

// ——— 9. only a bare reference is an issue ———
function ghOps(fail) {
  const calls = [];
  const ops = operations(async (bin, args) => {
    calls.push(args);
    if (fail) throw Object.assign(new Error('gh missing'), { code: 'ENOENT' });
    return { stdout: JSON.stringify({ title: 'Blank totals', body: '', comments: [], labels: [], url: 'https://github.com/t/a/issues/12' }) };
  });
  return { ops, calls };
}
test('"#2 priority: …" is an ordinary task; "#12" and "Fix #12" are issues', async () => {
  const { ops, calls } = ghOps();
  const ctx = { message: { prompt: '#2 priority: tidy the header' }, cwd: '/r' };
  await ops.request(ctx);
  assert.equal(calls.length, 0); assert.equal(ctx.message.prompt, '#2 priority: tidy the header');
  for (const p of ['#12', 'Fix #12']) { const c = { message: { prompt: p }, cwd: '/r' }; await ops.request(c); assert.equal(c.message.prompt, 'Fix #12: Blank totals'); }
});
test('when the issue cannot be fetched the prompt runs as typed with a notice', async () => {
  const { ops } = ghOps(true), ctx = { message: { prompt: 'Fix #12' }, cwd: '/r' };
  await ops.request(ctx);
  assert.equal(ctx.message.prompt, 'Fix #12');
  assert.match(ctx.notices[0], /Running the task as typed/);
});

test('a package without a check gets the project test command; docs-only packages do not', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-detect-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  const checks = require('../src/features/checks');
  const workflow = { packages: [{ files: ['sum.js'] }, { files: ['README.md'] }, { files: ['a.js'], checkCommand: 'npm run lint' }] };
  await checks.hooks.plan({ workflow, cfg: {}, cwd: dir });
  assert.deepStrictEqual(workflow.packages.map(p => p.checkCommand), ['npm test', undefined, 'npm run lint']);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }));
  assert.strictEqual(await checks.detect(dir), '');
  fs.rmSync(dir, { recursive: true });
});
