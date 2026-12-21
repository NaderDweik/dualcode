'use strict';
// Activates extension.js against a minimal fake of the VS Code API and drives the webview protocol.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-ext-'));
const posted = [], commands = {}, settings = { profiles: [{ id: 'fake', label: 'Fake', cli: 'stdio', command: require('./helpers').fakeCli(), roles: ['lead', 'worker', 'reviewer', 'supervisor'] }] };
let provider, onMessage;
const memento = () => { const m = new Map(); return { get: (k, d) => (m.has(k) ? m.get(k) : d), update: async (k, v) => { m.set(k, v); } }; };
const event = () => () => ({ dispose() {} });
const fake = {
  Uri: { file: p => ({ fsPath: p, toString: () => 'file://' + p }) },
  workspace: {
    workspaceFolders: [{ uri: { fsPath: folder } }], isTrusted: true,
    getConfiguration: () => ({ get: k => settings[k] }),
    onDidChangeConfiguration: event(), onDidChangeWorkspaceFolders: event(), onDidGrantWorkspaceTrust: event(),
    fs: { stat: async () => { throw new Error('missing'); }, writeFile: async () => {} }
  },
  window: {
    registerWebviewViewProvider: (id, p) => { provider = p; return { dispose() {} }; },
    createTerminal: () => ({ show() {} }), showWarningMessage() {}, showTextDocument: async () => {}
  },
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
  process.env.FAKE_SCENARIO = 'stdio-ok';
  await onMessage({ type: 'run', prompt: 'Say hi', mode: 'direct', preference: 'auto' });
  const entries = posted.filter(m => m.type === 'entry').map(m => m.entry);
  assert.ok(entries.some(e => e.kind === 'user' && e.text === 'Say hi'));
  assert.ok(entries.some(e => e.kind === 'agent' && /plain answer/.test(e.text)));
  const after = posted.filter(m => m.type === 'state').at(-1).state;
  assert.equal(after.stats.fake.turns, 1, 'workspace stats recorded');
  ext.deactivate();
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
