'use strict';
// Model pool, custom roles, per-role effort and the editable playbook. Fake CLIs and scripted runs only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEngine } = require('../src/engine');
const { profiles, roleChains, roleEfforts } = require('../src/profiles');
const { ADAPTERS } = require('../src/adapters');
const { cleanCustomRoles, entries } = require('../src/roles');
const { cleanPlaybook, DEFAULT_PLAYBOOK, workflowPrompt, directPrompt } = require('../src/playbook');
const { cleanRoles, cleanCustom } = require('../src/teamedit');
const { createWorkflow, nextSteps, advance, resumeWorkflow } = require('../src/workflow');
const T = require('../media/team');

const LIST = profiles([
  { id: 'opus', cli: 'claude', model: 'opus', roles: ['lead'] },
  { id: 'sonnet', cli: 'claude', model: 'sonnet', roles: ['supervisor', 'reviewer'] },
  { id: 'codex', cli: 'codex', roles: ['worker', 'reviewer', 'lead'] },
  { id: 'gemini', cli: 'gemini', roles: ['worker'] }
]);

// ——— pool ———
const CLIS = [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }, { id: 'gemini', label: 'Gemini CLI' }];
const POOL_PROFILES = [{ id: 'opus', label: 'Claude Opus', cli: 'claude', model: 'opus', account: 'claude', enabled: true },
  { id: 'codex', label: 'Codex', cli: 'codex', model: '', account: 'codex', enabled: true },
  { id: 'gemini', label: 'Gemini', cli: 'gemini', model: '', account: 'gemini', enabled: true }];
const CATS = {
  claude: { models: [{ id: 'fable', label: 'Fable', note: 'Newest.', efforts: ['low'] }, { id: 'opus', label: 'Opus', note: 'Deep.', efforts: ['low'] }] },
  codex: { models: [{ id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra', note: 'Default.', efforts: ['low', 'high'] }, { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', note: 'Newest.', efforts: ['low', 'high', 'xhigh'] }], fallback: { model: 'gpt-6.2-astra', effort: '' } }
};
const ACCOUNTS = { claude: { connected: true, installed: true }, codex: { connected: true, installed: true }, gemini: { connected: false, installed: true, compatible: false } };

test('pool: configured profiles first, then catalog models not set up, for connected CLIs only', () => {
  const groups = T.pool({ profiles: POOL_PROFILES, accounts: ACCOUNTS, clis: CLIS, cats: CATS, chain: ['opus'] });
  assert.deepEqual(groups.map(g => g.cli), ['claude', 'codex'], 'signed-out Gemini is not offered');
  const [claude, codex] = groups;
  assert.deepEqual(claude.configured.map(p => p.id), [], 'opus is already in the chain');
  assert.deepEqual(claude.fresh.map(m => m.id), ['fable'], 'opus is set up, so only fable is new');
  assert.deepEqual(codex.configured.map(p => p.id), ['codex']);
  assert.deepEqual(codex.fresh.map(m => m.id), ['gpt-6.3-astra'], 'the CLI default model counts as set up');
  assert.ok(codex.fresh[0].note, 'one-line note kept');
  assert.deepEqual(T.pool({ profiles: POOL_PROFILES, accounts: {}, clis: CLIS, cats: CATS, chain: [] }), [], 'nothing connected, nothing offered');
});

test('picking a catalog model creates exactly one profile with a unique id, then it is configured', () => {
  const have = POOL_PROFILES.slice();
  const made = T.profileFor('codex', CATS.codex.models[1], have, '');
  assert.equal(made.id, 'codex-gpt-6-3-astra');
  assert.equal(made.label, 'GPT-6.3-Astra');
  assert.deepEqual([made.cli, made.model, made.enabled], ['codex', 'gpt-6.3-astra', true]);
  assert.equal(T.profileFor('codex', CATS.codex.models[1], [...have, made], '').id, 'codex-gpt-6-3-astra-2');
  const after = T.pool({ profiles: [...have, { ...made, account: 'codex' }], accounts: ACCOUNTS, clis: CLIS, cats: CATS, chain: [] });
  assert.equal(after[1].fresh.length, 0, 'it is now a configured profile, not a catalog row');
  assert.ok(after[1].configured.some(p => p.id === made.id));
});

// ——— chains and effort ———
test('legacy string chains are unchanged; entries add an effort override', () => {
  const legacy = roleChains(LIST, { lead: ['opus', 'codex'], worker: ['gemini'] });
  assert.deepEqual(legacy.lead, ['opus', 'codex']);
  assert.deepEqual(roleEfforts({ lead: ['opus', 'codex'] }), {});
  const mixed = { lead: ['opus', { profile: 'codex', effort: 'HIGH' }, { profile: 'ghost' }, 'opus'] };
  assert.deepEqual(roleChains(LIST, mixed).lead, ['opus', 'codex'], 'ghost dropped, duplicates collapsed');
  assert.deepEqual(roleEfforts(mixed), { lead: { codex: 'high' } });
  assert.deepEqual(cleanRoles({ lead: ['opus', { profile: 'codex', effort: 'high' }, 'ghost'] }, LIST).lead, ['opus', { profile: 'codex', effort: 'high' }]);
  assert.deepEqual(entries(['a', { profile: 'b', effort: 'low' }]), [{ id: 'a', effort: '' }, { id: 'b', effort: 'low' }]);
});

test('a chain can mix providers', () => {
  const c = roleChains(LIST, { reviewer: ['sonnet', 'codex', 'gemini'] });
  assert.deepEqual(c.reviewer.map(id => LIST.find(p => p.id === id).cli), ['claude', 'codex', 'gemini']);
});

test('adapters take the effort override: claude --effort and codex -c model_reasoning_effort', () => {
  const claude = ADAPTERS.claude.args({ ...LIST[0], effort: 'xhigh' }, { prompt: 'x' });
  assert.equal(claude[claude.indexOf('--effort') + 1], 'xhigh');
  const codex = ADAPTERS.codex.args({ ...LIST[2], effort: 'high' }, { prompt: 'x' });
  assert.ok(codex.includes('model_reasoning_effort=high') && codex[codex.indexOf('model_reasoning_effort=high') - 1] === '-c');
});

// ——— engine ———
function memoryStore() {
  const m = new Map();
  return { get: (k, d) => (m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : d), update: async (k, v) => { m.set(k, JSON.parse(JSON.stringify(v))); }, m };
}
const ok = answer => ({ ok: true, answer: typeof answer === 'string' ? answer : JSON.stringify(answer), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, commands: 0, durationMs: 1, windows: [], touched: false });
const SEC = { id: 'security', name: 'Security reviewer', does: 'Looks for injection and leaked secrets.', kind: 'check', chain: ['codex'] };
const DOCS = { id: 'docs', name: 'Docs writer', does: 'Writes README and CHANGELOG text.', kind: 'build', chain: ['gemini'] };
const PLAN = (role) => ({ summary: 's', packages: [{ goal: 'Parser', files: 'src/p.js', exclude: '-', check: 'npm test', ...(role ? { role } : {}) }] });

function rig({ plan, check, cfg = {}, customRoles = [SEC, DOCS], configured = {}, crash } = {}) {
  const calls = [];
  const run = async (p, prompt, opts) => {
    const isCheck = /Role: SECURITY REVIEWER/.test(prompt);
    const phase = /Assignment: PLAN/.test(prompt) ? 'plan' : /Assignment: BUILD/.test(prompt) ? 'work' : /Assignment: REVIEW/.test(prompt) ? (isCheck ? 'check' : 'review') : /Assignment: FINAL/.test(prompt) ? 'final' : 'direct';
    calls.push({ profile: p.id, effort: p.effort, phase, prompt, readOnly: opts.readOnly });
    const n = calls.filter(c => c.phase === phase).length;
    if (phase === 'plan') return ok(plan || PLAN());
    if (phase === 'work') return ok({ report: 'Built it.' });
    if (phase === 'review') return ok({ pass: true, evidence: 'npm test passes.' });
    if (phase === 'check') return crash?.(n) || ok(check ? check(n) : { pass: true, evidence: 'No secrets found.' });
    return ok({ pass: true, report: 'All verified.', firstLook: 'x' });
  };
  const store = memoryStore(), global = memoryStore();
  const cleaned = cleanCustomRoles(customRoles);
  const engine = createEngine({
    store, global, run, now: () => Date.UTC(2030, 0, 1, 10), emit: () => {},
    probe: async p => ({ installed: true, connected: true, windows: [], cli: p.cli }), git: async () => [],
    config: () => ({ profiles: LIST, chains: roleChains(LIST, configured, cleaned), efforts: roleEfforts(configured, cleaned), customRoles: cleaned,
      reserveAbove: 80, strictRoles: false, maxParallel: 3, autoResume: false, rolloverTokens: 0, extraRules: '', progressFile: '', idleMs: 0,
      packetBudget: 9000, handoffBudget: 6000, limitCooldownMs: 900000, maxAttempts: 3, chatRole: 'supervisor', useProjectRules: false, usageRefreshMs: 300000, ...cfg }),
    setTimer: () => 1, clearTimer: () => {}
  });
  return { engine, calls, store };
}
const go = engine => engine.launch('/w', { type: 'run', prompt: 'Goal', mode: 'workflow', preference: 'auto' });

test('a chain entry effort reaches the runner and beats the profile effort', async () => {
  const r = rig({ customRoles: [], configured: { lead: [{ profile: 'opus', effort: 'xhigh' }], worker: ['codex'] }, cfg: {} });
  await go(r.engine);
  assert.equal(r.calls.find(c => c.phase === 'plan').effort, 'xhigh');
  assert.equal(r.calls.find(c => c.phase === 'work').effort, '', 'no override → the profile\'s own effort');
  assert.match(r.engine.log('/w').find(e => e.kind === 'route' && e.phase === 'plan').text, /xhigh effort/);
});

test('a package with a custom build role goes to that role\'s chain and carries its brief', async () => {
  const r = rig({ plan: PLAN('docs') });
  await go(r.engine);
  const plan = r.calls.find(c => c.phase === 'plan').prompt;
  assert.match(plan, /docs \(Docs writer\): Writes README and CHANGELOG text\./, 'the lead sees the builder roles');
  assert.match(plan, /"role": "<builder role id>"/);
  assert.match(plan, /Security reviewer \(Looks for injection/, 'and the check roles');
  const work = r.calls.find(c => c.phase === 'work');
  assert.equal(work.profile, 'gemini', 'routed to the custom chain, not the complexity tier');
  assert.match(work.prompt, /Your specialty as Docs writer: Writes README and CHANGELOG text\./);
  assert.match(r.engine.log('/w').find(e => e.kind === 'route' && e.phase === 'work').text, /first choice for Docs writer/);
  assert.equal(r.engine.view('/w').job.workflow.packages[0].role, 'docs');
});

test('an unknown role id in the plan is ignored and routing stays normal', async () => {
  const r = rig({ plan: PLAN('ghost') });
  await go(r.engine);
  assert.equal(r.engine.view('/w').job.workflow.packages[0].role, '');
  assert.equal(r.calls.find(c => c.phase === 'work').profile, 'codex', 'routine → worker chain head');
  assert.match(r.calls.find(c => c.phase === 'work').prompt, /Role: WORKER/);
});

test('a check role reviews after the reviewer; approval verifies the package', async () => {
  const r = rig();
  await go(r.engine);
  const order = r.calls.map(c => c.phase);
  assert.deepEqual(order, ['plan', 'work', 'review', 'check', 'final']);
  const chk = r.calls.find(c => c.phase === 'check');
  assert.equal(chk.profile, 'codex');
  assert.equal(chk.readOnly, true);
  assert.match(chk.prompt, /Your focus as Security reviewer: Looks for injection and leaked secrets\./);
  assert.match(chk.prompt, /Do not edit files/);
  const pkg = r.engine.view('/w').job.workflow.packages[0];
  assert.equal(pkg.status, 'done');
  assert.deepEqual(pkg.notes.map(n => [n.name, n.evidence]), [['Security reviewer', 'No secrets found.']]);
  const lines = r.engine.log('/w').filter(e => e.phase === 'review').map(e => e.text);
  assert.ok(lines.some(t => /^Security reviewer · Verified: No secrets found\./.test(t)), lines.join('|'));
  assert.ok(r.engine.log('/w').some(e => e.kind === 'route' && /first choice for Security reviewer/.test(e.text)));
});

test('a check role rejection sends the package back with its notes, then re-verifies', async () => {
  const r = rig({ check: n => (n === 1 ? { pass: false, evidence: 'The token is logged in plain text.' } : { pass: true, evidence: 'Fixed.' }) });
  await go(r.engine);
  assert.deepEqual(r.calls.map(c => c.phase), ['plan', 'work', 'review', 'check', 'work', 'review', 'check', 'final']);
  const retry = r.calls.filter(c => c.phase === 'work')[1];
  assert.match(retry.prompt, /Security reviewer: The token is logged in plain text\./, 'the retry sees the check\'s notes');
  const wf = r.engine.view('/w').job.workflow;
  assert.equal(wf.packages[0].status, 'done');
  assert.equal(wf.packages[0].failures, 1);
  assert.ok(r.engine.log('/w').some(e => e.kind === 'warn' && /Security reviewer · Review found problems: The token is logged/.test(e.text)));
});

test('workflow state remembers passed checks across a resume (JSON round trip)', () => {
  let s = createWorkflow('Goal', { roles: { build: [], check: [SEC, { id: 'perf', name: 'Perf', does: 'Slow paths.' }] } });
  s = advance(s, PLAN(), nextSteps(s)[0]);
  s = advance(s, { report: 'ok' }, nextSteps(s)[0]);
  s = advance(s, { pass: true, evidence: 'fine' }, nextSteps(s)[0]);
  let step = nextSteps(s)[0];
  assert.deepEqual([step.phase, step.custom, step.check], ['review', 'security', true]);
  s = advance(s, { pass: true, evidence: 'clean' }, step);
  s = JSON.parse(JSON.stringify(s)); // checkpoint → restart
  step = nextSteps(s)[0];
  assert.equal(step.custom, 'perf', 'security already passed; only perf is left');
  assert.deepEqual(s.packages[0].checked, ['security']);
  assert.equal(s.packages[0].status, 'review');
  assert.throws(() => advance(s, { pass: true, evidence: 'x' }, { ...step, id: 'stale' }), /Stale/);
  // a rejection at the second check resets verification and counts as a failed review
  const failed = advance(s, { pass: false, evidence: 'slow' }, step);
  assert.deepEqual([failed.packages[0].status, failed.packages[0].failures, failed.packages[0].verified, failed.packages[0].checked], ['work', 1, false, []]);
  assert.equal(resumeWorkflow(failed).packages[0].status, 'work');
  s = advance(s, { pass: true, evidence: 'ok' }, step);
  assert.equal(s.packages[0].status, 'done');
});

test('a custom builder serves a package until the escalation ladder moves it up', () => {
  let s = createWorkflow('Goal', { roles: { build: [DOCS], check: [] } });
  s = advance(s, PLAN('docs'), nextSteps(s)[0]);
  assert.equal(nextSteps(s)[0].custom, 'docs');
  s.packages[0].failures = 2;
  assert.equal(nextSteps(s)[0].custom, undefined, 'after two failures normal escalation takes over');
});

// ——— playbook ———
test('the playbook setting reaches every prompt; the default is the shipped five; the safety rule is always sent', () => {
  const custom = [{ title: 'House style', text: 'Use tabs.' }];
  const wf = workflowPrompt({ phase: 'work', role: 'worker', packet: '{}', playbook: custom });
  assert.match(wf, /House style: Use tabs\./);
  assert.doesNotMatch(wf, /Quality:/);
  assert.match(directPrompt({ request: 'Hi', playbook: custom }), /House style: Use tabs\./);
  assert.match(workflowPrompt({ phase: 'work', role: 'worker', packet: '{}' }), /Quality: The result must hold up/);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.deepEqual(pkg.contributes.configuration.properties['dualcode.playbook'].default, DEFAULT_PLAYBOOK);
  assert.equal(DEFAULT_PLAYBOOK.length, 5);
  for (const pb of [[], custom, undefined]) {
    const wf2 = workflowPrompt({ phase: 'work', role: 'worker', packet: '{}', playbook: pb }), d2 = directPrompt({ request: 'Hi', playbook: pb });
    for (const t of [wf2, d2]) assert.match(t, /Safety: Never spend money, use accounts or credentials, publish, push, commit, deploy or delete/);
    assert.ok(wf2.indexOf('Safety:') > wf2.indexOf(pb && pb[0] ? pb[0].title + ':' : 'Always on:') - 1);
  }
  assert.deepEqual(cleanPlaybook(DEFAULT_PLAYBOOK), DEFAULT_PLAYBOOK, 'defaults satisfy their own limits');
});

test('engine sends the configured playbook to the model', async () => {
  const r = rig({ customRoles: [], cfg: { playbook: [{ title: 'Pirate', text: 'Answer like a pirate.' }] } });
  await go(r.engine);
  assert.ok(r.calls.every(c => /Pirate: Answer like a pirate\./.test(c.prompt) && !/Quality:/.test(c.prompt)));
  assert.deepEqual(r.engine.view('/w').playbook, [{ title: 'Pirate', text: 'Answer like a pirate.' }]);
});

test('playbook validation: limits, blanks, non-lists', () => {
  const problems = [];
  const many = Array.from({ length: 15 }, (_, i) => ({ title: 'T' + i, text: 'x' }));
  assert.equal(cleanPlaybook(many, problems).length, 12);
  assert.equal(cleanPlaybook([{ title: 'a'.repeat(40), text: 'b'.repeat(400) }])[0].title.length, 24);
  assert.equal(cleanPlaybook([{ title: 'a', text: 'b'.repeat(400) }])[0].text.length, 200);
  assert.deepEqual(cleanPlaybook([{ title: '', text: 'x' }, { title: 'x' }, null, 'str'], problems), []);
  assert.deepEqual(cleanPlaybook([]), [], 'an empty list is the user\'s choice');
  assert.deepEqual(cleanPlaybook('nope'), DEFAULT_PLAYBOOK, 'not a list → defaults');
  assert.ok(problems.length >= 4);
  assert.equal(T.validateRule({ title: '', text: 'x' }), 'Give the rule a title.');
  assert.match(T.validateRule({ title: 'a'.repeat(25), text: 'x' }), /24/);
  assert.match(T.validateRule({ title: 'a', text: 'x'.repeat(201) }), /200/);
  assert.equal(T.validateRule({ title: 'a', text: 'b' }), '');
});

test('custom role validation: ids, lengths, kinds, one line, duplicates', () => {
  const problems = [];
  const good = { id: 'sec', name: ' Security\nreviewer ', does: 'Checks\n secrets.', kind: 'check', chain: ['codex', { profile: 'opus', effort: 'High' }, 7] };
  const out = cleanCustomRoles([good, { ...good }, { ...good, id: 'lead' }, { ...good, id: 'Bad Id' }, { ...good, id: 'x1', kind: 'nope' }, { ...good, id: 'x2', name: '' },
    { ...good, id: 'x3', does: '' }, 'junk', { ...good, id: 'long', name: 'n'.repeat(50), does: 'd'.repeat(300) }], problems);
  assert.deepEqual(out.map(r => r.id), ['sec', 'long']);
  assert.equal(out[0].name, 'Security reviewer');
  assert.equal(out[0].does, 'Checks secrets.');
  assert.deepEqual(out[0].chain, ['codex', { profile: 'opus', effort: 'high' }]);
  assert.equal(out[1].name.length, 30);
  assert.equal(out[1].does.length, 160);
  assert.equal(problems.length, 7);
  assert.equal(cleanCustomRoles(Array.from({ length: 15 }, (_, i) => ({ ...good, id: 'r' + i }))).length, 12);
  assert.deepEqual(cleanCustomRoles('x'), []);
  assert.deepEqual(cleanCustom([good], LIST)[0].chain, ['codex', { profile: 'opus', effort: 'high' }], 'chains keep only existing profiles');
  assert.deepEqual(cleanCustom([{ ...good, chain: ['ghost'] }], LIST)[0].chain, []);
  const have = [{ id: 'sec', name: 'Security reviewer' }];
  assert.equal(T.validateRole({ name: '', does: 'x', kind: 'build' }, have), 'Give the role a name.');
  assert.match(T.validateRole({ name: 'security REVIEWER', does: 'x', kind: 'build' }, have), /already exists/);
  assert.match(T.validateRole({ name: 'Worker', does: 'x', kind: 'build' }, have), /already exists/, 'built-in names are taken');
  assert.equal(T.validateRole({ name: 'Security reviewer', does: 'x', kind: 'check' }, have, 'sec'), '', 'editing keeps its own name');
  assert.match(T.validateRole({ name: 'n', does: 'x'.repeat(161), kind: 'build' }, []), /160/);
  assert.match(T.validateRole({ name: 'n', does: 'x', kind: 'both' }, []), /type/);
});

test('custom role chains fall back to the built-in chain when empty or stale', () => {
  const c = roleChains(LIST, {}, cleanCustomRoles([{ ...SEC, chain: ['ghost'] }, { ...DOCS, chain: [] }]));
  assert.deepEqual(c['custom:security'], c.reviewer);
  assert.deepEqual(c['custom:docs'], c.worker);
});

test('an interrupted check resumes at that check; the reviewer is not run again', async () => {
  const r = rig({ cfg: { maxAttempts: 1 }, crash: n => (n === 1 ? { ok: false, error: 'boom', usage: {}, windows: [], answer: '' } : null) });
  await go(r.engine);
  assert.deepEqual(r.calls.map(c => c.phase), ['plan', 'work', 'review', 'check'], 'the check crashed');
  const stored = r.store.get('job:v2:/w').workflow.packages[0];
  assert.equal(stored.verified, true, 'the reviewer\'s verdict is in the checkpoint');
  await r.engine.launch('/w', { type: 'resume' });
  assert.deepEqual(r.calls.map(c => c.phase), ['plan', 'work', 'review', 'check', 'check', 'final']);
  assert.equal(r.engine.view('/w').job.workflow.packages[0].status, 'done');
});
