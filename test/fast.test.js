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

test('trust: secrets and made-up imports in added lines, the reviewer hears about them, confidence and reasons', async () => {
  const t = require('../src/features/trust');
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { execFileSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-trust-'));
  const run = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  run('init', '-q'); run('config', 'user.email', 't@t'); run('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'app', dependencies: { lodash: '1' } }));
  fs.writeFileSync(path.join(dir, 'a.js'), "const x = require('left-pad');\n");
  run('add', '-A'); run('commit', '-qm', 'base');
  fs.appendFileSync(path.join(dir, 'a.js'), "const fs = require('node:fs'), l = require('lodash/map'), m = require('./m');\nimport fake from 'super-fake-sdk';\nconst k = 'AKIAABCDEFGHIJKLMNOP';\nconst ok = 'sk-ant-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';\n");
  fs.writeFileSync(path.join(dir, 'new.ts'), "export * from '@scope/missing/deep';\n");
  const s = await t.scan(dir);
  assert.deepStrictEqual(s.secrets.map(x => x.what + '@' + x.file + ':' + x.line), ['AWS access key@a.js:4']);
  assert.deepStrictEqual(s.imports.map(x => x.name + '@' + x.file + ':' + x.line).sort(), ['@scope/missing@new.ts:1', 'super-fake-sdk@a.js:3']);
  const pkg = { goal: 'Add', files: ['a.js'] }, job = { workflow: { phase: 'done', packages: [pkg, { goal: 'Other.', files: ['new.ts'] }] } };
  await t.hooks.stepEnd({ step: { phase: 'work', index: 0 }, job, cwd: dir, cfg: {}, result: { checkResult: { exit: 0 } }, log: () => {} });
  const ctx = { step: { phase: 'review', index: 0 }, job, text: 'Review.' };
  t.hooks.prompt(ctx);
  assert.match(ctx.text, /Automatic checks flagged.*AWS access key at a\.js:4.*super-fake-sdk \(a\.js:3\)/);
  const report = {};
  t.hooks.taskEnd({ job, report, files: [{ path: 'a.js' }, { path: 'new.ts' }] });
  assert.deepStrictEqual(report.why, { 'a.js': 'Add', 'new.ts': 'Other' });
  assert.strictEqual(report.confidence.level, 'low');
  assert.match(report.confidence.text, /checks ran, every review passed first time, 3 automatic flags/);
  assert.strictEqual(report.secrets.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('router: a reviewer from another vendor and the track record on this kind of package', () => {
  const { rank } = require('../src/router');
  const track = require('../src/features/track');
  const profiles = [{ id: 'cl', cli: 'claude', account: 'a', enabled: true }, { id: 'cx', cli: 'codex', account: 'b', enabled: true }];
  const chains = { reviewer: ['cl', 'cx'], worker: ['cl', 'cx'] };
  assert.strictEqual(rank(profiles, { role: 'reviewer', chains }).ranked[0].profile.id, 'cl');
  const r = rank(profiles, { role: 'reviewer', chains, builtWith: 'claude' }).ranked;
  assert.strictEqual(r[0].profile.id, 'cx');
  assert.match(r[0].reason, /a different vendor checks the work/);
  const mem = new Map(), store = { get: (k, d) => (mem.has(k) ? mem.get(k) : d), update: (k, v) => mem.set(k, v) };
  for (let i = 0; i < 5; i++) track.hooks.taskEnd({ store, job: { mode: 'workflow', startedAt: i, workflow: { packages: [
    { by: 'cl', kind: 'ui', status: 'done', failures: 1 }, { by: 'cx', kind: 'ui', status: 'done', failures: 0 }] } } });
  const rates = track.rates(store.get(track.KEY), 'ui');
  assert.deepStrictEqual(rates, { cl: { rate: 0, n: 5 }, cx: { rate: 1, n: 5 } });
  const w = rank(profiles, { role: 'worker', chains, track: rates }).ranked;
  assert.strictEqual(w[0].profile.id, 'cx');
  assert.match(w[0].reason, /100% first-try passes/);
});

test('prove: new tests that fail on the old code are proof; tests that pass there are not', async () => {
  const pv = require('../src/features/prove');
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { execFileSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-prove-'));
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'add.js'), 'module.exports = (a, b) => a - b;\n');
  g('add', '-A'); g('commit', '-qm', 'base');
  fs.writeFileSync(path.join(dir, 'add.js'), 'module.exports = (a, b) => a + b;\n');
  fs.mkdirSync(path.join(dir, 'test'));
  fs.writeFileSync(path.join(dir, 'test', 'add.test.js'), "const t = require('node:test'), a = require('node:assert');\nt('adds', () => a.strictEqual(require('../add')(2, 2), 4));\n");
  assert.deepStrictEqual(await pv.changedTests(dir), ['test/add.test.js']);
  const real = await pv.prove(dir, 'node --test', ['test/add.test.js']);
  assert.deepStrictEqual(real, { proved: true, files: ['test/add.test.js'] });
  fs.writeFileSync(path.join(dir, 'test', 'add.test.js'), "require('node:test')('noop', () => {});\n");
  assert.strictEqual((await pv.prove(dir, 'node --test', ['test/add.test.js'])).proved, false);
  assert.strictEqual(execFileSync('git', ['worktree', 'list'], { cwd: dir }).toString().trim().split('\n').length, 1, 'the temporary copy is gone');
  const job = { workflow: { packages: [{ checkCommand: 'node --test' }] } }, logs = [];
  await pv.hooks.stepEnd({ step: { phase: 'work', index: 0 }, job, cwd: dir, cfg: {}, result: { checkResult: { exit: 0 } }, log: e => logs.push(e) });
  assert.match(logs[0].text, /also pass without the change/);
  const ctx = { step: { phase: 'review', index: 0 }, job, text: '' };
  pv.hooks.prompt(ctx);
  assert.match(ctx.text, /Ask for a test that fails without the change/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('control: pick packages, the plan as text and back, why, stop rules', () => {
  const ctl = require('../src/cli/control');
  assert.deepStrictEqual(ctl.pickList('1,3', 4), [0, 2]);
  assert.deepStrictEqual(ctl.pickList('2-4 9', 4), [1, 2, 3]);
  assert.strictEqual(ctl.pickList('one', 4), null);
  const pk = [{ goal: 'Parser', files: 'src/p.js', check: 'parses', exclude: 'UI' }, { goal: 'Docs', files: 'README.md', check: 'documented' }];
  const t = ctl.toText(pk);
  assert.strictEqual(ctl.fromText('# only comments\n', pk), null);
  const edited = t.replace('## 1. Parser', '## 1. Parser, with errors').replace(/## 2\. Docs[\s\S]*$/, '## Tests\nfiles: test/\ncheck: npm test passes\n');
  assert.deepStrictEqual(ctl.fromText(edited, pk), [
    { from: 0, goal: 'Parser, with errors', files: 'src/p.js', check: 'parses', exclude: 'UI' },
    { goal: 'Tests', files: 'test/', check: 'npm test passes', exclude: 'Nothing else.' }]);
  assert.deepStrictEqual(ctl.keep(pk, [1]), [{ from: 1, goal: 'Docs', files: 'README.md', check: 'documented', exclude: 'Nothing else.' }]);
  const rows = ctl.why([{ kind: 'route', phase: 'plan', profile: 'x', text: 'old' }, { kind: 'user', text: 'go' },
    { kind: 'route', phase: 'work', index: 0, profile: 'h', text: 'first worker · 12% of Weekly · cheap' }], id => id.toUpperCase());
  assert.deepStrictEqual(rows, [{ step: 'Build 1', who: 'H', reason: 'first worker · 12% of Weekly · cheap' }]);
  assert.strictEqual(ctl.matches('db/migrations/001.sql', ['migrations/']), 'migrations/');
  assert.strictEqual(ctl.matches('package-lock.json', ['*.lock', 'package-lock.json']), 'package-lock.json');
  assert.strictEqual(ctl.matches('yarn.lock', ['*.lock']), '*.lock');
  assert.strictEqual(ctl.matches('src/app.js', ['migrations/', '*.lock']), null);
  const sr = require('../src/features/stoprules'), job = {}, halts = [], logs = [];
  const ev = detail => sr.hooks.event({ type: 'tool', data: { name: 'Edit', detail }, cwd: '/r', home: '/r', job, cfg: { stopOn: ['migrations/'] }, log: e => logs.push(e), halt: p => halts.push(p) });
  ev('/r/src/a.js'); ev('/r/db/migrations/1.sql'); ev('/r/db/migrations/1.sql');
  assert.strictEqual(halts.length, 1, 'stops once; resume allows that path');
  assert.match(logs[0].text, /db\/migrations\/1\.sql, which your stop rule "migrations\/" protects/);
});

test('accounts: pace forecasts, sign-in and pace notices, the CLI queue, per-folder settings', async () => {
  const pc = require('../src/features/pacing');
  const now = Date.parse('2026-12-24T12:00:00Z');
  const week = { label: 'Weekly · All models', span: '7 days', usedPercent: 80, resetsAt: new Date(now + 3 * 864e5).toISOString() };
  const f = pc.forecast(week, now);
  assert.ok(Math.abs(f.elapsed - 4 / 7) < 1e-9 && f.fullIn > 0 && f.fullIn < 864e5);
  assert.match(pc.forecastText(week, now), /^at this pace it fills up in \d+h \(2 days before the reset\)$/);
  assert.strictEqual(pc.forecastText({ ...week, usedPercent: 20 }, now), 'on pace, with room');
  const global = { get: () => ({ a: { connected: true, windows: [{ ...week, resetsAt: new Date(Date.now() + 3 * 864e5).toISOString() }] }, b: { connected: false } }) };
  const cfg = { chains: { lead: ['cl'], worker: ['cx'] }, profiles: [{ id: 'cl', label: 'Claude', account: 'a', enabled: true }, { id: 'cx', label: 'Codex', account: 'b', enabled: true }] };
  const ctx = { message: { type: 'run', mode: 'workflow' }, cfg, global };
  pc.hooks.request(ctx);
  assert.match(ctx.notices[0], /^Codex is signed out/);
  assert.match(ctx.notices[1], /^Claude · Weekly · All models: 80% used, 3 days left, at this pace it fills up in/);
  const again = { message: { type: 'run' }, cfg, global };
  pc.hooks.request(again);
  assert.strictEqual(again.notices.length, 0, 'the pace and signed-out notices show once a day');

  const q = require('../src/cli/queue');
  const mem = new Map(), store = { get: (k, d) => (mem.has(k) ? mem.get(k) : d), update: (k, v) => mem.set(k, v) };
  q.add(store, '/p', 'first'); q.add(store, '/p', 'second');
  let full = true, slept = 0;
  const engine = { config: () => ({ profiles: [{ id: 'x', account: 'x', enabled: true }], chains: { lead: ['x'] } }), global: { get: k => (k === 'cooldowns:v2' && full ? { x: Date.now() + 60e3 } : {}) } };
  const ran = [];
  const n = await q.runAll({ store, cwd: '/p', engine, exec: async t => { ran.push(t); return t === 'first' ? 0 : 1; }, say: () => {}, sleep: async () => { slept++; full = false; } });
  assert.deepStrictEqual([n, ran, slept], [2, ['first', 'second'], 1]);
  assert.deepStrictEqual(q.load(store, '/p').map(i => i.status), ['done', 'blocked']);

  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-cfg-'));
  fs.mkdirSync(path.join(dir, '.dualcode'));
  fs.writeFileSync(path.join(dir, '.dualcode', 'settings.json'), JSON.stringify({ stopOn: ['migrations/'], fastPath: false, claudeAllowedTools: ['Bash'] }));
  const conf = require('../src/cli/config').loadConfig(dir, { home: dir, env: {}, dualcodeHome: path.join(dir, 'h') });
  assert.deepStrictEqual(conf.get('stopOn'), ['migrations/']);
  assert.notDeepStrictEqual(conf.get('claudeAllowedTools'), ['Bash'], 'unsafe keys stay in user settings');
  assert.match(conf.problems.join(), /Ignored claudeAllowedTools/);
  const s = require('../src/settings').buildSettings(conf.get);
  assert.deepStrictEqual([s.stopOn, s.fastPath, s.leanAsk, s.proveTests], [['migrations/'], false, true, true]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('ux: OSC 8 links for real paths only, widths ignore them, ctrl+k opens the palette', () => {
  const { linkify } = require('../src/cli/render'), tui = require('../src/cli/tui');
  const root = require('node:path').resolve(__dirname, '..');
  const l = linkify('  see src/cli/render.js:12 and e.g. nothing/here.js, package.json', root);
  assert.match(l, /\x1b\]8;;file:\/\/[^\x07]*src\/cli\/render\.js#L12\x07src\/cli\/render\.js:12\x1b\]8;;\x07/);
  assert.ok(!l.includes('nothing/here.js\x1b'), 'a path that does not exist stays text');
  assert.ok(!/\x07package\.json/.test(l), 'a bare name without :line stays text');
  assert.strictEqual(tui.width(l), tui.width('  see src/cli/render.js:12 and e.g. nothing/here.js, package.json'));
  assert.strictEqual(tui.width(tui.truncate(l, 20)), 20);
  const ed = require('../src/cli/editor');
  assert.ok(typeof ed.prompt === 'function');
});

test('speed: test impact narrows node --test, jest and vitest, and falls back to the full run', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), { narrow } = require('../src/impact');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-imp-'));
  fs.mkdirSync(path.join(dir, 'src')); fs.mkdirSync(path.join(dir, 'test'));
  fs.writeFileSync(path.join(dir, 'test', 'math.test.js'), "const m = require('../src/math');");
  fs.writeFileSync(path.join(dir, 'test', 'other.test.js'), "const o = require('../src/other');");
  assert.deepStrictEqual(narrow(['node', '--test'], ['src/math.js'], dir), ['node', '--test', 'test/math.test.js']);
  assert.deepStrictEqual(narrow(['node', '--test'], ['src/unrelated.js'], dir), ['node', '--test'], 'nothing found → the full suite');
  assert.deepStrictEqual(narrow(['npx', 'jest'], ['src/a.ts'], dir), ['npx', 'jest', '--findRelatedTests', 'src/a.ts']);
  assert.deepStrictEqual(narrow(['npx', 'vitest', 'run'], ['src/a.ts'], dir), ['npx', 'vitest', 'related', '--run', 'src/a.ts']);
  assert.deepStrictEqual(narrow(['npx', 'jest'], ['src/a.ts', 'package.json'], dir), ['npx', 'jest'], 'config changes run everything');
  assert.deepStrictEqual(narrow(['npm', 'test'], ['src/math.js'], dir), ['npm', 'test'], 'an opaque script is left alone');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('growth: MCP server speaks JSON-RPC, task card, demo script, dashboard page', async () => {
  const { PassThrough } = require('node:stream'), mcp = require('../src/cli/mcpserver');
  const stdin = new PassThrough(), stdout = new PassThrough(); let out = '';
  stdout.on('data', d => { out += d; });
  const done = mcp.serve({ stdin, stdout, cwd: __dirname, handle: async (name, a) => (name === 'dualcode_run' ? { content: [{ type: 'text', text: 'ran ' + a.prompt }] } : null) });
  stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  stdin.write('{"jsonrpc":"2.0","id":2,"method":"tools/list"}\nnot json\n{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"dualcode_run","arguments":{"prompt":"hi"}}}\n');
  stdin.end('{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"nope"}}\n');
  await done;
  const msgs = out.trim().split('\n').map(l => JSON.parse(l));
  assert.strictEqual(msgs.find(m => m.id === 1).result.serverInfo.name, 'dualcode');
  assert.deepStrictEqual(msgs.find(m => m.id === 2).result.tools.map(t => t.name), ['dualcode_run', 'dualcode_status']);
  assert.strictEqual(msgs.find(m => m.id === 3).result.content[0].text, 'ran hi');
  assert.strictEqual(msgs.find(m => m.id === 4).error.code, -32602);
  assert.ok(msgs.some(m => m.error?.code === -32700), 'bad JSON gets a parse error');
  assert.strictEqual(msgs.length, 5, 'notifications get no reply');
  const s = mcp.summarize([{ kind: 'user', text: 'x' }, { kind: 'result', text: 'Done it.', files: [{ path: 'a.js', added: 2, removed: 1 }] }]);
  assert.match(s.text, /Done it\.\n\nFiles changed:\n- a\.js \(\+2 −1\)/);

  const demo = require('../src/cli/demo'), card = require('../src/cli/card');
  const md = card.card(demo.script());
  assert.match(md, /^### add rate limiting to login/);
  assert.match(md, /- `src\/lib\/limiter\.js` \+38 −0/);
  assert.match(md, /Built with \[DualCode\]/);
  assert.strictEqual(card.card([{ kind: 'user', text: 'hi' }]), '');
  const cast = require('../src/cli/replay').cast(demo.record(), { profiles: demo.PROFILES }).split('\n').filter(Boolean);
  assert.strictEqual(JSON.parse(cast[0]).version, 2);

  const dash = require('../src/cli/dashboard'), mem = new Map([['cli.progress', { tasks: 3, hours: Array(24).fill(1) }], ['trackRecord', [{ by: 'cx', kind: 'fix', ok: true }]]]);
  const page = dash.html(dash.data({ get: (k, d) => (mem.has(k) ? mem.get(k) : d) }));
  assert.match(page, /^<!DOCTYPE html>/);
  assert.match(page, /<th>cx<\/th>/);
  assert.ok(!/<script/.test(page), 'a static page');
});

test('platform: plugins, policy, lessons from reviews, monorepo hint, local first, audit', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-pl-')), proj = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-pj-'));
  fs.mkdirSync(path.join(home, 'plugins')); fs.mkdirSync(path.join(proj, '.dualcode', 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(home, 'plugins', 'a.js'), "module.exports = { name: 'mine', hooks: { prompt: ctx => { ctx.text += ' +mine'; }, nope: () => {} } };");
  fs.writeFileSync(path.join(home, 'plugins', 'broken.js'), 'module.exports = {');
  fs.writeFileSync(path.join(proj, '.dualcode', 'plugins', 'p.js'), "module.exports = { hooks: { prompt: ctx => { ctx.text += ' +project'; } } };");
  const pl = require('../src/plugins');
  let r = pl.load({ home, cwd: proj, cfg: {} });
  assert.deepStrictEqual(r.plugins.map(p => p.id), ['user:a'], 'project plugins stay off unless the user turns them on');
  assert.ok(r.problems.some(t => /unknown hook nope/.test(t)) && r.problems.some(t => /broken\.js did not load/.test(t)));
  r = pl.load({ home, cwd: proj, cfg: { projectPlugins: true } });
  const hooks = require('../src/hooks').createHooks(); pl.wire(hooks, r.plugins);
  assert.strictEqual((await hooks.run('prompt', { text: 'x' })).text, 'x +mine +project');

  const pol = require('../src/policy');
  fs.writeFileSync(path.join(proj, '.dualcode', 'policy.json'), JSON.stringify({ stopOn: ['db/'], taskBudget: '300k', allowCli: ['claude'], requireChecks: true }));
  const s = pol.apply({ stopOn: ['x/'], taskBudget: '1m', trustChecks: false, problems: [], profiles: [{ id: 'a', cli: 'claude', enabled: true }, { id: 'b', label: 'Codex', cli: 'codex', enabled: true }] }, pol.read(proj));
  assert.deepStrictEqual([s.stopOn, s.taskBudget, s.profiles.map(p => p.enabled), s.trustChecks], [['x/', 'db/'], '300000', [true, false], true]);
  assert.match(s.problems[0], /allows only claude; turned off here: Codex/);
  assert.strictEqual(pol.apply({ taskBudget: '100k', stopOn: [], problems: [], profiles: [] }, pol.read(proj)).taskBudget, '100000', 'never looser than yours');

  const ls = require('../src/features/lessons'), mem = new Map(), store = { get: (k, d) => (mem.has(k) ? mem.get(k) : d), update: (k, v) => mem.set(k, v) };
  const job = { id: 'j1', workflow: { packages: [{ kind: 'fix', files: ['a.js'], verified: false, review: 'The error path still returns 200. Also the test is skipped.' }] } };
  ls.hooks.stepEnd({ step: { phase: 'review', index: 0 }, job, cfg: {} });
  ls.hooks.taskEnd({ job, store });
  const next = { step: { phase: 'work', index: 0 }, job: { id: 'j2', workflow: { packages: [{ kind: 'fix', files: ['a.js'] }] } }, cfg: {}, store, text: 'Build.' };
  ls.hooks.prompt(next);
  assert.match(next.text, /Past reviews in this project sent work back[^]*- The error path still returns 200\.$/);

  const mono = require('../src/features/monorepo');
  fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ workspaces: ['packages/*'] }));
  fs.mkdirSync(path.join(proj, 'packages', 'api'), { recursive: true }); fs.writeFileSync(path.join(proj, 'packages', 'api', 'package.json'), '{"name":"@x/api"}');
  const pc = { step: { phase: 'plan' }, cfg: {}, cwd: proj, text: 'Plan.' };
  mono.hooks.prompt(pc);
  assert.match(pc.text, /npm monorepo with 1 packages: packages\/api \(@x\/api\)[^]*npm test -w <folder>/);

  const { rank } = require('../src/router');
  const list = [{ id: 'cl', cli: 'claude', account: 'a', enabled: true, roles: ['reviewer'] }, { id: 'ol', cli: 'ollama', account: 'l', enabled: true, roles: ['reviewer'] }];
  assert.strictEqual(rank(list, { role: 'reviewer', chains: { reviewer: ['cl', 'ol'] } }).ranked[0].profile.id, 'cl');
  assert.strictEqual(rank(list, { role: 'reviewer', chains: { reviewer: ['cl', 'ol'] }, localFirst: true }).ranked[0].profile.id, 'ol');

  const au = require('../src/cli/audit');
  const t = au.tasks([{ kind: 'user', text: 'hi', quick: true }, { kind: 'user', text: 'fix it', t: 5 }, { kind: 'route', phase: 'work', profile: 'cx' }, { kind: 'result', t: 9, text: 'Fixed.', files: [{ path: 'a.js', added: 1 }] }]);
  assert.deepStrictEqual([t.length, t[0].outcome, t[0].models.work, t[0].files[0].path], [1, 'done', ['cx'], 'a.js']);
  assert.match(au.markdown(t), /## .* · done\n\n> fix it\n\n- \*\*work:\*\* cx/);
  fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(proj, { recursive: true, force: true });
});

test('the editor extension never needs src/cli (the vsix leaves it out)', () => {
  const fs = require('node:fs'), path = require('node:path'), root = path.join(__dirname, '..');
  const files = ['extension.js', ...fs.readdirSync(path.join(root, 'src'), { recursive: true }).filter(f => f.endsWith('.js') && !f.startsWith('cli')).map(f => path.join('src', f))];
  const bad = files.filter(f => /require\(\s*['"](?:\.\.?\/)+(?:src\/)?cli\//.test(fs.readFileSync(path.join(root, f), 'utf8')));
  assert.deepStrictEqual(bad, []);
});

test('ctrl+v pastes the clipboard as one paste', () => {
  const { keys } = require('../src/cli/editor');
  assert.deepStrictEqual([...keys('a\x16b', { paste: null, clipboard: () => 'line 1\nline 2' })], [{ ch: 'a' }, { paste: 'line 1\nline 2' }, { ch: 'b' }]);
  assert.deepStrictEqual([...keys('\x16', { paste: null, clipboard: () => '' })], [], 'an empty clipboard pastes nothing');
});

test('a small change raced with /race skips the plan and races its one package', () => {
  const fast = require('../src/features/fast');
  assert.equal(fast.why('fix the typo in README.md', { message: { type: 'run', duel: true } }), '');
  const w = fast.fastWorkflow('fix the typo in README.md', { duel: true });
  assert.equal(w.packages.length, 1);
  assert.equal(w.packages[0].duel, true);
  assert.notEqual(fast.why('refactor the whole codebase', { message: { type: 'run', duel: true } }), '');
});

test('a quick answer stops at once on Esc, and DualCode leaving stops every quick answer still running', async () => {
  const q = require('../src/cli/quick'), cp = require('node:child_process');
  const kids = [];
  const spawn = (b, a, o) => { const ch = cp.spawn('sleep', ['30'], o); kids.push(ch); return ch; };
  const ctl = new AbortController(), t0 = Date.now();
  const p = q.quickReply({ profile: { cli: 'claude', id: 'x' }, text: 'hi', cwd: process.cwd(), spawn, signal: ctl.signal });
  setTimeout(() => ctl.abort(), 50);
  assert.equal(await p, null);
  assert.ok(Date.now() - t0 < 1000, 'resolved without waiting for the CLI to exit');
  q.quickReply({ profile: { cli: 'claude', id: 'y' }, text: 'hi', cwd: process.cwd(), spawn });
  await new Promise(r => setTimeout(r, 50));
  q.killAll();
  await new Promise(r => setTimeout(r, 200));
  assert.ok(kids.every(k => k.signalCode || k.exitCode !== null), 'no CLI left running');
});

test('fast path: the project test command is set, so DualCode runs the tests itself', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-fastcheck-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  const w = require('../src/features/fast').fastWorkflow('add an isEmpty() method');
  await require('../src/features/checks').hooks.plan({ workflow: w, cfg: {}, cwd: dir });
  assert.equal(w.packages[0].checkCommand, 'npm test');
  fs.rmSync(dir, { recursive: true, force: true });
});
