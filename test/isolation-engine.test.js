'use strict';
// Parallel packages in real git worktrees: scripted model runs write real files in whatever folder the engine hands them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createEngine } = require('../src/engine');
const { profiles, roleChains } = require('../src/profiles');

const made = [];
process.on('exit', () => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' });
const LIST = profiles([
  { id: 'opus', cli: 'claude', model: 'opus', roles: ['lead'] },
  { id: 'sonnet', cli: 'claude', model: 'sonnet', roles: ['supervisor', 'reviewer'] },
  { id: 'codex', cli: 'codex', roles: ['worker', 'reviewer', 'lead'] },
  { id: 'gemini', cli: 'gemini', roles: ['worker'] }
]);
const ok = a => ({ ok: true, answer: typeof a === 'string' ? a : JSON.stringify(a), usage: {}, commands: 0, durationMs: 5, windows: [], touched: true });
function memoryStore() {
  const m = new Map();
  return { get: (k, d) => (m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : d), update: async (k, v) => { m.set(k, JSON.parse(JSON.stringify(v))); }, m };
}
function repo() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-ieng-')));
  made.push(dir);
  git(dir, 'init', '-q'); git(dir, 'config', 'user.email', 't@t'); git(dir, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n'); fs.writeFileSync(path.join(dir, 'staged.txt'), 's\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init');
  fs.writeFileSync(path.join(dir, 'staged.txt'), 's2\n'); git(dir, 'add', 'staged.txt');
  return dir;
}
const worktrees = dir => git(dir, 'worktree', 'list', '--porcelain').split('\n').filter(l => l.startsWith('worktree ')).length - 1;

// Each package's goal names the file its worker writes ("write <file>").
async function scenario(dir, plan, writes, cfg = {}, hook = null) {
  const store = memoryStore(), global = memoryStore();
  const workCwds = [], notices = [], prompts = [];
  let engine;
  let started = 0, release; const gate = new Promise(r => { release = r; });
  const run = async (p, prompt, opts) => {
    if (/Assignment: PLAN/.test(prompt)) return ok(plan);
    if (/Assignment: BUILD/.test(prompt)) {
      prompts.push(prompt);
      const file = prompt.match(/write ([\w-]+\.txt)/)[1];
      workCwds.push({ cwd: opts.cwd, file, live: worktrees(dir) });
      if (cfg.barrier && workCwds.length <= 2) { started++; if (started === 2) release(); await gate; }
      const hooked = hook && hook(engine, workCwds.length);
      if (hooked) return hooked;
      fs.writeFileSync(path.join(opts.cwd, file), writes[file] ?? 'from ' + path.basename(opts.cwd) + '\n');
      return ok({ report: 'Done.' });
    }
    if (/Assignment: REVIEW/.test(prompt)) return { ...ok({ pass: true, evidence: 'ok' }), touched: false };
    return { ...ok({ pass: true, report: 'All good.', firstLook: '', deferred: [] }), touched: false };
  };
  engine = createEngine({
    store, global, run, hooks: cfg.hooks, now: () => Date.UTC(2030, 0, 1, 10),
    probe: async p => ({ installed: true, connected: true, windows: [], checkedAt: new Date(Date.UTC(2030, 0, 1, 10)).toISOString(), cli: p.cli }),
    emit: () => {},
    config: () => ({ profiles: LIST, chains: roleChains(LIST), reserveAbove: 80, strictRoles: false, maxParallel: 3, autoResume: true, rolloverTokens: 0,
      extraRules: '', progressFile: '', idleMs: 0, packetBudget: 9000, handoffBudget: 6000, limitCooldownMs: 900000, maxAttempts: 3, chatRole: 'supervisor',
      useProjectRules: false, usageRefreshMs: 300000, ...cfg })
  });
  await engine.launch(dir, { type: 'run', prompt: 'Build both', mode: 'workflow', preference: 'auto' });
  return { engine, store, workCwds, prompts, log: engine.log(dir) };
}
const PLAN = { summary: 'Two.', packages: [
  { goal: 'write one.txt', files: 'one.txt', exclude: '-', check: 'c', scope: ['one.txt'], dependsOn: [] },
  { goal: 'write two.txt', files: 'two.txt', exclude: '-', check: 'c', scope: ['two.txt'], dependsOn: [] }] };

test('two scoped packages run concurrently in separate worktrees and both edits land in the main folder', async () => {
  const dir = repo();
  const staged = [git(dir, 'diff', '--cached'), git(dir, 'status', '--porcelain')];
  const { workCwds, log, store } = await scenario(dir, PLAN, {}, { barrier: true });
  assert.equal(workCwds.length, 2);
  assert.notEqual(workCwds[0].cwd, workCwds[1].cwd);
  for (const w of workCwds) { assert.notEqual(w.cwd, dir); assert.match(w.cwd, /dualcode-worktrees/); }
  assert.equal(workCwds[1].live, 2); // both worktrees existed at once
  assert.match(fs.readFileSync(path.join(dir, 'one.txt'), 'utf8'), /^from /);
  assert.match(fs.readFileSync(path.join(dir, 'two.txt'), 'utf8'), /^from /);
  assert.equal(worktrees(dir), 0);
  assert.equal(fs.existsSync(path.join(dir, '.git', 'dualcode-worktrees', fs.readdirSync(path.join(dir, '.git', 'dualcode-worktrees')).find(n => !n.endsWith('.pid')) || 'none')), false);
  assert.equal(git(dir, 'diff', '--cached'), staged[0]);
  assert.equal(git(dir, 'status', '--porcelain').replace(/\?\? (one|two)\.txt\n/g, ''), staged[1]);
  assert.equal(log.filter(e => e.kind === 'route' && /own worktree/.test(e.text)).length, 2);
  const job = store.get('job:v2:' + dir);
  assert.equal(job.finished, true);
  assert.ok(job.workflow.packages.every(p => p.isolated === true && p.isolatedFiles.length === 1));
});

test('a conflicting package is rebuilt serially in the main folder', async () => {
  const dir = repo();
  // Both workers create the same new file: the second patch cannot apply.
  const plan = { summary: 'Overlap.', packages: [
    { goal: 'write same.txt', files: 'the shared file', exclude: '-', check: 'c', scope: ['one.txt'], dependsOn: [] },
    { goal: 'write same.txt again', files: 'the shared file', exclude: '-', check: 'c', scope: ['two.txt'], dependsOn: [] }] };
  const { workCwds, log, store } = await scenario(dir, plan, { 'same.txt': 'x\n' }, { barrier: true });
  assert.equal(workCwds.length, 3);
  assert.equal(workCwds[2].cwd, dir);
  assert.equal(log.filter(e => e.kind === 'notice' && /overlapped with another package; rebuilding it in the main folder/.test(e.text)).length, 1);
  assert.equal(fs.readFileSync(path.join(dir, 'same.txt'), 'utf8'), 'x\n');
  assert.equal(worktrees(dir), 0);
  assert.equal(store.get('job:v2:' + dir).finished, true);
});

test('isolateParallel: false and a single work step keep today\'s behaviour', async () => {
  const dir = repo();
  const off = await scenario(dir, PLAN, {}, { isolateParallel: false });
  assert.ok(off.workCwds.every(w => w.cwd === dir));
  const dir2 = repo();
  const one = await scenario(dir2, { summary: 'One.', packages: [PLAN.packages[0]] }, {});
  assert.deepEqual(one.workCwds.map(w => w.cwd), [dir2]);
});

test('a stopped isolated step restarts cleanly: no pending entry, no recovery text on resume', async () => {
  const { RECOVERY } = require('../src/playbook');
  const dir = repo();
  let stopped = 0;
  const { engine, store, prompts } = await scenario(dir, PLAN, {}, { barrier: true }, (eng) => {
    if (stopped++) return null;
    eng.stop();
    return { ok: false, aborted: true, usage: {}, windows: [], answer: '', touched: true };
  });
  const saved = store.get('job:v2:' + dir);
  assert.equal(saved.finished, false);
  assert.deepEqual(saved.pending, {}, 'the worktree was removed uncollected, so nothing is pending');
  const before = prompts.length;
  await engine.launch(dir, { type: 'resume' });
  assert.ok(prompts.length > before);
  assert.ok(prompts.every(p => !p.includes(RECOVERY)), 'no reconcile-partial-edits text for work that was discarded');
});

test('parallel done-checks run in the worker folders and leave their logs in the main folder', async () => {
  const dir = repo(), hooks = require('../src/hooks').createHooks();
  require('../src/features').wire([require('../src/features/checks')], hooks);
  hooks.on('route', ctx => { ctx.profile = { ...ctx.profile, env: { PATH: dir } }; });
  fs.writeFileSync(path.join(dir, 'pytest'), '#!/bin/sh\n[ -f "$1" ] || exit 1\n/bin/mkdir -p .dualcode/out\necho local > .dualcode/out/test.log\npwd\n', { mode: 0o755 });
  const plan = { packages: PLAN.packages.map(p => ({ ...p, checkCommand: 'pytest ' + p.files })) };
  const { engine, workCwds } = await scenario(dir, plan, {}, { hooks, barrier: true });
  const job = engine.job(dir);
  assert.equal(job.workflow.phase, 'done');
  assert.equal(worktrees(dir), 0);
  assert.equal(fs.existsSync(path.join(dir, '.dualcode/out/test.log')), false);
  for (const [index, pkg] of job.workflow.packages.entries()) {
    const cwd = workCwds.find(w => w.file === pkg.files).cwd;
    assert.notEqual(cwd, dir);
    assert.deepEqual({ exit: pkg.checkResult.exit, tail: pkg.checkResult.tail }, { exit: 0, tail: cwd });
    assert.equal(fs.readFileSync(path.join(dir, pkg.checkResult.log), 'utf8').trim(), cwd);
  }
});
