'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine } = require('../src/engine');
const { createHooks } = require('../src/hooks');
const { profiles, roleChains } = require('../src/profiles');
const T = require('../src/features/tokens');

const store = () => { const m = new Map(); return { get: (k, d) => (m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : d), update: async (k, v) => { m.set(k, JSON.parse(JSON.stringify(v))); }, m }; };
const LIST = profiles([
  { id: 'opus', cli: 'claude', model: 'opus', roles: ['lead', 'reviewer'] },
  { id: 'codex', cli: 'codex', roles: ['worker', 'reviewer'] }]);
const PLAN = { summary: 'Two.', packages: [{ goal: 'A', files: 'a', exclude: '-', check: 'npm test' }, { goal: 'B', files: 'b', exclude: '-', check: 'npm test' }] };
const ok = (a, usage = { input: 100, output: 50, cacheRead: 400, cacheWrite: 10 }) => ({ ok: true, answer: JSON.stringify(a), usage, commands: 0, durationMs: 60000, windows: [], touched: false });
const run = async (p, prompt) => /Assignment: PLAN/.test(prompt) ? ok(PLAN, { input: 1000, output: 500, cacheRead: 0, cacheWrite: 0 }) : /Assignment: BUILD/.test(prompt) ? ok({ report: 'Done.' }) : /Assignment: REVIEW/.test(prompt) ? ok({ pass: true, evidence: 'ok' }) : ok({ pass: true, report: 'All good.', firstLook: '', deferred: [] });

function setup({ probe, vscode } = {}) {
  const st = store(), global = store(), hooks = createHooks();
  for (const [p, fn] of Object.entries(T.hooks)) hooks.on(p, fn);
  const now = () => Date.UTC(2030, 0, 1, 10);
  const engine = createEngine({ store: st, global, run, now, hooks, probe: probe || (async p => ({ installed: true, connected: true, windows: [], checkedAt: new Date(now()).toISOString(), cli: p.cli })),
    git: async () => ['M a'], config: () => ({ profiles: LIST, chains: roleChains(LIST), reserveAbove: 99, strictRoles: false, maxParallel: 1, autoResume: false, rolloverTokens: 0, extraRules: '', progressFile: '', idleMs: 0, packetBudget: 9000, handoffBudget: 6000, limitCooldownMs: 9e5, maxAttempts: 3, chatRole: 'supervisor', useProjectRules: false, usageRefreshMs: 300000 }),
    setTimer: () => 1, clearTimer: () => {} });
  T.activate({ engine, vscode });
  return { engine, st, global };
}

test('breakdown adds up the four token kinds, the cache hit rate and the three costliest steps', () => {
  const steps = [
    { phase: 'plan', profile: 'opus', label: 'Claude Opus', input: 1000, cacheRead: 0, cacheWrite: 0, output: 500 },
    { phase: 'work', index: 1, profile: 'codex', label: 'Codex', input: 100, cacheRead: 9000, cacheWrite: 400, output: 800 },
    { phase: 'review', index: 1, profile: 'opus', label: 'Claude Opus', input: 50, cacheRead: 100, cacheWrite: 0, output: 50 },
    { phase: 'final', profile: 'opus', label: 'Claude Opus', input: 10, cacheRead: 10, cacheWrite: 0, output: 5 }];
  const b = T.breakdown(steps);
  assert.deepEqual([b.fresh, b.cacheRead, b.cacheWrite, b.output], [1160, 9110, 400, 1355]);
  assert.equal(Math.round(b.hit * 100), 85);
  assert.deepEqual(b.top.map(t => t.label), ['Build 2 · Codex', 'Plan · Claude Opus', 'Review 2 · Claude Opus']);
  assert.equal(b.top[0].tokens, 10300);
});

test('a finished task carries its breakdown on the cost, per step', async () => {
  const { engine } = setup();
  await engine.launch('/w', { type: 'run', prompt: 'Go', mode: 'workflow', preference: 'auto' });
  const rep = engine.log('/w').find(e => e.kind === 'result');
  assert.ok(rep.cost.breakdown.steps >= 4);
  assert.equal(rep.cost.breakdown.top[0].label, "Plan · opus");
  assert.ok(rep.cost.breakdown.cacheRead > 0);
});

test('budget stops the task gracefully once the session window moves by the cap, and logs it', async () => {
  let used = 10;
  const probe = async p => ({ installed: true, connected: true, cli: p.cli, checkedAt: new Date().toISOString(),
    windows: p.cli === 'claude' ? [{ id: 'five_hour', label: 'Current session', appliesTo: 'all', usedPercent: (used += 3), resetsAt: new Date(Date.UTC(2030, 0, 1, 14)).toISOString() }] : [] });
  const { engine, st } = setup({ probe });
  await st.update('budget:v1:/w', { claude: 5 });
  await engine.launch('/w', { type: 'run', prompt: 'Go', mode: 'workflow', preference: 'auto' });
  const log = engine.log('/w');
  assert.ok(log.some(e => e.kind === 'warn' && /^Budget reached: Claude used \d+% of its session\. Resume to continue\.$/.test(e.text)), JSON.stringify(log.filter(e => e.kind === 'warn' || e.kind === 'error')));
  assert.ok(!log.some(e => e.kind === 'result'), 'no final report: the task stopped');
  assert.equal(engine.job('/w').finished, false);
  assert.equal(engine.view('/w').ext.tokens.budget[0].cap, 5);
});

test('budget status ignores accounts without a cap and handles a reset', () => {
  const job = { ext: { tokens: { budget: { claude: 10, codex: 0 } } }, cost: { start: { claude: { five_hour: 40 } }, resets: { claude: { five_hour: '2030-01-01T12:00:00Z' } } } };
  const w = (u, r) => ({ claude: { windows: [{ id: 'five_hour', label: 'Current session', usedPercent: u, resetsAt: r }] } });
  const prof = [{ account: 'claude', cli: 'claude', label: 'Opus' }];
  assert.deepEqual(T.budgetStatus(job, w(46, '2030-01-01T12:00:00Z'), prof).map(s => [s.name, s.used, s.cap]), [['Claude', 6, 10]]);
  assert.equal(T.budgetStatus(job, w(3, '2030-01-01T17:00:00Z'), prof)[0].used, 3, 'after a reset only the new window counts');
  job.ext.tokens.floor = { claude: 6 };
  assert.equal(T.budgetStatus(job, w(46, '2030-01-01T12:00:00Z'), prof)[0].used, 0, 'a resume starts a fresh allowance');
});

test('forecast: slope of the last 2 hours, reset handling, and not enough data', () => {
  const now = Date.UTC(2030, 0, 1, 12), m = 6e4, r = now + 3 * 36e5;
  const s = (min, u, reset = r) => [now - min * m, u, reset];
  assert.equal(T.forecast([s(60, 10), s(30, 11)], now).state, 'none', 'two samples');
  assert.equal(T.forecast([s(10, 10), s(5, 11), s(0, 12)], now).state, 'none', 'spans under 20 minutes');
  const fast = T.forecast([s(60, 20), s(30, 40), s(0, 60)], now); // 40% per hour
  assert.equal(fast.state, 'full');
  assert.equal(fast.at, now + 60 * m);
  assert.equal(T.forecast([s(60, 20), s(30, 21), s(0, 22)], now).state, 'safe', 'resets first');
  assert.equal(T.forecast([s(60, 50), s(30, 50), s(0, 50)], now).state, 'safe', 'flat');
  // A reset 40 minutes ago: only the samples after it count.
  const after = T.forecast([s(100, 90, now - 1), s(50, 95, now - 1), s(40, 2, r), s(20, 3, r), s(0, 4, r)], now);
  assert.equal(after.state, 'safe');
  assert.equal(after.points.length, 3);
});

test('usage samples are kept per window, capped at 200', async () => {
  const { engine, global } = setup();
  for (let i = 0; i < 230; i++) await T.hooks.usage({ account: 'claude', windows: [{ id: 'five_hour', usedPercent: i % 50 }], now: i * 60000 });
  assert.equal(global.get('tokens:samples:v1').claude.five_hour.length, 200);
  await T.hooks.usage({ account: 'claude', windows: [{ id: 'five_hour', usedPercent: 1 }], now: 229 * 60000 + 1000 });
  assert.equal(global.get('tokens:samples:v1').claude.five_hour.length, 200, 'too close to the last sample: skipped');
  assert.ok(engine);
});

const rec = (model, kind, ok, extra = {}) => ({ id: Math.random() + '', model, kind, ok, retries: ok ? 0 : 1, ms: 120000, tokens: 10000, ...extra });
test('scorecard aggregates per model and kind; suggestions need 5 packages and a clear lead', () => {
  const recs = [...Array(12).fill(0).map((_, i) => rec('codex', 'code', i < 11)), ...Array(6).fill(0).map((_, i) => rec('opus', 'code', i < 3)), ...Array(4).fill(0).map(() => rec('codex', 'visual', true))];
  const agg = T.aggregate(recs);
  assert.equal(agg.codex.n, 16);
  assert.equal(agg.codex.kinds.code.pass, 11);
  const label = id => id.toUpperCase();
  const s = T.suggest(agg, ['opus', 'codex'], label);
  assert.equal(s.length, 1);
  assert.equal(s[0].id, 'codex');
  assert.match(s[0].text, /CODEX passes 92% of code packages first try/);
  assert.deepEqual(T.suggest(agg, ['codex', 'opus'], label), [], 'already first');
  assert.deepEqual(T.suggest(T.aggregate(recs.slice(0, 4)), ['opus', 'codex'], label), [], 'fewer than 5 packages');
});

test('the task end records package outcomes into the scorecard', async () => {
  const { engine, st } = setup();
  await engine.launch('/w', { type: 'run', prompt: 'Go', mode: 'workflow', preference: 'auto' });
  const recs = st.get('tokens:score:v1:/w');
  assert.equal(recs.length, 2);
  assert.ok(recs.every(r => r.ok && r.model === 'codex' && r.kind === 'code' && r.tokens > 0));
  assert.equal(engine.view('/w').ext.tokens.score.rows[0].pass, 100);
});

test('self-tuning: eco raises effort one level for a weak kind, once per task, and never over an explicit effort', async () => {
  const { engine, st } = setup({ vscode: { workspace: { getConfiguration: () => ({ get: () => 'eco' }) } } });
  const bad = Array(6).fill(0).map((_, i) => rec('codex', 'visual', i < 3)); // 50%
  await st.update('tokens:score:v1:/w', bad);
  const job = { mode: 'workflow', ext: {}, workflow: { packages: [{ kind: 'visual' }, { kind: 'code' }] } };
  const codex = LIST.find(p => p.id === 'codex');
  const ctx = { step: { phase: 'work', index: 0 }, profile: codex, job, cwd: '/w' };
  await T.hooks.route(ctx);
  assert.equal(ctx.profile.effort, 'high');
  await T.hooks.route({ step: { phase: 'work', index: 0 }, profile: codex, job, cwd: '/w' });
  assert.equal(engine.log('/w').filter(e => /Eco raised effort for visual packages \(pass rate 50%\)/.test(e.text)).length, 1);
  const code = { step: { phase: 'work', index: 1 }, profile: codex, job, cwd: '/w' };
  await T.hooks.route(code);
  assert.equal(code.profile.effort, codex.effort, 'a kind with no history is untouched');
  const explicit = { step: { phase: 'work', index: 0 }, profile: { ...codex, effort: 'low' }, job: { ...job, ext: {} }, cwd: '/w' };
  await T.hooks.route(explicit);
  assert.equal(explicit.profile.effort, 'low');
  T.activate({ engine, vscode: { workspace: { getConfiguration: () => ({ get: () => 'max' }) } } });
  const max = { step: { phase: 'work', index: 0 }, profile: codex, job: { ...job, ext: {} }, cwd: '/w' };
  await T.hooks.route(max);
  assert.equal(max.profile.effort, codex.effort, 'max mode never tunes');
});

test('budget caps are validated per account', () => {
  assert.deepEqual(T.cleanCaps({ claude: '10', codex: 0, nope: 5, x: 500 }, [{ account: 'claude' }, { account: 'codex' }]), { claude: 10 });
});
