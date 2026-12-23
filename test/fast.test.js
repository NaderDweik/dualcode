'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fast = require('../src/features/fast');
const { nextSteps, advance } = require('../src/workflow');

test('fast path: small fixes skip the plan, bigger work gets the full team', () => {
  const run = { type: 'run' };
  for (const t of ['fix the bug in add and add a node:test test for it', 'rename getUser to fetchUser in api.js', 'fix the typo in README.md', 'bump the version to 2.1.0'])
    assert.strictEqual(fast.why(t, { message: run }), '', t);
  for (const [t, why] of [['refactor the auth module', 'sounds big'], ['build a new dashboard page', 'sounds big'], ['make it faster', 'no small-change words'],
    ['fix a.js, b.js and c.js', 'more than two files'], ['fix this\n```\ncode\n```', 'too long']])
    assert.strictEqual(fast.why(t, { message: run }), why, t);
  assert.strictEqual(fast.why('fix the typo', { message: { ...run, team: true } }), 'full team asked for');
  assert.strictEqual(fast.why('fix the typo', { message: run, cfg: { eco: 'max' } }), 'max dial');
  assert.strictEqual(fast.why('fix the typo', { message: run, cfg: { fastPath: false } }), 'off');
  assert.strictEqual(fast.why('fix the typo', { message: { type: 'run', mode: 'direct' } }), 'not a new task');
});

test('fast path: build, review, done, with no plan and no final pass', () => {
  let s = fast.fastWorkflow('fix the typo in README.md');
  assert.strictEqual(s.phase, 'work');
  assert.strictEqual(s.packages.length, 1);
  let [step] = nextSteps(s);
  assert.strictEqual(step.phase, 'work');
  s = advance(s, JSON.stringify({ report: 'Fixed "teh" to "the" in README.md:3.' }), step);
  [step] = nextSteps(s);
  assert.strictEqual(step.phase, 'review');
  s = advance(s, JSON.stringify({ pass: true, evidence: 'git diff shows only that word changed.' }), step);
  assert.strictEqual(s.phase, 'done');
  assert.match(s.result, /Fixed "teh"[\s\S]*Review: git diff/);
  assert.deepStrictEqual(nextSteps(s), []);
});

test('fast path: the request hook swaps in the one-package workflow and says so', () => {
  const ctx = { message: { type: 'run', prompt: 'fix the off-by-one in pager.js' }, cfg: {} };
  fast.hooks.request(ctx);
  assert.strictEqual(ctx.message.workflow.fast, true);
  assert.match(ctx.notices[0], /no separate plan/);
  const big = { message: { type: 'run', prompt: 'implement OAuth login' }, cfg: {} };
  fast.hooks.request(big);
  assert.strictEqual(big.message.workflow, undefined);
});

test('run notes stay out of git: logs, out and PROGRESS.md go to .git/info/exclude once', async () => {
  const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), cp = require('node:child_process');
  const { excludeRunFiles } = require('../src/continuity');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-ex-'));
  cp.execFileSync('git', ['init', '-q'], { cwd: dir });
  assert.strictEqual(await excludeRunFiles(dir), true);
  const ex = fs.readFileSync(path.join(dir, '.git/info/exclude'), 'utf8');
  for (const f of ['.dualcode/logs/', '.dualcode/out/', '.dualcode/PROGRESS.md']) assert.ok(ex.includes(f + '\n'), f);
  assert.ok(!/^\.dualcode\/$/m.test(ex), 'team.json and recipes stay visible');
  fs.mkdirSync(path.join(dir, '.dualcode/logs'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.dualcode/logs/a.log'), 'x'); fs.writeFileSync(path.join(dir, '.dualcode/team.json'), '{}');
  assert.strictEqual(cp.execFileSync('git', ['status', '--porcelain', '-uall'], { cwd: dir, encoding: 'utf8' }).trim(), '?? .dualcode/team.json');
  assert.strictEqual(await excludeRunFiles(dir), false);
});

test('report: near-duplicate "left for later" items merge, long live reports fold, usage shows once', () => {
  const { dedupe, renderEntry } = require('../src/cli/render');
  assert.deepStrictEqual(dedupe(['Commit and any package.json/test-script setup, not requested.', 'Deciding whether to ignore .dualcode/',
    'Committing math.js and math.test.js, which was not requested.', 'Adding a package.json with a test script, which was not requested.']).length, 2);
  assert.strictEqual(dedupe(['Add retries to the uploader', 'Document the CLI flags']).length, 2);
  const long = { kind: 'result', text: Array.from({ length: 30 }, (_, i) => 'line ' + i).join('\n\n') };
  const folded = renderEntry(long, { color: false, live: true }).join('\n');
  assert.match(folded, /more lines · \/report shows the whole report/);
  assert.doesNotMatch(renderEntry(long, { color: false, live: true, full: true }).join('\n'), /more lines/);
  const seen = {};
  const r = t => renderEntry({ kind: 'route', phase: 'work', index: 0, profile: 'haiku', text: 'first choice · 40% of Weekly, All models · eco' }, { color: false, seen })[0];
  assert.match(r(), /40% of Weekly/);
  assert.doesNotMatch(r(), /40% of/);
});

test('budget: token counts parse, and a task adds up every token it used', () => {
  const { tokensOf, taskTokens, parseArgs } = require('../src/cli/main');
  assert.deepStrictEqual(['100k', '1.5m', '80000', 'lots', ''].map(tokensOf), [100000, 1500000, 80000, 0, 0]);
  assert.strictEqual(taskTokens({ cost: { tokens: { a: { input: 10, cacheRead: 100, cacheWrite: 5, output: 3 }, b: { input: 2 } } } }), 120);
  assert.strictEqual(parseArgs(['--budget', '200k', 'fix it']).flags.budget, 200000);
  assert.throws(() => parseArgs(['--budget', 'lots', 'fix it']), /token count/);
});

test('saved you: tokens priced per model against every step on Opus, with a running total', () => {
  const sv = require('../src/cli/saved');
  assert.deepStrictEqual(sv.rates('claude-opus-4-8'), [5, 25, 0.5, 6.25]);
  assert.deepStrictEqual(sv.rates('opus'), [4, 20, 0.2, 5]);
  assert.deepStrictEqual(sv.rates('haiku'), [0.1, 0.5, 0.01, 0.125]);
  assert.deepStrictEqual(sv.rates('my-model', { 'my-model': [1, 2, 3, 4] }), [1, 2, 3, 4]);
  const tokens = { h: { input: 1e6, output: 1e5 }, s: { input: 1e6, output: 1e5 } };
  const v = sv.value(tokens, [{ id: 'h', model: 'haiku' }, { id: 's', model: 'sonnet' }]);
  assert.strictEqual(Number(v.actual.toFixed(2)), 3.15);
  assert.strictEqual(Number(v.top.toFixed(2)), 12);
  assert.match(sv.line(v), /^≈ \$3\.15 at API prices · \$12\.00 if every step ran on Opus · 74% less$/);
  const mem = new Map(), store = { get: (k, d) => (mem.has(k) ? mem.get(k) : d), update: (k, x) => mem.set(k, x) };
  sv.record(store, v); sv.record(store, v);
  assert.match(sv.total(store), /Saved so far: ≈ \$17\.70 over 2 tasks/);
  assert.strictEqual(sv.value({ x: { input: 5 } }, [{ id: 'x', model: 'mystery' }]), null);
});

test('loop breaker: the same failing command three times restarts the step once with a note', async () => {
  const lb = require('../src/features/loopbreak');
  const job = {}, logs = [], halts = [];
  const step = { id: 'w/1', index: 0 };
  const fire = (type, data) => lb.hooks.event({ type, data, step, job, cfg: {}, log: e => logs.push(e), halt: p => halts.push(p) });
  for (let i = 0; i < 4; i++) {
    fire('command', { id: 'c' + i, command: 'npm test' });
    fire('command-update', { id: 'c' + i, status: 'done', exitCode: 1, output: 'Error: Cannot find module x (took ' + (i + 3) + 'ms)' });
  }
  assert.strictEqual(halts.length, 1);
  assert.strictEqual(await halts[0], 'allow');
  assert.match(job.notes[0].text, /You ran `npm test` 3 times/);
  assert.strictEqual(job.notes[0].index, 0);
  assert.match(logs[0].text, /^Loop: `npm test` failed the same way 3 times/);
  const other = { id: 'w/2', index: 1 }, h2 = [];
  for (let i = 0; i < 3; i++) {
    lb.hooks.event({ type: 'command', data: { id: 'd' + i, command: 'npm test' }, step: other, job, cfg: {}, halt: p => h2.push(p) });
    lb.hooks.event({ type: 'command-update', data: { id: 'd' + i, status: 'done', exitCode: 1, output: 'failure ' + i }, step: other, job, cfg: {}, halt: p => h2.push(p) });
  }
  assert.strictEqual(h2.length, 0, 'a changing error is progress, not a loop');
});

test('git: last shippable report, per-package groups, verdicts and the pre-push hook', async () => {
  const g = require('../src/cli/git');
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { execFileSync } = require('node:child_process');
  const e = { kind: 'result', shipping: { message: 'feat: x\n\n- a' }, files: [{ path: 'src/a.js' }, { path: 'src/b.js' }, { path: 'README.md' }] };
  assert.strictEqual(g.lastShippable([{ kind: 'user', text: 'x' }, e]), e);
  assert.strictEqual(g.lastShippable([e, { kind: 'user', text: 'next' }]), null);
  const wf = { packages: [{ goal: 'Fix the parser.', files: ['src/a.js'] }, { goal: 'Add docs', files: ['src'] }] };
  assert.deepStrictEqual(g.groups(e, wf), [
    { subject: 'fix: fix the parser', files: ['src/a.js'] }, { subject: 'feat: add docs', files: ['src/b.js'] }, { subject: 'chore: remaining changes', files: ['README.md'] }]);
  assert.strictEqual(g.verdict('bug at a.js:3\nVERDICT: FAIL'), 'fail');
  assert.strictEqual(g.verdict('VERDICT: PASS (or FAIL)\n\nVERDICT: PASS'), 'pass');
  assert.strictEqual(g.verdict('looks fine'), null);
  assert.strictEqual(g.slug('Fix: the Parser!'), 'fix-the-parser');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-git-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const r = await g.installHook(dir);
  assert.ok(r.installed && fs.readFileSync(r.file, 'utf8').includes('exec dualcode ci'));
  assert.ok((fs.statSync(r.file).mode & 0o111) !== 0);
  assert.ok((await g.installHook(dir, { remove: true })).removed);
  fs.writeFileSync(r.file, '#!/bin/sh\necho mine\n');
  assert.ok((await g.installHook(dir)).exists, 'a hook someone else wrote is left alone');
  assert.deepStrictEqual(await g.conflicts(dir), []);
  fs.rmSync(dir, { recursive: true, force: true });
});
