'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const wf = require('../src/workflow');
const eco = require('../src/features/eco');
const est = require('../src/features/estimate');
const { profiles, roleChains } = require('../src/profiles');
const { rank } = require('../src/router');

const LIST = profiles([
  { id: 'opus', cli: 'claude', model: 'opus', roles: ['lead'] },
  { id: 'sonnet', cli: 'claude', model: 'sonnet', roles: ['supervisor', 'reviewer'] },
  { id: 'haiku', cli: 'claude', model: 'haiku', roles: ['worker'] },
  { id: 'codex', cli: 'codex', model: 'gpt-6.2-astra', roles: ['worker'] },
  { id: 'gem', cli: 'gemini', roles: ['worker'] }
]);
const chains = roleChains(LIST);
const pkg = (o = {}) => ({ goal: 'g', files: 'src/a.js', exclude: '-', check: 'npm test', kind: 'code', complexity: 'routine', difficulty: 'normal', risk: 'normal', status: 'work', failures: 0, scope: null, dependencies: [], ...o });
const ctxFor = (dial, p, step, extra = {}) => {
  const job = { mode: 'workflow', preference: 'auto', workflow: { packages: [p] } };
  const role = step.role || 'worker';
  const { ranked } = rank(LIST, { role, chains, ...(extra.rank || {}) });
  return { step: { phase: 'work', role, index: 0, ...step }, job, cfg: { eco: dial, chains, efforts: extra.efforts || {} }, profile: ranked[0].profile, ranked };
};

test('plan parse keeps difficulty and risk, defaults to normal', () => {
  const w = wf.createWorkflow('Goal');
  const plan = { packages: [{ goal: 'a', files: 'f', check: 'c', difficulty: 'easy', risk: 'high' }, { goal: 'b', files: 'f', check: 'c', difficulty: 'wild', risk: 5 }] };
  const s = wf.advance(w, plan, { id: 'plan', phase: 'plan', role: 'lead' });
  assert.deepEqual(s.packages.map(p => [p.difficulty, p.risk]), [['easy', 'high'], ['normal', 'normal']]);
});

test('effort follows difficulty and risk per dial; max leaves it alone; user effort wins', () => {
  const r = (dial, p, step, extra) => { const c = ctxFor(dial, p, step, extra); eco.hooks.route(c); return c; };
  assert.equal(r('balanced', pkg({ difficulty: 'easy' }), {}).profile.effort, 'low');
  assert.equal(r('balanced', pkg({ difficulty: 'hard' }), { role: 'worker' }).profile.effort, 'high');
  assert.equal(r('balanced', pkg(), {}).profile.effort || undefined, undefined, 'normal stays as configured');
  assert.equal(r('eco', pkg(), {}).profile.effort, 'low');
  assert.equal(r('eco', pkg({ difficulty: 'hard' }), {}).profile.effort, 'medium');
  const max = r('max', pkg({ difficulty: 'easy' }), {});
  assert.equal(max.profile.effort || undefined, undefined); assert.equal(max.note, undefined);
  const rev = r('eco', pkg({ risk: 'low' }), { phase: 'review', role: 'reviewer' });
  assert.equal(rev.profile.effort, 'low');
  assert.equal(r('eco', pkg({ risk: 'high' }), { phase: 'review', role: 'reviewer' }).profile.effort, 'high');
  assert.equal(r('balanced', pkg({ risk: 'normal' }), { phase: 'review', role: 'reviewer' }).profile.effort || undefined, undefined);
  const c = r('eco', pkg({ difficulty: 'easy' }), {});
  assert.match(c.note, /^eco: .*low effort \(easy\)$/);
  // explicit effort (profile or per-role) always wins
  const own = ctxFor('eco', pkg(), {}); own.profile = { ...own.profile, effort: 'xhigh' }; eco.hooks.route(own);
  assert.equal(own.profile.effort, 'xhigh');
  const gemini = ctxFor('eco', pkg(), {}, {}); gemini.ranked = gemini.ranked.filter(x => x.profile.id === 'gem'); gemini.profile = gemini.ranked[0].profile; eco.hooks.route(gemini);
  assert.equal(gemini.profile.effort || '', '', 'no catalog: effort left alone');
});

test('effort snaps to the nearest level the model supports', () => {
  assert.equal(eco.nearest({ cli: 'claude', model: 'haiku' }, 'low'), 'low');
  assert.equal(eco.nearest({ cli: 'codex', model: 'unknown-model' }, 'xhigh'), 'high');
  assert.equal(eco.nearest({ cli: 'gemini', model: '' }, 'low'), undefined);
});

test('cascade starts on the cheapest worker, moves one tier up after a rejection, never picks excluded profiles', () => {
  const first = ctxFor('eco', pkg({ difficulty: 'easy' }), {});
  eco.hooks.route(first);
  assert.equal(first.profile.id, 'haiku');
  const again = ctxFor('eco', pkg({ difficulty: 'easy', failures: 1 }), {});
  eco.hooks.route(again);
  assert.equal(again.profile.id, 'gem', 'one cost tier up, still inside the worker chain');
  assert.equal(eco.wantedEffort('eco', { phase: 'work' }, pkg({ difficulty: 'easy', failures: 1 })), 'medium', 'one effort level up');
  assert.equal(eco.wantedEffort('eco', { phase: 'work' }, pkg({ failures: 5 })), 'high');
  assert.match(again.note, /moved up after review/);
  // haiku is out (limit hit): the router excluded it, so it is never chosen
  const out = ctxFor('eco', pkg({ difficulty: 'easy' }), {}, { rank: { exclude: new Set(['haiku']) } });
  eco.hooks.route(out);
  assert.notEqual(out.profile.id, 'haiku');
  // balanced cascades only for easy packages; hard packages never cascade
  const norm = ctxFor('balanced', pkg(), {}); const before = norm.profile.id; eco.hooks.route(norm);
  assert.equal(norm.profile.id, before);
  const hard = ctxFor('eco', pkg({ difficulty: 'hard' }), {}); const hb = hard.profile.id; eco.hooks.route(hard);
  assert.equal(hard.profile.id, hb);
  assert.deepEqual([['claude', 'haiku'], ['claude', 'opus'], ['codex', 'gpt-6.1-luna'], ['codex', 'gpt-6.2-astra'], ['gemini', 'gemini-2.5-flash'], ['gemini', 'gemini-pro'], ['codex', 'x']].map(([cli, model]) => eco.costRank({ cli, model })), [1, 3, 1, 3, 1, 2, 2]);
});

test('review prompt carries the package diff (tracked and untracked), capped', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-eco-'));
  const g = (...a) => cp.execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  g('init', '-q'); g('config', 'user.email', 'a@b.c'); g('config', 'user.name', 'a');
  fs.writeFileSync(path.join(dir, 'a.js'), 'one\n'); g('add', '.'); g('commit', '-qm', 'init');
  fs.writeFileSync(path.join(dir, 'a.js'), 'one\ntwo changed\n');
  fs.writeFileSync(path.join(dir, 'b.js'), 'brand new file\n');
  const job = { mode: 'workflow', workflow: { packages: [pkg({ files: 'a.js, b.js' })] } };
  const ctx = (dial, phase = 'review') => ({ step: { phase, index: 0 }, job, cfg: { eco: dial }, cwd: dir, text: 'PROMPT' });
  const c = ctx('eco'); await eco.hooks.prompt(c);
  assert.match(c.text, /two changed/); assert.match(c.text, /brand new file/); assert.match(c.text, /open other files only if the diff is not enough/);
  for (const [d, ph] of [['max', 'review'], ['eco', 'work']]) { const x = ctx(d, ph); await eco.hooks.prompt(x); assert.equal(x.text, 'PROMPT'); }
  fs.writeFileSync(path.join(dir, 'a.js'), 'x'.repeat(30000));
  const big = await eco.packageDiff(dir, pkg({ files: 'a.js' }));
  assert.ok(big.length < 12300 && /diff cut at 12000/.test(big));
  assert.equal(await eco.packageDiff(dir, pkg({ files: 'something vague' })), '');
  fs.rmSync(dir, { recursive: true });
});

test('tiny easy packages merge; overlaps, custom roles and hard work stay apart', () => {
  const w = { packages: [pkg({ goal: 'A', files: 'a.js', difficulty: 'easy' }), pkg({ goal: 'B', files: 'b.js', difficulty: 'easy', dependencies: [0] }),
    pkg({ goal: 'C', files: 'c.js, d.js', difficulty: 'easy', dependencies: [0, 1], risk: 'high' }), pkg({ goal: 'D', files: 'e.js', difficulty: 'easy', dependencies: [0, 1, 2] }),
    pkg({ goal: 'E', files: 'src/', difficulty: 'hard', dependencies: [0, 1, 2, 3] })] };
  const m = eco.mergeTiny(w);
  assert.deepEqual(m.packages.map(p => p.goal), ['A · B · C', 'D', 'E']);
  assert.equal(m.packages[0].risk, 'high');
  assert.deepEqual(m.packages.map(p => p.dependencies), [[], [0], [0, 1]]);
  const ctx = { workflow: w, cfg: { eco: 'max' } }; eco.hooks.plan(ctx); assert.equal(ctx.workflow.packages.length, 5);
  const e = { workflow: w, cfg: { eco: 'eco' } }; eco.hooks.plan(e); assert.equal(e.workflow.packages.length, 3);
  const keep = eco.mergeTiny({ packages: [pkg({ files: 'a.js', difficulty: 'easy' }), pkg({ files: 'a.js', difficulty: 'easy' }), pkg({ files: 'b.js', difficulty: 'easy', role: 'docs' }), pkg({ files: 'c.js, d.js, e.js', difficulty: 'easy' })] });
  assert.equal(keep.packages.length, 4);
});

test('estimator: defaults, history averages, dial factors and percent-of-session', () => {
  const packages = [{ complexity: 'routine' }, { complexity: 'hard' }];
  const base = est.estimate({ packages, dial: 'balanced' });
  assert.equal(base.packages, 2); assert.equal(base.steps, 6);
  assert.ok(base.accounts.length === 0 || base.accounts.every(a => a.pct === null));
  const eco_ = est.estimate({ packages, dial: 'eco' }), max = est.estimate({ packages, dial: 'max' });
  assert.ok(eco_.tokens < base.tokens && base.tokens < max.tokens);
  assert.equal(est.saving('eco'), 38); assert.equal(est.saving('max'), 0);
  const avg = est.roleAverages({ haiku: { turns: 4, input: 1000, output: 3000, cacheRead: 0, cacheWrite: 0, durationMs: 8 * 60000 } }, { worker: ['haiku'], reviewer: ['x'] });
  assert.deepEqual(avg.worker, { tokens: 1000, minutes: 2 }); assert.equal(avg.reviewer, null);
  const r = est.ratios([{ cost: { tokens: { read: 100000, cached: 100000, written: 10000 }, accounts: [{ account: 'Claude', deltas: [{ label: 'Current session', delta: 4, reset: false }] }] } }, { cost: null }]);
  assert.ok(Math.abs(r.claude - 4 / 20000) < 1e-12);
  const withPct = est.estimate({ packages: [{ complexity: 'routine' }], dial: 'balanced', roleAccounts: { lead: 'claude', worker: 'claude', reviewer: 'claude' }, ratio: { claude: 4 / 20000 }, averages: { lead: { tokens: 10000, minutes: 1 }, worker: { tokens: 10000, minutes: 1 }, reviewer: { tokens: 10000, minutes: 1 } } });
  assert.deepEqual(withPct.accounts, [{ account: 'claude', pct: 8 }]);
});

test('view hook exposes the dial and the estimate; setting message validates', async () => {
  const v = { chains, profiles: LIST.map(p => ({ id: p.id, account: p.account })), stats: {} };
  eco.hooks.view({ view: v, cwd: '/w', cfg: { eco: 'eco' }, history: [], job: { workflow: { phase: 'approve', packages: [pkg()] } } });
  assert.equal(v.ext.eco.dial, 'eco'); assert.equal(v.ext.eco.savings.base, 0, 'no savings claimed without Max tasks to compare');
  assert.ok(v.ext.eco.estimate.eco.minutes <= v.ext.eco.estimate.max.minutes);
  const calls = [];
  const vscode = { ConfigurationTarget: { Global: 1 }, workspace: { getConfiguration: () => ({ update: async (...a) => calls.push(a) }) } };
  await eco.messages['eco:set']({ value: 'nope' }, { vscode, pushState() {} });
  await eco.messages['eco:set']({ value: 'eco' }, { vscode, pushState() {} });
  assert.deepEqual(calls, [['eco', 'eco', 1]]);
});

test('engine runs with the eco hooks: merged plan, cheapest worker first, route line shows the policy', async () => {
  const { createEngine } = require('../src/engine');
  const { createHooks } = require('../src/hooks');
  const m = new Map(), store = { get: (k, d) => (m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : d), update: async (k, v) => { m.set(k, JSON.parse(JSON.stringify(v))); } };
  const hooks = createHooks();
  for (const [p, fn] of Object.entries(eco.hooks)) hooks.on(p, fn);
  const plan = { summary: 's', packages: [{ goal: 'A', files: 'a.js', exclude: '-', check: 'c', difficulty: 'easy' }, { goal: 'B', files: 'b.js', exclude: '-', check: 'c', difficulty: 'easy' }] };
  const calls = [];
  const ok = a => ({ ok: true, answer: JSON.stringify(a), usage: {}, commands: 0, durationMs: 5, windows: [], touched: false });
  const run = async (p, prompt) => {
    const phase = /Assignment: PLAN/.test(prompt) ? 'plan' : /Assignment: BUILD/.test(prompt) ? 'work' : /Assignment: REVIEW/.test(prompt) ? 'review' : 'final';
    calls.push(phase + ':' + p.id);
    return ok(phase === 'plan' ? plan : phase === 'work' ? { report: 'done' } : phase === 'review' ? { pass: true, evidence: 'ok' } : { pass: true, report: 'fine' });
  };
  const global = { get: (k, d) => d, update: async () => {} };
  const engine = createEngine({ hooks, store, global, run, probe: async p => ({ installed: true, connected: true, windows: [], cli: p.cli }), git: async () => [],
    now: () => Date.UTC(2030, 0, 1), setTimer: () => 0, clearTimer() {},
    config: () => ({ profiles: LIST, chains, reserveAbove: 80, maxParallel: 3, autoResume: true, rolloverTokens: 0, extraRules: '', progressFile: '', idleMs: 0, packetBudget: 9000, handoffBudget: 6000, limitCooldownMs: 9e5, maxAttempts: 3, chatRole: 'supervisor', useProjectRules: false, usageRefreshMs: 3e5, eco: 'eco' }) });
  await engine.launch('/w', { type: 'run', prompt: 'Goal', mode: 'workflow', preference: 'auto' });
  assert.deepEqual(calls, ['plan:opus', 'work:haiku', 'review:sonnet', 'final:opus'], 'two tiny packages became one, built on the cheapest worker');
  const routes = engine.log('/w').filter(e => e.kind === 'route').map(e => e.text);
  assert.ok(routes.some(t => /eco: cheapest suitable first, low effort \(easy\)/.test(t)), routes.join('\n'));
});

test('eco savings are measured against at least 3 Max tasks in this folder', () => {
  const { measured } = require('../src/features/eco');
  assert.deepEqual(measured([{ dial: 'max', per: 100 }, { dial: 'max', per: 200 }]), { base: 0, baseTasks: 2 });
  assert.deepEqual(measured([{ dial: 'max', per: 100 }, { dial: 'max', per: 200 }, { dial: 'max', per: 300 }, { dial: 'eco', per: 50 }]), { base: 200, baseTasks: 3 });
});
