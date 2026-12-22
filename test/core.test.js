'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { profiles, roleChains, family } = require('../src/profiles');
const usage = require('../src/usage');
const { rank, nextCapacity } = require('../src/router');
const wf = require('../src/workflow');
const { tierFor } = require('../src/playbook');
const { workflowPacket, shouldRollover, renderProgress, describe } = require('../src/continuity');
const { parseReset } = require('../src/adapters');

const fx = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));
const NOW = Date.UTC(2030, 0, 1, 10);
const iso = h => new Date(NOW + h * 36e5).toISOString();

test('profiles: defaults, validation, accounts and role chains', () => {
  const problems = [];
  const list = profiles([
    { id: 'opus', cli: 'claude', model: 'claude-opus-4-5', roles: ['lead'] },
    { id: 'opus-work', cli: 'claude', model: 'opus', configDir: '/tmp/claude-work', roles: ['lead'] },
    { id: 'codex', adapter: 'codex', roles: ['worker'] },
    { id: 'BAD', cli: 'claude' },
    { id: 'x', cli: 'nope' },
    { id: 'codex', cli: 'codex' }
  ], problems);
  assert.deepEqual(list.map(p => p.id), ['opus', 'opus-work', 'codex']);
  assert.equal(problems.length, 3);
  assert.equal(list[0].account, 'claude');
  assert.equal(list[1].account, 'claude:/tmp/claude-work', 'a second config dir is a second subscription');
  assert.equal(list[0].family, 'opus');
  const chains = roleChains(list, { worker: ['codex', 'opus', 'ghost'] });
  assert.deepEqual(chains.worker, ['codex', 'opus']);
  assert.deepEqual(chains.lead, ['opus', 'opus-work']);
  assert.deepEqual(chains.reviewer, ['opus', 'opus-work'], 'reviewer falls back to supervisors, then lead');
  assert.equal(profiles(undefined, [], () => '').length, 5, 'Opus, Sonnet, Haiku, Codex, Antigravity; optional CLIs only when installed');
  assert.equal(family({ cli: 'claude', model: 'sonnet' }), 'sonnet');
});

test('usage: Claude get_usage maps to the same windows claude.ai shows', () => {
  const w = usage.claudeWindows(fx('claude-get-usage.json'), iso(0));
  assert.deepEqual(w.map(x => [x.label, x.usedPercent, x.appliesTo]), [
    ['Current session', 34, 'all'], ['Weekly · All models', 12, 'all'], ['Weekly · Opus only', 100, 'opus'], ['Weekly · Sonnet only', 3, 'sonnet']]);
  assert.equal(w[0].resetsAt, '2030-01-01T14:00:00.000Z');
  assert.deepEqual(usage.claudeWindows({ rate_limits_available: false, rate_limits: { five_hour: { utilization: 1 } } }), []);
});

test('usage: Codex app-server rate limits and plan', () => {
  const w = usage.codexWindows(fx('codex-rate-limits.json'), iso(0));
  assert.deepEqual(w.map(x => [x.label, x.usedPercent]), [['Current session', 61], ['Weekly · All models', 22]]);
  assert.equal(w[0].resetsAt, new Date(1893502800 * 1000).toISOString());
  assert.equal(usage.planName('plus'), 'Plus');
  const multi = usage.codexWindows({ rateLimitsByLimitId: { codex: fx('codex-rate-limits.json').rateLimits,
    codex_mini: { limitName: 'Mini', primary: { usedPercent: 5, windowDurationMins: 300, resetsAt: 1893502800 } } } });
  assert.equal(multi.length, 3);
  assert.ok(multi.some(x => x.label === 'Mini · Current session'));
});

test('usage: streamed fractions, merging by observation time, expired windows', () => {
  const streamed = usage.streamWindows('claude', [{ id: 'five_hour', usedPercent: 0.34 * 100, resetsAt: Date.parse(iso(4)) / 1000 }], iso(1));
  assert.equal(streamed[0].usedPercent, 34);
  let snap = usage.merge(null, usage.claudeWindows(fx('claude-get-usage.json'), iso(0)), { connected: true });
  snap = usage.merge(snap, [{ ...streamed[0], usedPercent: 51 }]);
  assert.equal(snap.windows.find(w => w.id === 'five_hour').usedPercent, 51, 'newer stream value wins');
  snap = usage.merge(snap, [{ ...streamed[0], usedPercent: 10, observedAt: iso(-5) }]);
  assert.equal(snap.windows.find(w => w.id === 'five_hour').usedPercent, 51, 'older value never overwrites');
  assert.equal(snap.observedAt, iso(1));
  const live = usage.liveWindows(snap, Date.parse(iso(5)));
  assert.equal(live.find(w => w.id === 'five_hour').usedPercent, 0, 'a window past its reset no longer limits');
  assert.equal(usage.headroomFor(snap, 'sonnet', NOW).used, 51);
  assert.equal(usage.headroomFor(snap, 'opus', NOW).used, 100);
});

test('router: balances three accounts by role, headroom, reserve, per-model limits and spread', () => {
  const list = profiles([
    { id: 'opus', cli: 'claude', model: 'opus', roles: ['lead'] },
    { id: 'sonnet', cli: 'claude', model: 'sonnet', roles: ['supervisor', 'reviewer'] },
    { id: 'haiku', cli: 'claude', model: 'haiku', roles: ['worker'] },
    { id: 'codex', cli: 'codex', roles: ['worker', 'reviewer', 'supervisor'] },
    { id: 'gemini', cli: 'gemini', roles: ['worker'] }
  ]);
  const chains = roleChains(list);
  const snaps = {
    claude: usage.merge(null, [{ id: 'five_hour', label: 'Current session', appliesTo: 'all', usedPercent: 20, resetsAt: iso(3), order: 0 }]),
    codex: usage.merge(null, [{ id: 'codex:primary', label: 'Current session', appliesTo: 'all', usedPercent: 10, resetsAt: iso(3), order: 0 }]),
    gemini: { installed: true, connected: null, windows: [] }
  };
  const opts = { chains, snapshots: snaps, now: NOW };
  assert.equal(rank(list, { ...opts, role: 'lead' }).ranked[0].profile.id, 'opus');
  assert.equal(rank(list, { ...opts, role: 'worker' }).ranked[0].profile.id, 'haiku');

  snaps.claude = usage.merge(snaps.claude, [{ id: 'five_hour', label: 'Current session', appliesTo: 'all', usedPercent: 85, resetsAt: iso(3), order: 0, observedAt: iso(1) }]);
  const worker = rank(list, { ...opts, role: 'worker' });
  assert.equal(worker.ranked[0].profile.id, 'codex', 'workers leave a busy lead account alone');
  assert.match(worker.ranked.find(r => r.profile.id === 'haiku').reason, /kept for lead work/);
  assert.equal(rank(list, { ...opts, role: 'lead' }).ranked[0].profile.id, 'opus', 'the lead still gets its account');

  snaps.claude = usage.merge(snaps.claude, [{ id: 'seven_day_opus', label: 'Weekly · Opus only', appliesTo: 'opus', usedPercent: 100, resetsAt: iso(48), order: 2, observedAt: iso(1) }]);
  const lead = rank(list, { ...opts, role: 'lead' });
  assert.ok(!lead.ranked.some(r => r.profile.id === 'opus'));
  assert.ok(lead.skipped.some(s => s.id === 'opus' && /Opus only/.test(s.why)));
  assert.ok(lead.ranked.some(r => r.profile.id === 'sonnet'), 'Sonnet shares the account but not the Opus window');

  const calm = { ...snaps, claude: usage.merge(null, [{ id: 'five_hour', label: 'Current session', appliesTo: 'all', usedPercent: 20, resetsAt: iso(3), order: 0 }]) };
  assert.equal(rank(list, { ...opts, snapshots: calm, role: 'worker' }).ranked[0].profile.id, 'haiku');
  const spread = rank(list, { ...opts, snapshots: calm, role: 'worker', inUse: new Map([['claude', 2]]) });
  assert.equal(spread.ranked[0].profile.id, 'codex', 'parallel steps fan out to other accounts');

  const cooled = rank(list, { ...opts, role: 'worker', cooldowns: { codex: NOW + 1000 } });
  assert.ok(!cooled.ranked.some(r => r.profile.account === 'codex'));
  assert.equal(rank(list, { ...opts, role: 'worker', preference: 'gemini' }).ranked[0].profile.id, 'gemini');
  assert.equal(rank(list, { ...opts, snapshots: calm, role: 'supervisor' }).ranked[0].profile.id, 'sonnet');
  assert.equal(rank(list, { ...opts, snapshots: calm, role: 'supervisor', sticky: 'codex' }).ranked[0].profile.id, 'codex', 'chat stays on its warm session');
});

test('router: next capacity is the earliest reset among eligible accounts', () => {
  const list = profiles([{ id: 'a', cli: 'claude', roles: ['lead'] }, { id: 'b', cli: 'codex', roles: ['lead'] }]);
  const snaps = { claude: { windows: [{ id: 'five_hour', appliesTo: 'all', usedPercent: 100, resetsAt: iso(2) }] }, codex: { windows: [] } };
  assert.equal(nextCapacity(list, { snapshots: snaps, cooldowns: { codex: NOW + 36e5 }, now: NOW }), NOW + 36e5);
  assert.equal(nextCapacity(list, { snapshots: snaps, cooldowns: {}, now: NOW, preference: 'a' }), Date.parse(iso(2)));
});

const plan = { summary: 'Two steps.', assumptions: ['Node 20'], decisions: ['Keep API'], packages: [
  { goal: 'Build the parser', files: 'src/p.js', exclude: 'UI', check: 'npm test', complexity: 'routine' },
  { goal: 'Restyle the panel', files: 'media/*', exclude: 'logic', check: 'screenshot', kind: 'visual', complexity: 'medium' }] };

test('workflow: plan, build, review, escalation ladder, final repair and blocking', () => {
  let s = wf.createWorkflow('Ship it');
  let [step] = wf.nextSteps(s);
  assert.deepEqual([step.phase, step.role], ['plan', 'lead']);
  s = wf.advance(s, 'Here is the plan:\n```json\n' + JSON.stringify(plan) + '\n```', step);
  assert.equal(s.phase, 'work');
  assert.deepEqual(s.decisions, ['Keep API']);
  [step] = wf.nextSteps(s);
  assert.deepEqual([step.index, step.role], [0, 'worker']);
  s = wf.advance(s, { report: 'Parser built; npm test passes.', deferred: ['Publish to npm'] }, { ...step, profile: 'haiku' });
  assert.equal(s.packages[0].by, 'haiku');
  assert.deepEqual(s.deferred, ['Publish to npm']);
  [step] = wf.nextSteps(s);
  assert.equal(step.role, 'reviewer');
  const roles = [];
  for (let i = 0; i < 3; i++) {
    s = wf.advance(s, { pass: false, evidence: 'Test 3 fails: off by one.' }, step);
    [step] = wf.nextSteps(s);
    roles.push(step.role);
    s = wf.advance(s, { report: 'Retried.' }, step);
    [step] = wf.nextSteps(s);
  }
  assert.deepEqual(roles, ['worker', 'supervisor', 'lead'], 'same tier, one tier up, then the lead takes over');
  const blocked = wf.advance(s, { pass: false, evidence: 'Still failing.' }, step);
  assert.equal(blocked.phase, 'blocked');
  const resumed = wf.resumeWorkflow(blocked);
  assert.equal(resumed.phase, 'work');
  assert.equal(resumed.packages[0].failures, 3);
  s = wf.advance(s, { pass: true, evidence: 'All 3 tests pass.' }, step);
  [step] = wf.nextSteps(s);
  assert.deepEqual([step.index, step.role], [1, 'supervisor']);
  s = wf.advance(wf.advance(s, { report: 'Restyled.' }, step), { pass: true, evidence: 'Screenshot matches.' }, wf.nextSteps(wf.advance(s, { report: 'Restyled.' }, step))[0]);
  assert.equal(s.phase, 'final');
  [step] = wf.nextSteps(s);
  s = wf.advance(s, { pass: false, repair: 1, report: 'Focus ring missing on the send button.' }, step);
  assert.equal(s.phase, 'work');
  assert.equal(wf.nextSteps(s)[0].role, 'lead', 'a repair after the final pass goes one tier up');
  assert.throws(() => wf.advance(s, { report: 'x' }, step), /Stale/);
  assert.throws(() => wf.advance(s, 'no json here', wf.nextSteps(s)[0]), /JSON/);
  const blockedNow = wf.advance(s, { blocked: 'Needs a design token file that is not in the repo.' }, wf.nextSteps(s)[0]);
  assert.equal(blockedNow.phase, 'blocked');
});

test('workflow: parallel packages respect scope and dependencies', () => {
  let s = wf.createWorkflow('Parallel');
  s = wf.advance(s, { packages: [
    { goal: 'A', files: 'a', exclude: '-', check: 'c', scope: ['src/a.js'], dependsOn: [] },
    { goal: 'B', files: 'b', exclude: '-', check: 'c', scope: ['src/b.js'], dependsOn: [] },
    { goal: 'C', files: 'c', exclude: '-', check: 'c', scope: ['src/a.js'], dependsOn: [] },
    { goal: 'D', files: 'd', exclude: '-', check: 'c' }] }, wf.nextSteps(s)[0]);
  assert.deepEqual(wf.nextSteps(s).map(x => x.index), [0, 1], 'C waits for a.js, D waits for everything');
  assert.equal(tierFor({ complexity: 'hard', failures: 0 }), 'lead');
});

test('continuity: packets stay inside their budget and rollover triggers on large sessions', () => {
  let s = wf.createWorkflow('G'.repeat(5000));
  s = wf.advance(s, plan, wf.nextSteps(s)[0]);
  s.packages[0].status = 'done'; s.packages[0].report = 'r'.repeat(900); s.packages[0].review = 'e'.repeat(900);
  s.packages[1].dependencies = [0];
  const job = { workflow: s, changes: Array.from({ length: 60 }, (_, i) => 'M file' + i), context: 'c'.repeat(3000) };
  for (const budget of [9000, 3000, 1500]) {
    const packet = workflowPacket(job, { phase: 'work', index: 1 }, budget);
    assert.ok(packet.length <= budget, 'packet ' + packet.length + ' > ' + budget);
  }
  assert.ok(JSON.parse(workflowPacket(job, { phase: 'work', index: 1 }, 9000)).current.goal);
  const p = profiles([{ id: 'opus', cli: 'claude' }])[0];
  assert.equal(shouldRollover({ profile: 'opus', id: 's', contextTokens: 130000 }, p), true);
  assert.equal(shouldRollover({ profile: 'opus', id: 's', contextTokens: 50000 }, p), false);
  assert.equal(shouldRollover({ profile: 'opus', id: 's', contextTokens: 50000 }, p, 40000), true);
  const md = renderProgress({ goal: 'Ship', workflow: s }, new Date(NOW));
  assert.match(md, /\| 1 \| Build the parser \| Verified \|/);
});

test('adapters: reset times from limit messages', () => {
  assert.equal(parseReset('try again in 2 hours 5 minutes', NOW), new Date(NOW + 2 * 36e5 + 5 * 6e4).toISOString());
  assert.equal(parseReset('Claude AI usage limit reached|1893502800'), new Date(1893502800000).toISOString());
  assert.equal(parseReset('resets in 3h 20m', NOW), new Date(NOW + 3 * 36e5 + 20 * 6e4).toISOString());
  assert.equal(parseReset('no time here'), null);
});

test('workflow: approve phase pauses after the plan, approve builds, revise re-plans with the notes', () => {
  let s = wf.createWorkflow('Ship it', { approve: true });
  let [step] = wf.nextSteps(s);
  s = wf.advance(s, plan, step);
  assert.equal(s.phase, 'approve');
  assert.deepEqual(wf.nextSteps(s), []);
  assert.equal(s.packages.length, 2);
  const revised = wf.revisePlan(s, '  Split the panel work  ');
  assert.equal(revised.phase, 'plan');
  assert.deepEqual([revised.packages, revised.summary, revised.revisions], [[], '', ['Split the panel work']]);
  assert.deepEqual(revised.decisions, ['Keep API']);
  const packet = JSON.parse(workflowPacket({ workflow: revised, changes: [] }, { phase: 'plan' }));
  assert.deepEqual(packet.revisionRequests, ['Split the panel work']);
  assert.match(describe({ workflow: s }), /^Plan ready for your approval · 2 packages$/);
  assert.ok(renderProgress({ goal: 'g', workflow: s }).includes('Plan ready'));
  let again = revised;
  for (const n of ['b', 'c', 'd']) again = { ...wf.revisePlan({ ...again, phase: 'approve' }, n) };
  assert.equal(again.revisions.length, 3);
  const approved = wf.approvePlan(s);
  assert.deepEqual([approved.phase, approved.approved, approved.index], ['work', true, 0]);
  assert.equal(wf.nextSteps(approved)[0].phase, 'work');
  // replan after approval request still ends in approve; disabled setting never pauses
  [step] = wf.nextSteps(revised);
  assert.equal(wf.advance(revised, plan, step).phase, 'approve');
  assert.equal(wf.advance(wf.createWorkflow('x'), plan, { id: 'plan', phase: 'plan', role: 'lead' }).phase, 'work');
});

test('panel topCost escapes the account label', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../media/panel.js'), 'utf8');
  const body = src.slice(src.indexOf('function topCost'), src.indexOf('function histAgo'));
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const topCost = new Function('esc', body + '; return topCost;')(esc);
  const out = topCost({ accounts: [{ account: '<img src=x onerror=1>', deltas: [{ delta: 7, reset: false }] }] });
  assert.equal(out, '≈ +7% &lt;img src=x onerror=1&gt;');
});
