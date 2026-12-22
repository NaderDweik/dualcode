'use strict';
// Activates extension.js against a minimal fake of the VS Code API and drives the webview protocol.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-ext-'));
const writes = [], posted = [], commands = {}, statusBars = [], notices = [], settings = { profiles: [{ id: 'fake', label: 'Fake', cli: 'stdio', command: require('./helpers').fakeCli(), roles: ['lead', 'worker', 'reviewer', 'supervisor'] }] };
let provider, onMessage;
const memento = () => { const m = new Map(); return { get: (k, d) => (m.has(k) ? m.get(k) : d), update: async (k, v) => { m.set(k, v); } }; };
const event = () => () => ({ dispose() {} });
const fake = {
  Uri: { file: p => ({ fsPath: p, toString: () => 'file://' + p }) },
  workspace: {
    workspaceFolders: [{ uri: { fsPath: folder } }], isTrusted: true,
    asRelativePath: (u, inc) => path.relative(folder, u.fsPath || u),
    getConfiguration: () => ({ get: k => settings[k], update: async (k, v, target) => { writes.push([k, v, target]); settings[k] = v; } }),
    onDidChangeConfiguration: event(), onDidChangeWorkspaceFolders: event(), onDidGrantWorkspaceTrust: event(),
    fs: { stat: async () => { throw new Error('missing'); }, writeFile: async () => {} }
  },
  window: {
    registerWebviewViewProvider: (id, p) => { provider = p; return { dispose() {} }; },
    createTerminal: () => ({ show() {} }), showWarningMessage: async (...a) => { notices.push({ level: 'warning', args: a }); return undefined; }, showInformationMessage: async (...a) => { notices.push({ level: 'info', args: a }); return undefined; }, showTextDocument: async () => {}, activeTextEditor: undefined,
    onDidChangeActiveTextEditor: event(),
    createStatusBarItem: (align, priority) => { const item = { alignment: align, priority, text: '', tooltip: '', command: '', name: '', show() { item.shown = true; }, hide() {}, dispose() {} }; statusBars.push(item); return item; }
  },
  ConfigurationTarget: { Global: 1 },
  StatusBarAlignment: { Left: 1, Right: 2 },
  MarkdownString: class { constructor(value = '') { this.value = value; } appendMarkdown(s) { this.value += s; return this; } },
  commands: { registerCommand: (id, fn) => { commands[id] = fn; return { dispose() {} }; }, executeCommand: async () => {} }
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'vscode' ? fake : load.call(this, request, ...rest); };

test('activates, renders the webview and runs a task end to end', async () => {
  const ext = require('../extension.js');
  test.after(() => ext.deactivate());
  const ctx = { extensionPath: path.join(__dirname, '..'), workspaceState: memento(), globalState: memento(), subscriptions: [] };
  ext.activate(ctx);
  assert.ok(commands['dualcode.resume'] && commands['dualcode.refreshUsage']);
  const bar = statusBars.at(-1);
  assert.equal(bar.text, '$(hubot) DualCode');
  assert.equal(bar.command, 'dualcode.open');
  assert.ok(bar.shown);
  const panel = {
    visible: true,
    webview: { cspSource: 'vscode-resource:', asWebviewUri: u => u, postMessage: m => { posted.push(m); return Promise.resolve(true); }, onDidReceiveMessage: fn => { onMessage = fn; } },
    onDidChangeVisibility: event(), onDidDispose: event()
  };
  provider.resolveWebviewView(panel);
  assert.doesNotMatch(panel.webview.html, /\{\{/, 'all placeholders filled');
  assert.match(panel.webview.html, /script-src 'nonce-[^']+'/);
  await onMessage({ type: 'ready' });
  await new Promise(r => setTimeout(r, 200));
  const state = posted.filter(m => m.type === 'state').at(-1).state;
  assert.equal(state.folder, path.basename(folder));
  assert.deepEqual(state.profiles.map(p => p.id), ['fake']);
  await onMessage({ type: 'models', cli: 'claude', configDir: '' });
  const got = posted.filter(m => m.type === 'models').at(-1);
  assert.equal(got.cli, 'claude');
  assert.deepEqual(got.catalog.models.map(m => m.id), ['fable', 'opus', 'sonnet', 'haiku']);
  await onMessage({ type: 'models', cli: 'gemini', configDir: '' });
  assert.equal(posted.filter(m => m.type === 'models').at(-1).catalog, null);
  process.env.FAKE_SCENARIO = 'stdio-ok';
  await onMessage({ type: 'run', prompt: 'Say hi', mode: 'direct', preference: 'auto' });
  const entries = posted.filter(m => m.type === 'entry').map(m => m.entry);
  assert.ok(entries.some(e => e.kind === 'user' && e.text === 'Say hi'));
  assert.ok(entries.some(e => e.kind === 'agent' && /plain answer/.test(e.text)));
  const after = posted.filter(m => m.type === 'state').at(-1).state;
  assert.equal(after.stats.fake.turns, 1, 'workspace stats recorded');
  assert.equal(after.historyCount, 0, 'chat turns leave no history record');
  await ctx.workspaceState.update('history:v1:' + folder, [{ id: 'h1', goal: 'Say hi', outcome: 'done', startedAt: 1, endedAt: 2 }]);
  // History: a stored task is listed; clearing asks first (modal) and sends the empty list.
  await onMessage({ type: 'history' });
  const listed = posted.filter(m => m.type === 'history').at(-1).items;
  assert.deepEqual(listed.map(h => [h.goal, h.outcome]), [['Say hi', 'done']]);
  notices.length = 0;
  await onMessage({ type: 'forgetHistory' });
  assert.equal(notices.at(-1).args[1].modal, true);
  await onMessage({ type: 'history' });
  assert.equal(posted.filter(m => m.type === 'history').at(-1).items.length, 1, 'declined: nothing cleared');
  const ask = fake.window.showWarningMessage;
  fake.window.showWarningMessage = async () => 'Clear';
  await onMessage({ type: 'forgetHistory' });
  fake.window.showWarningMessage = ask;
  assert.deepEqual(posted.filter(m => m.type === 'history').at(-1).items, []);
  ext.deactivate();
});

test('registers the editor and explorer "ask DualCode" commands', () => {
  const ext = require('../extension.js');
  test.after(() => ext.deactivate());
  ext.activate({ extensionPath: path.join(__dirname, '..'), workspaceState: memento(), globalState: memento(), subscriptions: [] });
  assert.equal(typeof commands['dualcode.askSelection'], 'function');
  assert.equal(typeof commands['dualcode.addFile'], 'function');
});

const ext = require('../extension.js');
const now = Date.parse('2026-12-21T10:00:00Z');
const view = o => ({ running: false, job: undefined, accounts: {}, profiles: [], now, ...o });

test('status text: idle, building, chat, waiting, blocked', () => {
  assert.deepEqual(ext._statusText(view({})), { text: '$(hubot) DualCode', tooltip: 'Click to open DualCode' });
  const pk = [1, 2, 3, 4].map((i, n) => ({ id: 'p' + i, status: n < 1 ? 'done' : 'queued' }));
  const build = ext._statusText(view({ running: true, job: { mode: 'workflow', workflow: { phase: 'work', packages: pk } } }));
  assert.equal(build.text, '$(sync~spin) DualCode · Build 1/4');
  assert.equal(ext._statusText(view({ running: true, job: { mode: 'direct' } })).text, '$(sync~spin) DualCode · Chat');
  const waiting = ext._statusText(view({ job: { goal: 'g', finished: false, wake: now + 3600000 } }));
  assert.ok(waiting.text.startsWith('$(clock) DualCode · resumes '), waiting.text);
  assert.equal(ext._statusText(view({ job: { goal: 'g', finished: false, workflow: { phase: 'blocked' } } })).text, '$(warning) DualCode · Blocked');
});

test('status tooltip: escapes model-supplied labels and shows n/a for missing data', () => {
  const v = view({
    profiles: [{ label: 'Work*', account: 'a1' }, { label: 'Home', account: 'a2' }],
    accounts: {
      a1: { windows: [{ label: '5h*', usedPercent: 42.6 }] },
      a2: { windows: [{ label: 'Week', usedPercent: null }, { label: 'Opus', usedPercent: NaN }] }
    }
  });
  const { tooltip } = ext._statusText(v);
  assert.ok(tooltip.includes('**Work\\***'), tooltip);
  assert.ok(tooltip.includes('5h\\* 43%'), tooltip);
  assert.ok(tooltip.includes('Week n/a'), tooltip);
  assert.ok(tooltip.includes('Opus n/a'), tooltip);
  assert.doesNotMatch(tooltip, /\b0%/);
  assert.ok(!tooltip.includes('Work*'), 'raw label must not leak');
});

test('notice text: finished, blocked, waiting, stopped', () => {
  const fin = ext._notifyText({ goal: 'Ship it', finished: true });
  assert.equal(fin.level, 'info');
  assert.ok(fin.text.startsWith('DualCode finished: Ship it'));
  const bl = ext._notifyText({ goal: 'x', workflow: { phase: 'blocked' } });
  assert.equal(bl.level, 'warning');
  assert.ok(bl.text.startsWith('DualCode is blocked: '));
  const w = ext._notifyText({ goal: 'x', wake: now });
  assert.equal(w.level, 'info');
  assert.match(w.text, /resumes at \d\d:\d\d$/);
  assert.equal(ext._notifyText({ goal: 'x', finished: false }), null);
  assert.equal(ext._notifyText(null), null);
  assert.ok(ext._notifyText({ goal: 'x', workflow: { phase: 'approve' } }).text.startsWith('DualCode has a plan ready'));
  assert.equal(ext._statusText(view({ job: { goal: 'g', finished: false, workflow: { phase: 'approve', packages: [] } } })).text, '$(checklist) DualCode · Plan ready');
});

test('notify shows a message with an Open action when the job finishes', async () => {
  notices.length = 0;
  ext._notifyJob({ goal: 'Build the thing', finished: true });
  await new Promise(r => setTimeout(r, 0));
  assert.equal(notices.length, 1);
  assert.equal(notices[0].level, 'info');
  assert.ok(notices[0].args[0].startsWith('DualCode finished:'));
  assert.equal(notices[0].args[1], 'Open');
  ext._notifyJob(null);
  assert.equal(notices.length, 1, 'no job, no notice');
});

test('openChange stays inside the workspace and falls back to opening the file', async () => {
  const calls = [];
  fake.commands.executeCommand = async (id, arg) => { calls.push([id, arg?.fsPath]); if (id === 'git.openChange') throw new Error('no repo'); };
  await onMessage({ type: 'openChange', path: '../escape.txt' });
  await onMessage({ type: 'openChange', path: '/etc/passwd' });
  assert.deepEqual(calls, []);
  fs.writeFileSync(path.join(folder, 'f.txt'), 'x');
  await onMessage({ type: 'openChange', path: 'f.txt', status: 'modified' });
  assert.deepEqual(calls, [['git.openChange', path.join(folder, 'f.txt')], ['vscode.open', path.join(folder, 'f.txt')]]);
  calls.length = 0;
  await onMessage({ type: 'openChange', path: 'gone.txt', status: 'deleted' });
  assert.deepEqual(calls.map(c => c[0]), ['git.openChange']);
  await onMessage({ type: 'openScm' });
  assert.equal(calls.at(-1)[0], 'workbench.view.scm');
});

test('Getting Started: command registered, opens once on first activation', async () => {
  const calls = [], prev = fake.commands.executeCommand;
  fake.commands.executeCommand = async (id, ...args) => { calls.push([id, ...args]); };
  const g = memento();
  try {
    const ext = require('../extension.js');
    assert.equal(typeof commands['dualcode.walkthrough'], 'function');
    ext.activate({ extensionPath: path.join(__dirname, '..'), workspaceState: memento(), globalState: g, subscriptions: [] });
    test.after(() => ext.deactivate());
    const opens = () => calls.filter(c => c[0] === 'workbench.action.openWalkthrough');
    assert.deepEqual(opens(), [['workbench.action.openWalkthrough', 'naderdweik.dualcode#dualcode.start', false]]);
    assert.equal(g.get('walkthroughShown'), true);
    ext.deactivate();
    ext.activate({ extensionPath: path.join(__dirname, '..'), workspaceState: memento(), globalState: g, subscriptions: [] });
    assert.equal(opens().length, 1, 'second activation does not reopen it');
    ext.deactivate();
  } finally { fake.commands.executeCommand = prev; }
});

test('Getting Started: every walkthrough media file ships in the package', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const walks = pkg.contributes.walkthroughs || [];
  assert.equal(walks.length, 1);
  assert.ok(pkg.contributes.commands.some(c => c.command === 'dualcode.walkthrough'));
  const media = walks.flatMap(w => w.steps.map(s => s.media)).filter(Boolean).flatMap(m => [m.markdown, m.image]).filter(Boolean);
  assert.equal(media.length, 4);
  for (const rel of media) assert.ok(fs.existsSync(path.join(__dirname, '..', rel)), rel + ' is missing');
  assert.ok(!media.some(rel => rel.startsWith('docs/')), 'docs/ is excluded from the package');
});

test('setRoles and saveProfiles write settings, materializing defaults', async () => {
  const keep = settings.profiles;
  writes.length = 0;
  await onMessage({ type: 'setRoles', roles: { lead: ['fake', 'ghost'], supervisor: ['fake'], worker: ['fake'], reviewer: [] } });
  assert.deepEqual(writes[0], ['roles', { lead: ['fake'], supervisor: ['fake'], worker: ['fake'], reviewer: [] }, 1]);
  assert.equal(posted.filter(m => m.type === 'state').at(-1).state.clis.some(c => c.id === 'claude'), true);
  // No custom profiles: defaults are materialized before the change.
  settings.profiles = [];
  writes.length = 0;
  const defaults = require('../src/profiles').DEFAULT_PROFILES;
  await onMessage({ type: 'saveProfiles', profiles: defaults.filter(p => !p.optional).map(p => ({ id: p.id, label: p.id === 'haiku' ? 'Fast' : p.label, enabled: p.id !== 'antigravity' })) });
  const saved = writes.find(w => w[0] === 'profiles')[1];
  assert.equal(saved.length, defaults.filter(p => !p.optional).length);
  assert.equal(saved.find(p => p.id === 'haiku').label, 'Fast');
  assert.equal(saved.find(p => p.id === 'haiku').model, 'haiku', 'untouched fields kept');
  assert.equal(saved.find(p => p.id === 'antigravity').enabled, false);
  // A new model with its own config folder, joining the worker chain.
  writes.length = 0;
  await onMessage({ type: 'saveProfiles', roles: { worker: ['claude2'] }, profiles: [...saved, { id: 'claude2', label: 'Claude 2', cli: 'claude', model: 'opus', configDir: '~/.c2', roles: ['worker'], enabled: true }] });
  assert.equal(writes.find(w => w[0] === 'profiles')[1].at(-1).configDir, '~/.c2');
  assert.deepEqual(writes.find(w => w[0] === 'roles')[1].worker, ['claude2']);
  // Invalid input is refused with a toast and nothing is written.
  writes.length = 0;
  await onMessage({ type: 'saveProfiles', profiles: [{ id: 'Bad Id', label: 'x', cli: 'claude' }] });
  assert.equal(writes.length, 0);
  assert.ok(posted.filter(m => m.type === 'toast').length);
  settings.profiles = keep;
});

test('removeProfile asks first and drops the profile from chains', async () => {
  const keep = settings.profiles, keepRoles = settings.roles;
  settings.profiles = [{ id: 'a', label: 'A', cli: 'claude' }, { id: 'b', label: 'B', cli: 'codex' }];
  settings.roles = { lead: ['a', 'b'] };
  writes.length = 0; notices.length = 0;
  await onMessage({ type: 'removeProfile', id: 'b' });
  assert.equal(writes.length, 0, 'declined');
  assert.equal(notices.at(-1).args[1].modal, true);
  const ask = fake.window.showWarningMessage;
  fake.window.showWarningMessage = async () => 'Remove';
  await onMessage({ type: 'removeProfile', id: 'b' });
  fake.window.showWarningMessage = ask;
  assert.deepEqual(writes.find(w => w[0] === 'profiles')[1].map(p => p.id), ['a']);
  assert.deepEqual(writes.find(w => w[0] === 'roles')[1].lead, ['a']);
  settings.profiles = keep; settings.roles = keepRoles;
});

test('removeProfile on default settings never writes the optional flag or all-empty roles', async () => {
  const keep = settings.profiles, keepRoles = settings.roles;
  settings.profiles = []; settings.roles = {};
  writes.length = 0;
  const ask = fake.window.showWarningMessage;
  fake.window.showWarningMessage = async () => 'Remove';
  await onMessage({ type: 'removeProfile', id: 'haiku' });
  fake.window.showWarningMessage = ask;
  const list = writes.find(w => w[0] === 'profiles')[1];
  assert.ok(list.length >= 4 && !list.some(p => p.id === 'haiku'));
  assert.ok(list.every(p => !('optional' in p)), 'optional is never written to user settings');
  assert.equal(writes.some(w => w[0] === 'roles'), false, 'no custom roles, so none are written');
  settings.profiles = keep; settings.roles = keepRoles;
});

test('saveCustomRoles and savePlaybook validate and write Global settings; state carries them to the panel', async () => {
  const keep = settings.profiles;
  settings.profiles = [{ id: 'a', label: 'A', cli: 'claude' }, { id: 'b', label: 'B', cli: 'codex' }];
  writes.length = 0;
  await onMessage({ type: 'saveCustomRoles', roles: [
    { id: 'sec', name: 'Security reviewer', does: 'Looks for leaks.', kind: 'check', chain: ['a', { profile: 'b', effort: 'high' }, 'ghost'] },
    { id: 'lead', name: 'Nope', does: 'x', kind: 'build' }, { id: 'bad', name: 'x', does: 'x', kind: 'both' }] });
  const w = writes.find(x => x[0] === 'customRoles');
  assert.equal(w[2], 1, 'Global');
  assert.deepEqual(w[1], [{ id: 'sec', name: 'Security reviewer', does: 'Looks for leaks.', kind: 'check', chain: ['a', { profile: 'b', effort: 'high' }] }]);
  const st = posted.filter(m => m.type === 'state').at(-1).state;
  assert.deepEqual(st.customRoles.map(r => [r.id, r.chain]), [['sec', ['a', 'b']]]);
  assert.deepEqual(st.efforts['custom:sec'], { b: 'high' });
  assert.equal(st.playbook.length, 5, 'default playbook until the setting is written');
  // Playbook: validated, limited, resettable.
  writes.length = 0;
  await onMessage({ type: 'savePlaybook', rules: [{ title: 'Mine', text: 'Be brief.' }, { title: '', text: 'x' }] });
  assert.deepEqual(writes.find(x => x[0] === 'playbook'), ['playbook', [{ title: 'Mine', text: 'Be brief.' }], 1]);
  assert.deepEqual(posted.filter(m => m.type === 'state').at(-1).state.playbook, [{ title: 'Mine', text: 'Be brief.' }]);
  writes.length = 0;
  await onMessage({ type: 'savePlaybook', rules: 'nope' });
  assert.equal(writes.length, 0, 'not a list: nothing written');
  await onMessage({ type: 'savePlaybook', reset: true });
  assert.deepEqual(writes.find(x => x[0] === 'playbook'), ['playbook', undefined, 1], 'reset clears the setting');
  // Creating a role with a brand-new model writes the profile and the role together; efforts survive.
  writes.length = 0;
  await onMessage({ type: 'saveProfiles', roles: { worker: [{ profile: 'b', effort: 'low' }] }, customRoles: [{ id: 'docs', name: 'Docs', does: 'Docs.', kind: 'build', chain: [{ profile: 'c', effort: 'high' }] }],
    profiles: [{ id: 'a', label: 'A', cli: 'claude' }, { id: 'b', label: 'B', cli: 'codex' }, { id: 'c', label: 'C', cli: 'codex', model: 'gpt-6.3-astra' }] });
  assert.deepEqual(writes.find(x => x[0] === 'roles')[1].worker, [{ profile: 'b', effort: 'low' }]);
  assert.deepEqual(writes.find(x => x[0] === 'customRoles')[1][0].chain, [{ profile: 'c', effort: 'high' }]);
  assert.equal(writes.find(x => x[0] === 'profiles')[1].length, 3);
  settings.profiles = keep; delete settings.customRoles; delete settings.playbook; delete settings.roles;
});

test('the finished notice carries the summary; blocked and waiting stay plain', () => {
  assert.equal(ext._notifyText({ goal: 'Ship it', finished: true }).text, 'DualCode finished: Ship it');
  assert.equal(ext._notifyText({ goal: 'Ship it', finished: true }, { packages: 4, files: 1, ms: 240000 }).text, 'DualCode finished: Ship it · 4 packages verified · 1 file · 4 min');
  assert.equal(ext._doneSummary({ packages: 1, files: 0, ms: 20000 }), ' · 1 package verified · 20 s');
  assert.equal(ext._notifyText({ goal: 'x', workflow: { phase: 'blocked' } }, { packages: 4 }).text, 'DualCode is blocked: x');
});
