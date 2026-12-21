'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { operations, reference, commitMessage, taskEnd } = require('../src/shipping');
const { integrations, registerFixes } = require('../src/features/integrations');
const { createEngine } = require('../src/engine');
const { createHooks } = require('../src/hooks');
const { wire } = require('../src/features');
const { profiles, roleChains } = require('../src/profiles');

const url = 'https://github.com/team/app/pull/71';
const pr = { url, title: 'Retry payments', body: 'Retry once.' };
const issue = { title: 'Blank totals', body: 'Total disappears on reload.', comments: [{ body: 'Firefox only' }], labels: [{ name: 'bug' }] };
const patch = 'diff --git a/pay.js b/pay.js\n@@ -9 +9 @@\n+retry()';
const after = { head: 'abc', files: { 'a*.js': { h: 'a' }, '-old': { h: 'deleted' }, unrelated: { h: 'c' } } };
const files = [{ path: 'a*.js', status: 'modified' }, { path: '-old', status: 'deleted' }];
const job = { goal: 'Fix totals', mode: 'workflow', workflow: { summary: 'Preserve totals', packages: [{ goal: 'Handle empty responses' }] } };
const form = { action: 'draft', branch: 'dualcode/totals', message: 'fix: totals', title: 'Show totals', body: 'Fixed\n- a*.js' };
function fake(fail, snapshot = after) {
  const calls = [];
  const ops = operations(async (bin, args, opts) => {
    assert.equal(opts.cwd, '/repo');
    calls.push([bin, ...args]);
    if (fail && args.includes(fail)) throw Object.assign(Error('exit 1'), { stdout: 'out\n', stderr: 'bad\n' });
    return { stdout: args[1] === 'view' ? JSON.stringify(args[0] === 'pr' ? pr : issue) : args[1] === 'diff' ? patch : 'ok' };
  }, async () => snapshot);
  return { calls, ops };
}
function report() {
  const entry = { kind: 'result', id: 'done', files, text: 'Finished' };
  taskEnd({ job, files, after, report: entry });
  return entry;
}

test('issue references are anchored, keep user instructions and preserve the URL repository', async () => {
  const { calls, ops } = fake();
  for (const prompt of ['read #32', '#1abc', url, 'https://github.com.evil.org/team/app/issues/3', '123']) {
    await ops.request({ message: { prompt }, cwd: '/repo' });
  }
  assert.equal(calls.length, 0);
  const message = { prompt: 'https://github.com/team/app/issues/123#issuecomment-2' };
  await ops.request({ message, cwd: '/repo' });
  assert.deepEqual(calls[0], ['gh', 'issue', 'view', '123', '--json', 'title,body,comments,labels,url', '--repo', 'team/app']);
  assert.equal(message.prompt, 'Fix #123: Blank totals');
  assert.deepEqual(message.source.comments, ['Firefox only']);
  assert.equal(reference('9', 'pull', true).number, '9');
  assert.equal(reference('--help', 'pull', true), null);
});

test('missing and signed-out gh include install and sign-in guidance', async () => {
  for (const code of ['ENOENT', 4]) {
    const ops = operations(async () => { throw Object.assign(Error('failed'), { code }); });
    const ctx = { message: { prompt: '#123' } };
    await ops.request(ctx);
    assert.equal(ctx.message.prompt, '#123', 'the task runs as typed');
    assert.match(ctx.notices[0], /Running the task as typed/);
    assert.match(ctx.notices[0], /Could not read issue #123/);
    assert.match(ctx.notices[0], /cli\.github\.com/);
  }
});

test('suggested commit is deterministic, conventional, bounded and includes plan, package and files', () => {
  const long = { ...job, goal: 'Fix ' + 'layout '.repeat(40) };
  const msg = commitMessage(long, files);
  assert.equal(msg, commitMessage(long, files));
  assert.match(msg, /^fix: Fix layout/);
  assert.ok(msg.split('\n')[0].length <= 72);
  assert.ok(msg.endsWith('\n\n- Preserve totals\n- Handle empty responses\n- modified a*.js\n- deleted -old'));
  const direct = {};
  taskEnd({ job: { mode: 'direct', goal: 'Refactor tests' }, report: direct, files, after });
  assert.equal(direct.shipping.draft, false);
  assert.match(direct.shipping.message, /^refactor:/);
});

test('draft commits only literal task paths and publishes in order', async () => {
  const { calls, ops } = fake();
  const entry = report();
  assert.equal(calls.length, 0);
  await ops.publish('/repo', entry, { ...form, files: ['secret'] });
  assert.deepEqual(calls, [
    ['gh', 'auth', 'status'], ['git', 'switch', '-c', form.branch],
    ['git', '--literal-pathspecs', 'add', '-A', '--', 'a*.js', '-old'],
    ['git', '--literal-pathspecs', 'commit', '--only', '-m', form.message, '--', 'a*.js', '-old'],
    ['git', 'push', '-u', 'origin', form.branch],
    ['gh', 'pr', 'create', '--draft', '--head', form.branch, '--title', form.title, '--body', form.body]
  ]);
});

test('commit only does not push, stale reports cannot stage subsequent edits', async () => {
  const { calls, ops } = fake();
  const commit = { action: 'commit', message: form.message };
  await ops.publish('/repo', report(), commit);
  assert.equal(calls.length, 2);
  assert.equal(calls[1][2], 'commit');
  const stale = fake(null, { ...after, files: { 'a*.js': { h: 'new' } } });
  await assert.rejects(stale.ops.publish('/repo', report(), commit), /changed since/);
  assert.equal(stale.calls.length, 0);
});

test('each git or gh failure stops immediately with both output streams intact', async () => {
  for (const fail of ['status', 'switch', 'add', 'commit', 'push', 'create']) {
    const { calls, ops } = fake(fail);
    await assert.rejects(ops.publish('/repo', report(), form), e => e.message === 'out\nbad\n');
    assert.ok(calls.at(-1).includes(fail));
  }
});

function setup(ops, answer) {
  const list = profiles([{ id: 'lead', cli: 'claude', roles: ['lead'] }, { id: 'one', cli: 'codex', roles: ['reviewer'] },
    { id: 'two', cli: 'claude', roles: ['reviewer'] }, { id: 'disabled', cli: 'codex', roles: ['reviewer'], enabled: false }]);
  const cfg = { profiles: list, chains: roleChains(list), maxParallel: 2, progressFile: 'progress.md', approvePlan: true };
  const hooks = createHooks(), m = new Map(), calls = [], writes = [];
  const store = { get: (key, d) => m.has(key) ? m.get(key) : d, update: async (key, val) => m.set(key, val) };
  const handlers = wire([integrations(ops)], hooks);
  const engine = createEngine({ store, global: store, config: () => cfg, hooks, isolate: { prune: async () => {} },
    snapshot: async () => { writes.push('snapshot'); return null; }, progress: async () => writes.push('progress'),
    probe: async () => ({ installed: true, connected: true, windows: [] }),
    run: async (p, prompt, options) => {
      calls.push({ id: p.id, prompt, readOnly: options.readOnly });
      return { ok: true, answer: JSON.stringify(answer(p)), usage: {} };
    } });
  return { engine, calls, writes, handlers, cfg };
}

test('issue from the task box reaches the model, task chip and approval checkpoint', async () => {
  const { ops } = fake();
  const { engine, calls } = setup(ops, () => ({ packages: [{ goal: 'Totals', files: 'pay.js', check: 'test' }] }));
  await engine.launch('/repo', { type: 'run', prompt: '#123' });
  assert.equal(calls.length, 1);
  assert.match(calls[0].prompt, /Total disappears on reload.*Firefox only/);
  const view = engine.view('/repo');
  assert.equal(view.job.goal, 'Fix #123: Blank totals');
  assert.deepEqual(view.ext.issue, { number: '123', title: issue.title });
  assert.ok(view.job.awaitingApproval);
});

test('PR review fans out read-only, lead merges by severity and only explicit comment posts the report', async () => {
  const { calls: gh, ops } = fake();
  const { cfg, engine, calls, writes, handlers } = setup(ops, p => ({
    findings: (p.id === 'lead' ? ['Nit', 'Risk', 'Bug'] : ['Risk']).map(severity => ({ severity, file: 'pay.js', line: 9, detail: p.id + ' review' }))
  }));
  const msg = await ops.review('/repo', reference(url, 'pull', true), cfg);
  await engine.launch('/repo', msg);
  assert.deepEqual(calls.map(c => c.id), ['one', 'two', 'lead']);
  assert.ok(calls.every(c => c.readOnly && c.prompt.includes('diff --git')));
  assert.match(calls[2].prompt, /one review.*two review/);
  assert.deepEqual(writes, []);
  assert.deepEqual(gh.map(c => c.slice(0, 4)), [['gh', 'pr', 'view', '71'], ['gh', 'pr', 'diff', '71']]);
  const entry = engine.log('/repo').at(-1);
  assert.equal(entry.kind, 'result');
  assert.match(entry.text, /Bug.*pay.js:9.*\n.*Risk.*\n.*Nit/);
  assert.equal(entry.pullRequest, url);
  assert.equal(entry.shipping, undefined);
  const ctx = { engine, root: () => '/repo', vscode: { workspace: { isTrusted: true } }, post() {}, notify() {} };
  await handlers.publishTask({ id: entry.id, action: 'comment', body: 'altered' }, ctx);
  assert.deepEqual(gh[2], ['gh', 'pr', 'comment', url, '--body', entry.text]);
});

test('malformed PR results cannot request a write or a repair', async () => {
  const { ops } = fake();
  const { engine, cfg, calls } = setup(ops, () => ({ pass: false, repair: 0, evidence: 'build instead' }));
  await engine.launch('/repo', await ops.review('/repo', reference('71', 'pull', true), cfg));
  assert.ok(calls.length && calls.every(c => c.readOnly));
  assert.equal(engine.job('/repo').workflow.phase, 'review');
  assert.equal(engine.log('/repo').at(-1).kind, 'error');
});

function fixes(tests) {
  const providers = {}, commands = {}, drafts = [];
  const vscode = { commands: { registerCommand: (id, fn) => { commands[id] = fn; } },
    workspace: { asRelativePath: () => 'pay.js' }, CodeActionKind: { QuickFix: 'quickfix' }, DiagnosticSeverity: { Error: 0 },
    CodeAction: class { constructor(title) { this.title = title; } }, EventEmitter: class {}, Range: class {},
    CodeLens: class { constructor(range, command) { this.command = command; } }, TestResultState: { Failed: 4, Errored: 6 }, tests,
    languages: { registerCodeActionsProvider: (_, p) => { providers.action = p; }, registerCodeLensProvider: (_, p) => { providers.lens = p; } } };
  registerFixes({ context: { subscriptions: [] }, vscode, prefill: text => drafts.push(text) });
  return { providers, commands, drafts };
}
test('only errors get fixes, prefill ±20 lines and leave Send to the user', () => {
  const { providers, commands, drafts } = fixes();
  const doc = { lineCount: 90, lineAt: i => ({ text: 'line ' + i }) };
  const actions = providers.action.provideCodeActions(doc, null, { diagnostics: [{ severity: 0, range: { start: { line: 40 } }, message: 'Undefined' }, { severity: 1 }] });
  assert.equal(actions.length, 1);
  assert.equal(actions[0].title, 'Fix with DualCode');
  assert.equal(providers.lens, undefined);
  assert.deepEqual(drafts, []);
  const c = actions[0].command;
  commands[c.command](...c.arguments);
  assert.match(drafts[0], /^Fix this error: Undefined at pay.js:41\n\n21 \| line 20/);
  assert.ok(drafts[0].endsWith('61 | line 60'));
  commands['dualcode.fixFailingTests']();
  assert.deepEqual(drafts[1], { quick: 'tests' });
});
test('test lenses use only the latest failed tests with locations in this file', () => {
  const item = state => ({ range: { start: { line: 9 } }, uri: { fsPath: 'pay.js' }, taskStates: [{ state }], label: 'refund' });
  const { providers } = fixes({ testResults: [{ results: [{ children: [item(4), item(3)] }] }, { results: [item(6)] }] });
  const lenses = providers.lens.provideCodeLenses({ uri: { fsPath: 'pay.js' } });
  assert.equal(lenses.length, 1);
  assert.match(lenses[0].command.arguments[0], /refund.*pay.js:10/);
});
