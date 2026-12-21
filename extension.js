'use strict';

// VS Code glue: settings, storage, the webview and commands. All orchestration lives in src/engine.js.

const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { profiles, roleChains, findCli, envFor, CLI_INFO } = require('./src/profiles');
const { probeAccount } = require('./src/usage');
const { runCli } = require('./src/runner');
const { createEngine } = require('./src/engine');
const { changedFiles, writeProgress, readProjectRules } = require('./src/continuity');

let view = null, engine = null, ctx = null, pollTimer = null, statusItem = null, statusTimer = null;
const root = () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
const post = (type, data = {}) => view?.webview.postMessage({ type, ...data });
const PHASES = { plan: 'Plan', work: 'Build', review: 'Review', final: 'Final' };
const hhmm = t => { const d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
const clip = s => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > 80 ? s.slice(0, 79) + '…' : s; };

function settings() {
  const c = vscode.workspace.getConfiguration('dualcode');
  const problems = [];
  const allowed = (c.get('claudeAllowedTools') || []).filter(t => typeof t === 'string' && t.trim());
  const list = profiles(c.get('profiles'), problems).map(p => (p.cli === 'claude' && !p.allowedTools.length ? { ...p, allowedTools: allowed } : p));
  return {
    profiles: list, problems,
    chains: roleChains(list, c.get('roles') || {}),
    chatRole: c.get('chatRole') || 'supervisor',
    reserveAbove: c.get('reserveLeadCapacityAbove') ?? 80,
    strictRoles: !!c.get('strictRoles'),
    maxParallel: Math.max(1, Math.min(4, c.get('maxParallel') ?? 3)),
    autoResume: c.get('autoResume') !== false,
    rolloverTokens: c.get('rolloverTokens') || 0,
    extraRules: c.get('rules') || '',
    useProjectRules: c.get('useProjectRules') !== false,
    progressFile: c.get('progressFile') ?? '.dualcode/PROGRESS.md',
    idleMs: (c.get('idleTimeoutMinutes') ?? 20) * 60000,
    packetBudget: 9000,
    handoffBudget: 6000,
    limitCooldownMs: 15 * 60000,
    maxAttempts: 3,
    usageRefreshMs: (c.get('usageRefreshMinutes') ?? 5) * 60000
  };
}

function scoped(memento) {
  return { get: (k, d) => memento.get(k, d), update: (k, v) => memento.update(k, v) };
}

function pushState() {
  updateStatus();
  if (!view) return;
  post('state', { state: { ...engine.view(root()), trusted: vscode.workspace.isTrusted, folder: root() ? path.basename(root()) : '' } });
}

// Status bar: what DualCode is doing right now, with plan usage in the tooltip.
function updateStatus() {
  if (!statusItem || !engine) return;
  const v = engine.view(root()), job = v.job, wf = job?.workflow, pk = wf?.packages || [], now = v.now || Date.now();
  if (v.running && job?.mode === 'direct') statusItem.text = '$(sync~spin) DualCode · Chat';
  else if (v.running && wf) statusItem.text = `$(sync~spin) DualCode · ${PHASES[wf.phase] || 'Working'}` + (pk.length ? ` ${pk.filter(p => p.status === 'done').length}/${pk.length}` : '');
  else if (job && !job.finished && job.wake > now) statusItem.text = `$(clock) DualCode · resumes ${hhmm(job.wake)}`;
  else if (wf?.phase === 'blocked') statusItem.text = '$(warning) DualCode · Blocked';
  else statusItem.text = '$(hubot) DualCode';
  const lines = Object.entries(v.accounts || {}).map(([id, a]) => {
    const name = v.profiles?.find(p => p.account === id)?.label || id;
    const parts = (a.windows || []).map(w => `${w.label} ${Math.round(w.usedPercent ?? 0)}%`);
    return `**${name}**` + (parts.length ? ' · ' + parts.join(' · ') : ' · no usage data yet');
  });
  const md = new vscode.MarkdownString(lines.concat('Click to open DualCode').join('\n\n'));
  statusItem.tooltip = md;
}

// A finished, blocked or waiting task is easy to miss when the panel is hidden.
function notifyDone(cwd) {
  if (view?.visible || vscode.workspace.getConfiguration('dualcode').get('notifyWhenDone') === false) return;
  const job = engine.view(cwd).job;
  if (!job) return;
  const goal = clip(job.goal);
  let note;
  if (job.workflow?.phase === 'blocked') note = vscode.window.showWarningMessage('DualCode is blocked: ' + goal, 'Open');
  else if (job.finished) note = vscode.window.showInformationMessage('DualCode finished: ' + goal, 'Open');
  else if (job.wake) note = vscode.window.showInformationMessage('DualCode is waiting for plan capacity and resumes at ' + hhmm(job.wake), 'Open');
  else return;
  note.then(choice => { if (choice === 'Open') vscode.commands.executeCommand('dualcode.open'); });
}

function html(webview) {
  const uri = f => webview.asWebviewUri(vscode.Uri.file(path.join(ctx.extensionPath, 'media', f))).toString();
  const nonce = randomBytes(16).toString('base64');
  return fs.readFileSync(path.join(ctx.extensionPath, 'media', 'panel.html'), 'utf8')
    .replaceAll('{{CSP}}', webview.cspSource).replaceAll('{{NONCE}}', nonce)
    .replaceAll('{{STYLE}}', uri('panel.css')).replaceAll('{{SCRIPT}}', uri('panel.js'));
}

function signIn(profileId) {
  const p = settings().profiles.find(x => x.id === profileId);
  if (!p || p.cli === 'stdio' || !vscode.workspace.isTrusted) return;
  const bin = findCli(p.command);
  if (!bin) { vscode.window.showWarningMessage(CLI_INFO[p.cli].label + ' is not installed or not on PATH.'); return; }
  const args = p.cli === 'claude' ? ['auth', 'login', '--claudeai'] : p.cli === 'codex' ? ['login'] : [];
  const env = {};
  const name = CLI_INFO[p.cli].configEnv;
  if (name && p.configDir) env[name] = envFor(p)[name];
  vscode.window.createTerminal({ name: 'Sign in · ' + p.label, shellPath: bin, shellArgs: args, env }).show();
}

async function onMessage(m) {
  const cwd = root();
  switch (m?.type) {
    case 'ready': post('log', { entries: cwd ? engine.log(cwd) : [] }); pushState(); engine.refreshUsage(false).then(pushState); return;
    case 'refresh': await engine.refreshUsage(true); pushState(); return;
    case 'ready-usage': engine.refreshUsage(false).then(pushState); return;
    case 'run':
      if (!cwd || !vscode.workspace.isTrusted) return post('toast', { text: 'Open and trust a folder to run a task.' });
      return engine.launch(cwd, { type: 'run', prompt: m.prompt, mode: m.mode === 'direct' ? 'direct' : 'workflow', preference: String(m.preference || 'auto') });
    case 'resume': if (cwd) return engine.launch(cwd, { type: 'resume' }); return;
    case 'stop': engine.stop(); return;
    case 'close': if (cwd) await engine.close(cwd); return;
    case 'forget': if (cwd) await engine.forget(cwd); post('log', { entries: engine.log(cwd) }); pushState(); return;
    case 'signin': return signIn(m.profile);
    case 'settings': return vscode.commands.executeCommand('workbench.action.openSettings', '@ext:naderdweik.dualcode');
    case 'openFolder': return vscode.commands.executeCommand('vscode.openFolder');
    case 'openProgress': {
      const rel = settings().progressFile;
      if (cwd && rel) { try { await vscode.window.showTextDocument(vscode.Uri.file(path.join(cwd, rel))); } catch { post('toast', { text: 'No progress file yet. It appears once an orchestrated task starts.' }); } }
      return;
    }
    case 'openRules': {
      if (!cwd) return;
      const file = vscode.Uri.file(path.join(cwd, '.dualcode', 'RULES.md'));
      try { await vscode.workspace.fs.stat(file); } catch {
        await vscode.workspace.fs.writeFile(file, Buffer.from('# Project rules for DualCode\n\nAdd rules every model should follow in this project. They are appended to the built-in playbook and can never widen its boundaries.\n\n- \n'));
      }
      return vscode.window.showTextDocument(file);
    }
    case 'terminal': return vscode.window.createTerminal({ name: 'DualCode', cwd: cwd || undefined }).show();
  }
}

function activate(context) {
  ctx = context;
  engine = createEngine({
    store: scoped(context.workspaceState),
    global: scoped(context.globalState),
    run: runCli,
    probe: probeAccount,
    git: changedFiles,
    progress: writeProgress,
    rules: readProjectRules,
    config: settings,
    emit: (type, data) => {
      if (type === 'done') notifyDone(data.cwd);
      updateStatus();
      if (type === 'entry') { if (data.cwd === root()) post('entry', { entry: data.entry }); return; }
      if (type === 'entry-update') { if (data.cwd === root()) post('entry-update', { id: data.id, patch: data.patch }); return; }
      if (type === 'running') { if (data.cwd === root()) post('running', data); return; }
      if (type === 'probing') { post('probing', data); return; }
      pushState();
    }
  });

  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  statusItem.command = 'dualcode.open';
  statusItem.name = 'DualCode';
  statusItem.show();
  statusTimer = setInterval(updateStatus, 60000);
  updateStatus();

  context.subscriptions.push(
    statusItem,
    vscode.window.registerWebviewViewProvider('dualcode.panel', {
      resolveWebviewView(panel) {
        view = panel;
        panel.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))] };
        panel.webview.html = html(panel.webview);
        panel.webview.onDidReceiveMessage(m => onMessage(m).catch(err => post('toast', { text: String(err.message || err) })));
        panel.onDidChangeVisibility(() => { if (panel.visible) { pushState(); engine.refreshUsage(false).then(pushState); } });
        panel.onDidDispose(() => { if (view === panel) view = null; });
        clearInterval(pollTimer);
        // Keep reset countdowns and account numbers current while the panel is open.
        pollTimer = setInterval(() => { if (view?.visible) engine.refreshUsage(false).then(pushState); }, 60000);
        const cwd = root();
        if (cwd) engine.schedule(cwd);
      }
    }, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand('dualcode.open', () => vscode.commands.executeCommand('workbench.view.extension.dualcode')),
    vscode.commands.registerCommand('dualcode.resume', () => root() && engine.launch(root(), { type: 'resume' })),
    vscode.commands.registerCommand('dualcode.stop', () => engine.stop()),
    vscode.commands.registerCommand('dualcode.closeTask', () => root() && engine.close(root())),
    vscode.commands.registerCommand('dualcode.refreshUsage', () => engine.refreshUsage(true).then(pushState)),
    vscode.commands.registerCommand('dualcode.openProgress', () => onMessage({ type: 'openProgress' })),
    vscode.commands.registerCommand('dualcode.editRules', () => onMessage({ type: 'openRules' })),
    vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('dualcode')) { pushState(); engine.refreshUsage(false).then(pushState); } }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { post('log', { entries: root() ? engine.log(root()) : [] }); pushState(); }),
    vscode.workspace.onDidGrantWorkspaceTrust(pushState),
    { dispose: () => { clearInterval(pollTimer); clearInterval(statusTimer); } }
  );
  // A task waiting for capacity resumes even if the panel is never opened again.
  if (root()) engine.schedule(root());
}

function deactivate() { clearInterval(pollTimer); clearInterval(statusTimer); engine?.dispose(); }

module.exports = { activate, deactivate };
