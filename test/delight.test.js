'use strict';
// Team map data, edit colors, replay and export, quick ask, completion text.
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const d = require('../src/features/delight');

test('provider tones: claude, codex, gemini, everything else shares one', () => {
  assert.deepEqual(['claude', 'codex', 'gemini', 'cursor', 'aider', undefined].map(d.toneOf), ['claude', 'codex', 'gemini', 'other', 'other', 'other']);
});

test('git diff -U0 becomes new-side line ranges per file', () => {
  const text = 'diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -3,0 +4,2 @@\n+x\n+y\n@@ -10 +12 @@\n-z\n+w\n@@ -20,2 +21,0 @@\n-gone\n-gone\n' +
    'diff --git a/n.md b/n.md\nnew file mode 100644\n--- /dev/null\n+++ b/n.md\n@@ -0,0 +1,3 @@\n+1\n+2\n+3\n' + 'diff --git a/d.js b/d.js\n--- a/d.js\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-a\n-b\n';
  assert.deepEqual(d.parseDiff(text), { 'src/a.js': [[4, 5], [12, 12]], 'n.md': [[1, 3]] });
  assert.deepEqual(d.parseDiff(''), {});
});

test('ranges: the latest writer owns a line, and package files scope the diff', () => {
  assert.deepEqual(d.norm([[5, 6], [1, 2], [3, 3]]), [[1, 3], [5, 6]]);
  assert.deepEqual(d.subtract([[1, 10]], [[4, 5]]), [[1, 3], [6, 10]]);
  let list = d.record([], { file: 'a.js', ranges: [[1, 10]], index: 0 });
  list = d.record(list, { file: 'a.js', ranges: [[1, 10]], index: 1 });
  assert.equal(list.length, 1); assert.equal(list[0].index, 1);
  list = d.record(list, { file: 'a.js', ranges: [[4, 5]], index: 2 });
  assert.deepEqual(list.map(e => [e.index, e.ranges]), [[1, [[1, 3], [6, 10]]], [2, [[4, 5]]]]);
  assert.ok(d.inScope('src/p.js', ['src/p.js']) && d.inScope('src/x/y.js', ['src/']) && d.inScope('media/panel.css', ['media/*.css']) && !d.inScope('src/q.js', ['src/p.js']) && d.inScope('anything.js', []));
});

test('editing a marked line clears it; lines below shift', () => {
  assert.deepEqual(d.adjust([[3, 5]], { start: 0, end: 0, added: 3 }), [[5, 7]]);           // two lines added above
  assert.deepEqual(d.adjust([[3, 5]], { start: 3, end: 3, added: 1 }), [[3, 3], [5, 5]]);   // line 4 edited in place
  assert.deepEqual(d.adjust([[3, 5]], { start: 1, end: 6, added: 1 }), []);                 // everything replaced
  assert.deepEqual(d.adjust([[3, 5]], { start: 9, end: 9, added: 2 }), [[3, 5]]);           // below: untouched
});

test('collect: a real repo gives only the task edits, not what was dirty before', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-git-'));
  const g = (...a) => cp.execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir });
  g('init', '-q'); fs.writeFileSync(path.join(dir, 'a.js'), '1\n2\n3\n4\n'); fs.writeFileSync(path.join(dir, 'b.js'), 'x\ny\n'); g('add', '.'); g('commit', '-qm', 'i');
  fs.writeFileSync(path.join(dir, 'b.js'), 'x\nUSER\n'); fs.writeFileSync(path.join(dir, 'mine.txt'), 'old\n');
  await d.baseline(dir);
  fs.writeFileSync(path.join(dir, 'a.js'), '1\nTWO\n3\n4\nfive\n'); fs.writeFileSync(path.join(dir, 'new.js'), 'a\nb\n');
  const all = await d.collect(dir, dir, []);
  assert.deepEqual(all, { 'a.js': [[2, 2], [5, 5]], 'new.js': [[1, 3]] });
  assert.deepEqual(Object.keys(await d.collect(dir, dir, ['a.js'])), ['a.js']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('replay order follows time, keeps ties stable, and compresses long gaps', () => {
  const es = [{ t: 5000, kind: 'step', text: 'b' }, { t: 1000, kind: 'user', text: 'a' }, { t: 5000, kind: 'step', text: 'c' }, { t: 1000 + 3600000, kind: 'result', text: 'd' }];
  const r = d.replayPlan(es);
  assert.deepEqual(r.steps.map(s => s.entry.text), ['a', 'b', 'c', 'd']);
  assert.deepEqual(r.steps.map(s => s.at), [0, 4000, 5200, 95200]);
  assert.equal(r.total, 96700);
  assert.deepEqual(d.replayPlan([]), { steps: [], total: 1500 });
});

test('the task window picks the right record and its log lines', () => {
  const hist = [{ id: 'h2', startedAt: 5000, endedAt: 9000 }, { id: 'h1', startedAt: 1000, endedAt: 3000 }];
  const log = [{ t: 100 }, { t: 1200 }, { t: 2900 }, { t: 5100 }, { t: 9000 }];
  assert.deepEqual(d.taskWindow(hist, log, { id: 'h1' }).entries.map(e => e.t), [100, 1200, 2900, 5100, 9000].filter(t => t >= -4000 && t <= 63000));
  assert.equal(d.taskWindow(hist, log, { at: 3100 }).rec.id, 'h1');
  assert.equal(d.taskWindow(hist, log, {}).rec.id, 'h2');
  assert.equal(d.taskWindow([], log, {}).rec, null);
});

test('the exported report escapes every string from the task', () => {
  const evil = '<img src=x onerror=alert(1)>&"\'';
  const rec = { id: 'h1', goal: evil, startedAt: 0, endedAt: 240000, outcome: 'done', result: evil, firstLook: evil, deferred: [evil], files: [{ path: evil, status: evil }],
    packages: [{ goal: evil, by: evil, status: 'done' }], cost: { accounts: [{ account: evil, deltas: [{ label: evil, delta: 3 }] }], tokens: { read: 10, cached: 5, written: 2 } } };
  const entries = [{ t: 0, kind: 'user', text: evil }, { t: 1, kind: 'plan', text: 'p', packages: [{ goal: 'g', files: evil }] }, { t: 2, kind: 'step', phase: 'review', profile: evil, text: evil }, { t: 3, kind: 'route', profile: 'x', text: evil }];
  const html = d.reportHtml(rec, entries, { x: evil });
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(!html.includes('<img'), 'no raw tag survives');
  assert.ok(!/onerror=alert\(1\)>/.test(html));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;&amp;&quot;&#39;'));
  for (const part of ['Result', 'Packages', 'Reviews', 'Timeline', 'Changed files', 'Cost and tokens']) assert.ok(html.includes('>' + part + '<'), part);
  assert.ok(!/<script|https?:\/\/(?!www)/.test(html.replace(/xmlns="[^"]*"/g, '')), 'self-contained');
});

test('the quick ask prompt is read-only and carries the selection', () => {
  const p = d.askPrompt({ question: 'What does this do?', rel: 'src/a.js', a: 3, b: 5, lang: 'js', code: 'const x = 1;' });
  assert.match(p, /read-only/); assert.match(p, /src\/a\.js:3-5/); assert.match(p, /```js\nconst x = 1;/);
  assert.ok(!/Selected code/.test(d.askPrompt({ question: 'Hi' })));
  assert.ok(d.askPrompt({ question: 'q', rel: 'f', a: 1, b: 1, code: 'x'.repeat(9000) }).includes('…'));
});

test('team map data: routes are tracked per package and phase, and a new plan starts clean', () => {
  const cwd = '/dl-map';
  d.track(cwd, { phase: 'plan' }, { id: 'opus' });
  d.track(cwd, { phase: 'work', index: 1 }, { id: 'codex' });
  d.track(cwd, { phase: 'review', index: 1, check: 'sec' }, { id: 'sonnet' });
  const r = d.runs.get(cwd);
  assert.equal(r.lead.profile, 'opus'); assert.equal(r.pk[1].work.profile, 'codex'); assert.equal(r.pk[1].review.check, true); assert.equal(r.pk[1].run, 'review');
  d.track(cwd, { phase: 'plan' }, { id: 'opus' });
  assert.deepEqual(d.runs.get(cwd).pk, {});
});


test('a real task fills the team map data and never breaks on a folder that is not a git repo', async () => {
  const { createEngine } = require('../src/engine'), { createHooks } = require('../src/hooks'), { loadFeatures, wire } = require('../src/features'), { profiles, roleChains } = require('../src/profiles');
  const LIST = profiles([{ id: 'opus', cli: 'claude', model: 'opus', roles: ['lead'] }, { id: 'codex', cli: 'codex', roles: ['worker', 'reviewer', 'lead'] }]);
  const ok = a => ({ ok: true, answer: JSON.stringify(a), usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, commands: 0, durationMs: 1, windows: [], touched: true });
  const run = async (p, prompt) => /Assignment: PLAN/.test(prompt) ? ok({ summary: 'One.', packages: [{ goal: 'Parser', files: 'src/p.js', exclude: '-', check: 'npm test' }] })
    : /Assignment: BUILD/.test(prompt) ? ok({ report: 'Done.' }) : /Assignment: REVIEW/.test(prompt) ? ok({ pass: true, evidence: 'Checked.' }) : ok({ pass: true, report: 'All verified.', firstLook: '', deferred: [] });
  const m = new Map(), mem = () => ({ get: (k, d) => (m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : d), update: async (k, v) => { m.set(k, JSON.parse(JSON.stringify(v))); } });
  const hooks = createHooks(), t = Date.UTC(2030, 0, 1, 10);
  const engine = createEngine({ store: mem(), global: mem(), run, hooks, now: () => t, emit: () => {}, probe: async p => ({ installed: true, connected: true, windows: [], checkedAt: new Date(t).toISOString(), cli: p.cli }),
    git: async () => [], snapshot: async () => null, setTimer: () => 1, clearTimer: () => {},
    config: () => ({ profiles: LIST, chains: roleChains(LIST), reserveAbove: 80, strictRoles: false, maxParallel: 3, autoResume: true, rolloverTokens: 0, extraRules: '', progressFile: '', idleMs: 0, packetBudget: 9000, handoffBudget: 6000, limitCooldownMs: 9e5, maxAttempts: 3, chatRole: 'supervisor', useProjectRules: false, usageRefreshMs: 3e5, approvePlan: false }) });
  wire(loadFeatures(), hooks);
  await engine.launch('/dl-no-git', { type: 'run', prompt: 'Build it', mode: 'workflow', preference: 'auto' });
  const v = engine.view('/dl-no-git').ext.delight;
  assert.equal(v.lead.profile, 'opus'); assert.equal(v.pk[0].work.profile, 'codex'); assert.ok(v.pk[0].review); assert.equal(v.pk[0].run, null); assert.equal(v.editColors, true);
});
