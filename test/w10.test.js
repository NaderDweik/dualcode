'use strict';
// Best of two, overnight queue and local models. Real git repos for the duel; a fake engine for the queue.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createEngine } = require('../src/engine');
const { createHooks } = require('../src/hooks');
const { profiles, roleChains } = require('../src/profiles');
const { stats, verdict } = require('../src/duel');
const { createQueue } = require('../src/features/queue');
const bestof = require('../src/features/bestof');
const { ADAPTERS } = require('../src/adapters');
const { parseOllama, catalog, _reset } = require('../src/models');
const { rank } = require('../src/router');

const made = [];
process.on('exit', () => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' });
const NOW = Date.UTC(2030, 0, 1, 10);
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
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-w10-')));
  made.push(dir);
  git(dir, 'init', '-q'); git(dir, 'config', 'user.email', 't@t'); git(dir, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init');
  return dir;
}
const worktrees = dir => git(dir, 'worktree', 'list', '--porcelain').split('\n').filter(l => l.startsWith('worktree ')).length - 1;
const PLAN = { summary: 'One.', packages: [{ goal: 'write out.txt', files: 'out.txt', exclude: '-', check: 'c', duel: true }] };

async function duelRun(dir, { verdictAnswer, failCheckFor, plan = PLAN, cfg = {}, features = [] } = {}) {
  const store = memoryStore(), global = memoryStore(), hooks = createHooks(), builds = [], judged = [];
  require('../src/features').wire(features, hooks);
  if (failCheckFor) hooks.on('result', ctx => { if (ctx.step.phase === 'work' && ctx.profile.id === failCheckFor) ctx.result.checkResult = { exit: 1, tail: 'boom' }; });
  const run = async (p, prompt, opts) => {
    if (/Assignment: PLAN/.test(prompt)) return ok(plan);
    if (/Assignment: BUILD/.test(prompt)) { builds.push({ id: p.id, cwd: opts.cwd, live: worktrees(dir) }); fs.writeFileSync(path.join(opts.cwd, 'out.txt'), 'by ' + p.id + '\n'); return ok({ report: 'Wrote out.txt via ' + p.id }); }
    if (/PICK THE BETTER BUILD/.test(prompt)) { judged.push({ id: p.id, prompt }); return { ...ok(verdictAnswer), touched: false }; }
    if (/Assignment: REVIEW/.test(prompt)) return { ...ok({ pass: true, evidence: 'ok' }), touched: false };
    return { ...ok({ pass: true, report: 'Good.', firstLook: '', deferred: [] }), touched: false };
  };
  const engine = createEngine({ store, global, run, hooks, now: () => NOW, emit: () => {},
    probe: async p => ({ installed: true, connected: true, windows: [], checkedAt: new Date(NOW).toISOString(), cli: p.cli }),
    config: () => ({ profiles: LIST, chains: roleChains(LIST), reserveAbove: 80, strictRoles: false, maxParallel: 3, autoResume: true, rolloverTokens: 0, extraRules: '', progressFile: '', idleMs: 0,
      packetBudget: 9000, handoffBudget: 6000, limitCooldownMs: 900000, maxAttempts: 3, chatRole: 'supervisor', useProjectRules: false, usageRefreshMs: 300000, ...cfg }) });
  await engine.launch(dir, { type: 'run', prompt: 'Make out.txt', mode: 'workflow', preference: 'auto' });
  return { engine, store, builds, judged, job: store.get('job:v2:' + dir), log: engine.log(dir) };
}

test('verdict and patch stats parse model output strictly', () => {
  assert.deepEqual(verdict('{"winner":"b","why":"Smaller change."}'), { winner: 'B', why: 'Smaller change.' });
  assert.deepEqual(verdict('Here:\n```json\n{"winner":"A"}\n```'), { winner: 'A', why: '' });
  assert.throws(() => verdict('{"winner":"C"}'));
  assert.throws(() => verdict('no json'));
  assert.deepEqual(stats('--- a/x\n+++ b/x\n@@\n-old\n+new\n+more\n context\n'), { add: 2, del: 1 });
});

test('best of two builds on two providers in separate worktrees; the reviewer\'s winner lands, the loser is discarded', async () => {
  const dir = repo();
  const { builds, judged, job, log, engine } = await duelRun(dir, { verdictAnswer: { winner: 'B', why: 'Cleaner change.' } });
  // The screen draws the race from the engine's view, so the view carries the duel (racetrack.js).
  const seen = engine.view(dir).job.workflow.packages[0];
  assert.equal(seen.duelInfo.b.profile, builds[1].id);
  assert.equal(seen.duelResult.winner, 'B');
  const track = require('../src/cli/racetrack').create().lines(engine.view(dir), { c: new Proxy({}, { get: () => s => s }), cols: 100, now: NOW });
  assert.match(track.join('\n'), /wins — Cleaner change\./);
  assert.equal(builds.length, 2);
  assert.notEqual(builds[0].cwd, builds[1].cwd);
  assert.ok(builds.every(b => b.cwd !== dir && /dualcode-worktrees/.test(b.cwd)));
  assert.equal(builds[1].live, 2);
  const clis = builds.map(b => LIST.find(p => p.id === b.id).cli);
  assert.equal(new Set(clis).size, 2, 'two different providers');
  assert.equal(judged.length, 1);
  assert.match(judged[0].prompt, /Build A \(/); assert.match(judged[0].prompt, /Build B \(/);
  assert.equal(fs.readFileSync(path.join(dir, 'out.txt'), 'utf8'), 'by ' + builds[1].id + '\n');
  assert.equal(worktrees(dir), 0);
  const pkg = job.workflow.packages[0];
  assert.equal(pkg.duelResult.winner, 'B');
  assert.equal(pkg.duelResult.why, 'Cleaner change.');
  assert.deepEqual(pkg.duelResult.sides.map(s => [s.files, s.add]), [[1, 1], [1, 1]]);
  assert.equal(pkg.by, builds[1].id);
  assert.ok(log.some(e => /Winner: B/.test(e.text)));
  assert.equal(job.finished, true);
});

test('best of two skips the reviewer when only one build passes its done-check', async () => {
  const dir = repo();
  const { builds, judged, job } = await duelRun(dir, { failCheckFor: 'codex', verdictAnswer: { winner: 'A', why: 'unused' } });
  assert.equal(judged.length, 0);
  const keep = builds.find(b => b.id !== 'codex').id;
  assert.equal(fs.readFileSync(path.join(dir, 'out.txt'), 'utf8'), 'by ' + keep + '\n');
  assert.match(job.workflow.packages[0].duelResult.why, /Only this build passed/);
});

test('an unreadable verdict keeps the first build; one provider only builds once', async () => {
  const dir = repo();
  const { builds, job } = await duelRun(dir, { verdictAnswer: 'I like both.' });
  assert.equal(fs.readFileSync(path.join(dir, 'out.txt'), 'utf8'), 'by ' + builds[0].id + '\n');
  assert.equal(job.workflow.packages[0].duelResult.winner, 'A');
  const one = repo(), saved = LIST.splice(0, LIST.length, ...LIST.filter(p => p.cli === 'claude'));
  try {
    const r = await duelRun(one, { verdictAnswer: {} });
    assert.equal(r.builds.length, 1);
    assert.ok(r.log.some(e => /needs two different providers/.test(e.text)));
  } finally { LIST.splice(0, LIST.length, ...saved); }
});

test('the plan hook honours the lead\'s duel pick only at "max" for hard packages, and the task toggle marks code packages', async () => {
  const pk = (o = {}) => ({ kind: 'code', complexity: 'routine', ...o });
  const hooks = createHooks(); require('../src/features').wire([bestof], hooks);
  const w1 = (await hooks.run('plan', { workflow: { packages: [pk({ duel: true }), pk({ duel: true, complexity: 'hard' })] }, job: {}, cfg: { eco: 'balanced' }, cwd: '/x' })).workflow;
  assert.deepEqual(w1.packages.map(p => !!p.duel), [false, false]);
  const w2 = (await hooks.run('plan', { workflow: { packages: [pk({ duel: true }), pk({ duel: true, complexity: 'hard' })] }, job: {}, cfg: { eco: 'max' }, cwd: '/x' })).workflow;
  assert.deepEqual(w2.packages.map(p => !!p.duel), [false, true]);
  const w3 = (await hooks.run('plan', { workflow: { packages: [pk(), pk({ kind: 'docs' })] }, job: { duel: true }, cfg: { eco: 'eco' }, cwd: '/x' })).workflow;
  assert.deepEqual(w3.packages.map(p => !!p.duel), [true, false]);
});

// ——— queue ———
function fakeEngine(over = {}) {
  const store = memoryStore(), global = memoryStore(), launches = [], logs = [];
  let clock = NOW, job = null, running = false;
  const e = { store, global, launches, logs, jobRef: () => job, setJob: j => { job = j; }, setNow: t => { clock = t; }, now: () => clock,
    config: () => ({ profiles: LIST, chains: roleChains(LIST), reserveAbove: 80 }),
    isRunning: () => running, job: () => job,
    launch: async (cwd, m) => { launches.push(m); if (m.type === 'run') job = { goal: m.prompt, startedAt: clock + launches.length, finished: false, workflow: { phase: 'work' } }; },
    close: async () => { job.finished = true; }, addLog: (cwd, entry) => logs.push(entry), ...over };
  return e;
}
const q = (e, timers = []) => createQueue({ engine: e, now: e.now, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} });

test('queue runs tasks one at a time in order, survives a reload and reports the outcome with history links', async () => {
  const dir = '/w', e = fakeEngine(), Q = q(e);
  for (const t of ['one', 'two', 'three']) await Q.add(dir, { prompt: t });
  await Q.move(dir, Q.load(dir).items[2].id, -1); // three before two
  assert.deepEqual(Q.load(dir).items.map(i => i.prompt), ['one', 'three', 'two']);
  await Q.remove(dir, Q.load(dir).items[1].id); // drop three
  await Q.add(dir, { prompt: 'four' });
  await Q.start(dir);
  assert.deepEqual(e.launches.map(l => l.prompt), ['one']);
  // Window reload: a new queue object over the same store continues the open task instead of starting another one.
  const Q2 = q(e);
  await Q2.pump(dir);
  assert.deepEqual(e.launches.map(l => l.type), ['run', 'resume']);
  e.jobRef().finished = true;
  await Q2.settled(dir, e.jobRef());
  assert.deepEqual(e.launches.map(l => l.prompt || l.type), ['one', 'resume', 'two']);
  e.jobRef().finished = true; e.jobRef().workflow.phase = 'blocked'; e.jobRef().result = 'Needs a key.';
  await Q2.settled(dir, e.jobRef());
  assert.equal(e.launches.at(-1).prompt, 'four');
  e.jobRef().finished = true; e.jobRef().workflow.phase = 'done';
  await Q2.settled(dir, e.jobRef());
  assert.equal(e.logs.length, 1);
  assert.match(e.logs[0].text, /^Queue finished: 3 tasks · 2 done · 1 blocked$/);
  assert.deepEqual(e.logs[0].queue.map(i => i.status), ['done', 'blocked', 'done']);
  assert.ok(e.logs[0].queue.every(i => /^h\d+$/.test(i.historyId)));
  assert.equal(Q2.load(dir).running, false);
  assert.deepEqual(Q2.load(dir).items, []);
});

test('queue waits for the earliest reset when no account has room, then continues by itself', async () => {
  const dir = '/w', e = fakeEngine(), timers = [], Q = q(e, timers);
  const reset = new Date(NOW + 3 * 36e5).toISOString();
  const full = (cli, account) => ({ installed: true, connected: true, windows: [{ id: 's', label: 'Current session', usedPercent: 100, appliesTo: 'all', resetsAt: reset }] });
  const accts = {}; for (const p of LIST) accts[p.account] = full(p.cli);
  await e.global.update('accounts:v2', accts);
  await Q.add(dir, { prompt: 'late' });
  await Q.start(dir);
  assert.equal(e.launches.length, 0);
  assert.equal(Q.load(dir).waitUntil, NOW + 3 * 36e5);
  assert.ok(timers.at(-1).ms >= 3 * 36e5);
  e.setNow(NOW + 3 * 36e5 + 2000);
  await e.global.update('accounts:v2', {});
  await timers.at(-1).fn();
  assert.deepEqual(e.launches.map(l => l.prompt), ['late']);
  assert.equal(Q.load(dir).waitUntil, 0);
});

test('queue pauses when the user stops a task and closes a failed one before moving on', async () => {
  const dir = '/w', e = fakeEngine(), Q = q(e);
  await Q.add(dir, { prompt: 'a' }); await Q.add(dir, { prompt: 'b' }); await Q.start(dir);
  e.jobRef().reason = 'Stopped. Everything up to the last finished step is saved; Resume continues from there.';
  await Q.settled(dir, e.jobRef());
  assert.equal(Q.load(dir).paused, true);
  assert.equal(e.launches.length, 1);
  await Q.start(dir); // resume the queue: continues the stopped task
  assert.equal(e.launches.at(-1).type, 'resume');
  e.jobRef().reason = 'Codex could not finish this step.';
  await Q.settled(dir, e.jobRef());
  assert.equal(Q.load(dir).items[0].status, 'blocked');
  assert.equal(e.launches.at(-1).prompt, 'b');
});

// ——— local models ———
const OLLAMA = 'NAME                ID              SIZE      MODIFIED\nllama3.2:latest     a80c4f17acd5    2.0 GB    3 weeks ago\nqwen2.5-coder:7b    2b0496514337    4.7 GB    2 days ago\n';

test('ollama adapter runs `ollama run <model>` on plain stdin text and cannot edit', () => {
  const a = ADAPTERS.ollama;
  assert.deepEqual(a.args({ model: 'qwen2.5-coder:7b' }, {}), ['run', 'qwen2.5-coder:7b', '--nowordwrap']);
  assert.equal(a.stdinPrompt, true); assert.equal(a.plain, true); assert.equal(a.edits, false);
  assert.match(ADAPTERS.lmstudio.args({ model: 'm', env: { LMSTUDIO_URL: 'http://h:1/v1' } }, {}).join(' '), /lmstudio-cli\.js --model m --url http:\/\/h:1\/v1/);
});

test('ollama list parses into a model catalog and is cached', async () => {
  assert.deepEqual(parseOllama(OLLAMA).map(m => [m.id, m.note]), [['llama3.2:latest', 'Local · 2.0 GB'], ['qwen2.5-coder:7b', 'Local · 4.7 GB']]);
  assert.throws(() => parseOllama('Error: could not connect'));
  _reset();
  const seen = [];
  const c = await catalog('ollama', { run: async (bin, args) => { seen.push([bin, args]); return OLLAMA; }, bin: 'ollama' });
  assert.deepEqual(seen, [['ollama', ['list']]]);
  assert.equal(c.models.length, 2); assert.equal(c.fallback, null);
  _reset();
});

test('a local model reviews and chats but never takes a build step; the profile is hidden without the binary', () => {
  const none = profiles([], [], () => '');
  assert.ok(!none.some(p => p.cli === 'ollama'));
  const list = profiles([], [], c => (c === 'ollama' ? '/usr/bin/ollama' : '')); // defaults, only ollama installed
  const local = list.find(p => p.cli === 'ollama');
  assert.ok(local);
  const opts = { chains: roleChains(list), snapshots: {} };
  assert.ok(rank(list, { ...opts, role: 'reviewer', readOnly: true }).ranked.some(r => r.profile.cli === 'ollama'));
  const build = rank(list, { ...opts, role: 'reviewer', needsEdit: true, preference: local.id });
  assert.equal(build.ranked.length, 0);
  assert.match(build.skipped[0].why, /cannot edit/);
});
