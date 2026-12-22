'use strict';

// VS Code glue: settings, storage, the webview and commands. All orchestration lives in src/engine.js.

const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { profiles, roleChains, roleEfforts, findCli, envFor, CLI_INFO, defaultList, expandHome } = require('./src/profiles');
const { probeAccount } = require('./src/usage');
const { runCli } = require('./src/runner');
const { createEngine } = require('./src/engine');
const { catalog } = require('./src/models');
const cp = require('node:child_process');
const { changedFiles, snapshotTree, undoFiles, writeProgress, readProjectRules } = require('./src/continuity');

let features = [], featureHandlers = {};
let view = null, engine = null, ctx = null, pollTimer = null, statusItem = null, statusTimer = null, pendingPrefill = '', viewReady = false;
// Runs a read-only CLI command and resolves with stdout (used for `codex debug models`).
const runText = (bin, args, { timeout, env }) => new Promise((resolve, reject) => cp.execFile(bin, args, { timeout, env, maxBuffer: 32 << 20, windowsHide: true }, (err, out) => (err ? reject(err) : resolve(String(out)))));
const root = () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
const { mergeProfiles, validateList, cleanRoles, hasRoles, cleanCustom, addAccount, removeSubscription } = require('./src/teamedit');
const { cleanCustomRoles } = require('./src/roles');
const { cleanPlaybook } = require('./src/playbook');
const post = (type, data = {}) => view?.webview.postMessage({ type, ...data });
const PHASES = { plan: 'Plan', work: 'Build', review: 'Review', final: 'Final' };
const hhmm = t => { const d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
const clip = s => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > 80 ? s.slice(0, 79) + '…' : s; };

function settings() {
  const c = vscode.workspace.getConfiguration('dualcode');
  const problems = [];
  const allowed = (c.get('claudeAllowedTools') || []).filter(t => typeof t === 'string' && t.trim());
  const customRoles = cleanCustomRoles(c.get('customRoles'), problems);
  const list = profiles(c.get('profiles'), problems).map(p => (p.cli === 'claude' && !p.allowedTools.length ? { ...p, allowedTools: allowed } : p));
  return {
    profiles: list, problems,
    mcpServers: c.get('mcpServers'), mcpForRoles: c.get('mcpForRoles'),
    customRoles, playbook: cleanPlaybook(c.get('playbook'), problems),
    chains: roleChains(list, c.get('roles') || {}, customRoles),
    efforts: roleEfforts(c.get('roles') || {}, customRoles),
    eco: c.get('eco') || 'balanced',
    guard: c.get('guard') !== false,
    reviewBeforeApply: !!c.get('reviewBeforeApply'),
    chatRole: c.get('chatRole') || 'supervisor',
    reserveAbove: c.get('reserveLeadCapacityAbove') ?? 80,
    strictRoles: !!c.get('strictRoles'),
    maxParallel: Math.max(1, Math.min(4, c.get('maxParallel') ?? 3)),
    isolateParallel: c.get('isolateParallel') !== false,
    approvePlan: !!c.get('approvePlan'),
    autoResume: c.get('autoResume') !== false,
    eco: c.get('eco') || 'balanced',
    runChecks: vscode.workspace.isTrusted && c.get('runChecks') !== false,
    mcpForRoles: c.get('mcpForRoles'),
    rolloverTokens: c.get('rolloverTokens') || 0,
    eco: ['max', 'balanced', 'eco'].includes(c.get('eco')) ? c.get('eco') : 'balanced',
    extraRules: c.get('rules') || '',
    useProjectRules: c.get('useProjectRules') !== false,
    progressFile: c.get('progressFile') ?? '.dualcode/PROGRESS.md',
    idleMs: (c.get('idleTimeoutMinutes') ?? 20) * 60000,
    packetBudget: 9000,
    handoffBudget: 6000,
    limitCooldownMs: 15 * 60000,
    maxAttempts: 3,
    usageRefreshMs: (c.get('usageRefreshMinutes') ?? 1) * 60000
  };
}

function scoped(memento) {
  return { get: (k, d) => memento.get(k, d), update: (k, v) => memento.update(k, v) };
}

// The file open in the editor, workspace-relative, for the quick actions in the empty state.
function activeFile() {
  const uri = vscode.window.activeTextEditor?.document?.uri, cwd = root();
  return uri?.scheme === 'file' && cwd && uri.fsPath.startsWith(cwd + path.sep) ? path.relative(cwd, uri.fsPath).split(path.sep).join('/') : '';
}

// What a feature module gets: the engine, the panel and VS Code.
function featureCtx() {
  return { engine, post, pushState, root, vscode, context: ctx, settings, run: runCli, prefill, notify: msg => vscode.window.showInformationMessage(msg) };
}

function pushState() {
  updateStatus();
  if (!view) return;
  const v = engine.view(root()), cfg = settings();
  const dirs = Object.fromEntries(cfg.profiles.map(p => [p.id, p.configDir]));
  const clis = Object.entries(CLI_INFO).filter(([id]) => id !== 'stdio').map(([id, i]) => ({ id, label: i.label, installed: id === 'lmstudio' || !!findCli(i.bin || id), multi: !!i.configEnv, local: !!i.local }));
  post('state', { state: { ...v, profiles: (v.profiles || []).map(p => ({ ...p, configDir: dirs[p.id] || '' })), clis, trusted: vscode.workspace.isTrusted, folder: root() ? path.basename(root()) : '', activeFile: activeFile() } });
}

// Status bar: what DualCode is doing right now, with plan usage in the tooltip.
const md = s => String(s).replace(/[\\`*_{}\[\]()#+\-.!|<>]/g, '\\$&');
const pct = u => (u == null || !Number.isFinite(Number(u)) ? 'n/a' : Math.round(Number(u)) + '%');

// Pure: the status bar text and markdown tooltip for an engine view.
function statusText(v) {
  const job = v.job, wf = job?.workflow, pk = wf?.packages || [], now = v.now || Date.now();
  let text;
  if (v.running && job?.mode === 'direct') text = '$(sync~spin) DualCode · Chat';
  else if (v.running && wf) text = `$(sync~spin) DualCode · ${PHASES[wf.phase] || 'Working'}` + (pk.length ? ` ${pk.filter(p => p.status === 'done').length}/${pk.length}` : '');
  else if (job && !job.finished && job.wake > now) text = `$(clock) DualCode · resumes ${hhmm(job.wake)}`;
  else if (wf?.phase === 'approve') text = '$(checklist) DualCode · Plan ready';
  else if (job && !job.finished && job.status === 'Waiting for your review') text = '$(eye) DualCode · Waiting for your review';
  else if (wf?.phase === 'blocked') text = '$(warning) DualCode · Blocked';
  else text = '$(hubot) DualCode';
  const lines = Object.entries(v.accounts || {}).map(([id, a]) => {
    const name = v.profiles?.find(p => p.account === id)?.label || id;
    const parts = (a.windows || []).map(w => `${md(w.label)} ${pct(w.usedPercent)}`);
    return `**${md(name)}**` + (parts.length ? ' · ' + parts.join(' · ') : ' · no usage data yet');
  });
  return { text, tooltip: lines.concat('Click to open DualCode').join('\n\n') };
}

let flash = null; // { text, until }: the status bar shows "Done" once when a task finishes verified
function updateStatus() {
  if (!statusItem || !engine) return;
  const s = statusText(engine.view(root()));
  if (flash && Date.now() < flash.until) s.text = flash.text; else flash = null;
  statusItem.text = s.text;
  statusItem.tooltip = new vscode.MarkdownString(s.tooltip);
}

// Pure: the notice for a job that needs attention, or null when there is none. `facts` (optional) adds the summary of a finished task.
function notifyText(job, facts) {
  if (!job) return null;
  const goal = clip(job.goal);
  if (job.workflow?.phase === 'blocked') return { level: 'warning', text: 'DualCode is blocked: ' + goal };
  if (job.finished) return { level: 'info', text: 'DualCode finished: ' + goal + doneSummary(facts) };
  if (job.workflow?.phase === 'approve') return { level: 'info', text: 'DualCode has a plan ready for your approval: ' + goal };
  if (job.wake) return { level: 'info', text: 'DualCode is waiting for plan capacity and resumes at ' + hhmm(job.wake) };
  return null;
}

// " · 4 packages verified · 5 files · 4 min" from the task's history record.
function doneSummary(f) {
  if (!f) return '';
  const parts = [];
  if (f.packages) parts.push(f.packages + ' package' + (f.packages === 1 ? '' : 's') + ' verified');
  if (f.files) parts.push(f.files + ' file' + (f.files === 1 ? '' : 's'));
  if (f.ms >= 1000) parts.push(f.ms < 60000 ? Math.round(f.ms / 1000) + ' s' : Math.round(f.ms / 60000) + ' min');
  return parts.length ? ' · ' + parts.join(' · ') : '';
}
function doneFacts(cwd) {
  const h = engine.history(cwd)[0], job = engine.view(cwd).job;
  if (!h || h.outcome !== 'done') return null;
  return { packages: (job?.workflow?.packages || []).filter(p => p.status === 'done').length, files: h.files?.length || 0, ms: h.cost?.durationMs || h.endedAt - h.startedAt };
}

function notifyJob(job, facts) {
  const n = notifyText(job, facts);
  if (!n) return;
  const show = n.level === 'warning' ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
  Promise.resolve(show(n.text, 'Open')).then(choice => { if (choice === 'Open') vscode.commands.executeCommand('dualcode.open'); });
}

// A finished, blocked or waiting task is easy to miss when the panel is hidden.
function notifyDone(cwd) {
  const facts = doneFacts(cwd);
  if (facts && !engine.view(cwd).job?.workflow?.phase?.startsWith('block')) { flash = { text: '$(check) Done · ' + (facts.ms >= 60000 ? Math.round(facts.ms / 60000) + ' min' : Math.max(1, Math.round(facts.ms / 1000)) + ' s'), until: Date.now() + 6000 }; updateStatus(); setTimeout(updateStatus, 6100); }
  if (view?.visible || vscode.workspace.getConfiguration('dualcode').get('notifyWhenDone') === false) return;
  notifyJob(engine.view(cwd).job, facts);
}

// Panel feature scripts and styles: every file in media/features, loaded in name order.
function featureFiles(ext) {
  try { return fs.readdirSync(path.join(ctx.extensionPath, 'media', 'features')).filter(f => f.endsWith(ext)).sort().map(f => 'features/' + f); } catch { return []; }
}

function html(webview) {
  const uri = f => webview.asWebviewUri(vscode.Uri.file(path.join(ctx.extensionPath, 'media', f))).toString();
  const nonce = randomBytes(16).toString('base64');
  return fs.readFileSync(path.join(ctx.extensionPath, 'media', 'panel.html'), 'utf8')
    .replaceAll('{{CSP}}', webview.cspSource).replaceAll('{{NONCE}}', nonce)
    .replaceAll('{{FEATURES}}', ['dc.js', ...featureFiles('.js')].map(f => '<script nonce="' + nonce + '" src="' + uri(f) + '"></script>').join(''))
    .replaceAll('{{FEATURE_STYLES}}', featureFiles('.css').map(f => '<link rel="stylesheet" href="' + uri(f) + '">').join(''))
    .replaceAll('{{TEAM}}', uri('team.js')).replaceAll('{{STYLE}}', uri('panel.css')).replaceAll('{{SCRIPT}}', uri('panel.js'));
}

// Opens the panel and puts text in the task box; kept until the webview is ready if it is not up yet.
async function prefill(text) {
  await vscode.commands.executeCommand('workbench.view.extension.dualcode');
  if (view && viewReady) post('prefill', { text }); else pendingPrefill = text;
}

function askSelection() {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;
  const doc = editor.document, sel = editor.selection;
  const rel = vscode.workspace.asRelativePath(doc.uri, false);
  const a = sel.start.line + 1;
  let b = sel.end.line + 1;
  if (sel.end.character === 0 && b > a) b -= 1;
  const raw = doc.getText(sel);
  const code = raw.slice(0, 8000) + (raw.length > 8000 ? '\n…' : '');
  return prefill('In `' + rel + (a === b ? ':' + a : ':' + a + '-' + b) + '`:\n\n```' + doc.languageId + '\n' + code + '\n```\n\n');
}

async function addFile(uri, all) {
  const items = await require('./src/features/dropfiles').addFiles(vscode, uri, all);
  if (!items.length) return;
  await vscode.commands.executeCommand('workbench.view.extension.dualcode');
  if (view && viewReady) post('drop:insert', { items }); else pendingPrefill = items.map(i => i.token).join(' ') + ' ';
}

function signIn(profileId) {
  const p = settings().profiles.find(x => x.id === profileId);
  if (!p || p.cli === 'stdio' || !vscode.workspace.isTrusted) return;
  const bin = findCli(p.command);
  if (!bin) { vscode.window.showWarningMessage(CLI_INFO[p.cli].label + ' is not installed or not on PATH.'); return; }
  const args = { claude: ['auth', 'login', '--claudeai'], codex: ['login'], cursor: ['login'], opencode: ['auth', 'login'] }[p.cli] || [];
  const env = {};
  const name = CLI_INFO[p.cli].configEnv;
  if (name && p.configDir) env[name] = envFor(p)[name];
  vscode.window.createTerminal({ name: 'Sign in · ' + p.label, shellPath: bin, shellArgs: args, env }).show();
}

function install(profileId) {
  const p = settings().profiles.find(x => x.id === profileId);
  if (!p || !CLI_INFO[p.cli].install) return;
  const term = vscode.window.createTerminal({ name: 'Install · ' + CLI_INFO[p.cli].label });
  term.show();
  term.sendText(CLI_INFO[p.cli].install, false); // The user reads it and presses Enter.
}

// A feature (background runs) may take a task before the editor's own engine starts it.
async function launchTask(cwd, msg) {
  for (const f of features) if (f.intercept && await f.intercept(cwd, msg, featureCtx())) return;
  return engine.launch(cwd, msg);
}

async function onMessage(m) {
  const cwd = root();
  if (featureHandlers[m?.type]) return featureHandlers[m.type](m, featureCtx());
  switch (m?.type) {
    case 'ready': viewReady = true;
      post('log', { entries: cwd ? engine.log(cwd) : [] }); pushState(); engine.refreshUsage(false).then(pushState);
      if (pendingPrefill) { post('prefill', { text: pendingPrefill }); pendingPrefill = ''; }
      return;
    case 'refresh': await engine.refreshUsage(true); pushState(); return;
    case 'ready-usage': engine.refreshUsage(false).then(pushState); return;
    case 'run':
      if (!cwd || !vscode.workspace.isTrusted) return post('toast', { text: 'Open and trust a folder to run a task.' });
      return launchTask(cwd, { type: 'run', prompt: m.prompt, mode: m.mode === 'direct' ? 'direct' : 'workflow', preference: String(m.preference || 'auto') });
    case 'resume': if (cwd) return launchTask(cwd, { type: 'resume' }); return;
    case 'approve': if (cwd) return engine.approve(cwd, Array.isArray(m.packages) ? m.packages : undefined); return;
    case 'revise': if (cwd) return engine.revise(cwd, String(m.text || '')); return;
    case 'stop': engine.stop(); return;
    case 'close': if (cwd) await engine.close(cwd); return;
    case 'forget': if (cwd) await engine.forget(cwd); post('log', { entries: engine.log(cwd) }); pushState(); return;
    case 'history': if (cwd) post('history', { items: engine.history(cwd) }); return;
    case 'forgetHistory': {
      if (!cwd) return;
      if (await vscode.window.showWarningMessage('Clear the task history for this folder? The tasks and their files are not touched.', { modal: true }, 'Clear') === 'Clear') await engine.forgetHistory(cwd);
      return;
    }
    case 'signin': return signIn(m.profile);
    case 'install': return install(m.profile);
    case 'walkthrough': return vscode.commands.executeCommand('dualcode.walkthrough');
    case 'setRoles': {
      const c = vscode.workspace.getConfiguration('dualcode');
      await c.update('roles', cleanRoles(m.roles, settings().profiles), vscode.ConfigurationTarget.Global);
      pushState(); return;
    }
    case 'saveCustomRoles': {
      const c = vscode.workspace.getConfiguration('dualcode');
      await c.update('customRoles', cleanCustom(m.roles, settings().profiles), vscode.ConfigurationTarget.Global);
      post('saved', { ok: true });
      pushState(); return;
    }
    case 'savePlaybook': {
      const c = vscode.workspace.getConfiguration('dualcode');
      // Resetting writes nothing, so the setting falls back to the shipped default.
      if (!m.reset && !Array.isArray(m.rules)) return;
      await c.update('playbook', m.reset ? undefined : cleanPlaybook(m.rules), vscode.ConfigurationTarget.Global);
      pushState(); return;
    }
    case 'addAccount': {
      const cli = String(m.cli || ''), info = CLI_INFO[cli];
      if (!info) return;
      if (!vscode.workspace.isTrusted) { post('toast', { text: 'Trust this folder to add a provider.' }); return; }
      const c = vscode.workspace.getConfiguration('dualcode');
      const r = addAccount({ raw: c.get('profiles'), roles: c.get('roles'), customRoles: c.get('customRoles'), cli, label: m.label, command: m.command, args: m.args });
      if (!r) return;
      if (r.error) { post('toast', { text: r.error }); return; }
      if (r.added === 'account' && !findCli(info.bin || cli)) { vscode.window.showWarningMessage(info.label + ' is not installed or not on PATH.'); return; }
      const problems = validateList(r.list);
      if (problems.length) { post('toast', { text: problems[0] }); return; }
      await c.update('profiles', r.list, vscode.ConfigurationTarget.Global);
      if (r.roles) await c.update('roles', cleanRoles(r.roles, r.list), vscode.ConfigurationTarget.Global);
      if (r.customRoles) await c.update('customRoles', cleanCustom(r.customRoles, r.list), vscode.ConfigurationTarget.Global);
      post('added', { cli, id: r.first });
      pushState();
      if (r.added === 'account') { post('toast', { text: 'Sign in with your other ' + info.label + ' account in the terminal.' }); signIn(r.first); }
      else post('toast', { text: (m.label || info.label) + ' added. Its card on this tab shows if it needs installing or a sign-in.' });
      return;
    }
    case 'removeAccount': {
      const c = vscode.workspace.getConfiguration('dualcode');
      const { list, gone } = removeSubscription(c.get('profiles'), String(m.account || ''));
      if (!gone.length) return;
      const ok = await vscode.window.showWarningMessage('Remove this account from DualCode?', { modal: true, detail: gone.map(p => p.label || p.id).join(', ') + ' will leave every role.' + (gone[0].configDir ? ' The sign-in folder ' + gone[0].configDir + ' is not deleted.' : ' Your CLI sign-in is not touched.') }, 'Remove');
      if (ok !== 'Remove') return;
      if (validateList(list).length) { post('toast', { text: 'Keep at least one model on.' }); return; }
      await c.update('profiles', list, vscode.ConfigurationTarget.Global);
      const chains = c.get('roles');
      if (hasRoles(chains)) await c.update('roles', cleanRoles(chains, list), vscode.ConfigurationTarget.Global);
      const cr = c.get('customRoles');
      if (Array.isArray(cr) && cr.length) await c.update('customRoles', cleanCustom(cr, list), vscode.ConfigurationTarget.Global);
      pushState();
      return;
    }
    case 'saveProfiles': case 'removeProfile': {
      const c = vscode.workspace.getConfiguration('dualcode');
      const raw = c.get('profiles');
      const current = Array.isArray(raw) && raw.length ? raw : defaultList(findCli);
      let incoming = m.profiles, roles = m.roles && typeof m.roles === 'object' ? m.roles : undefined;
      const sent = !!roles;
      if (m.type === 'removeProfile') {
        const gone = current.find(p => p?.id === m.id);
        if (!gone) return;
        const ok = await vscode.window.showWarningMessage('Remove “' + (gone.label || gone.id) + '” from DualCode?', { modal: true, detail: 'It leaves every role chain. Your CLI sign-in is not touched.' }, 'Remove');
        if (ok !== 'Remove') return;
        incoming = current.filter(p => p?.id !== m.id);
        const chains = c.get('roles');
        if (chains && typeof chains === 'object') roles = chains;
      }
      const list = mergeProfiles(raw, incoming);
      const problems = validateList(list);
      if (problems.length) { post('toast', { text: problems[0] }); vscode.window.showWarningMessage('DualCode: ' + problems.join(' ')); pushState(); return; }
      await c.update('profiles', list, vscode.ConfigurationTarget.Global);
      const clean = roles ? cleanRoles(roles, list) : null;
      if (clean && (sent || hasRoles(clean))) await c.update('roles', clean, vscode.ConfigurationTarget.Global);
      const cr = Array.isArray(m.customRoles) ? m.customRoles : c.get('customRoles');
      if (Array.isArray(m.customRoles) || (Array.isArray(cr) && cr.length)) await c.update('customRoles', cleanCustom(cr, list), vscode.ConfigurationTarget.Global);
      post('saved', { ok: true });
      pushState(); return;
    }
    case 'models': {
      const cli = String(m.cli || ''), info = CLI_INFO[cli];
      if (!info) return;
      const dir = typeof m.configDir === 'string' ? expandHome(m.configDir) : '';
      const env = envFor({ cli, env: {}, configDir: dir });
      const send = () => catalog(cli, { run: runText, configDir: dir, store: scoped(ctx.globalState), bin: findCli(info.bin || cli) || cli, env, onUpdate: send }).then(c => post('models', { cli, configDir: m.configDir || '', catalog: c }), () => post('models', { cli, configDir: m.configDir || '', catalog: null }));
      return send();
    }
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
    case 'openChange': {
      const file = cwd && typeof m.path === 'string' && m.path && !path.isAbsolute(m.path) ? path.resolve(cwd, m.path) : '';
      if (!file || !file.startsWith(path.resolve(cwd) + path.sep)) return;
      const uri = vscode.Uri.file(file);
      const gone = m.status === 'deleted' || !fs.existsSync(file);
      if (m.status === 'added' && !gone) return vscode.commands.executeCommand('vscode.open', uri); // nothing to diff against
      try { await vscode.commands.executeCommand('git.openChange', uri); } catch { if (!gone) await vscode.commands.executeCommand('vscode.open', uri); }
      return;
    }
    case 'undo': {
      if (!cwd) return;
      const n = engine.view(cwd).undo;
      if (!n.available) return;
      if (await vscode.window.showWarningMessage('Undo the last task? DualCode restores ' + n.count + ' changed files to how they were before it started.', { modal: true }, 'Undo') === 'Undo') await engine.undo(cwd);
      return;
    }
    case 'openScm': return vscode.commands.executeCommand('workbench.view.scm');
    case 'terminal': return vscode.window.createTerminal({ name: 'DualCode', cwd: cwd || undefined }).show();
  }
}

function activate(context) {
  ctx = context;
  const { loadFeatures, wire } = require('./src/features');
  const { createHooks } = require('./src/hooks');
  const hooks = createHooks();
  features = loadFeatures();
  featureHandlers = wire(features, hooks);
  engine = createEngine({
    hooks,
    store: scoped(context.workspaceState),
    global: scoped(context.globalState),
    run: runCli,
    probe: probeAccount,
    git: changedFiles,
    snapshot: (cwd, o) => snapshotTree(cwd, 8000, 2000, o?.extra), undoFiles,
    progress: writeProgress,
    rules: readProjectRules,
    config: settings,
    emit: (type, data) => {
      if (type === 'done') notifyDone(data.cwd);
      updateStatus();
      if (type === 'entry') { if (data.cwd === root()) post('entry', { entry: data.entry }); return; }
      if (type === 'entry-update') { if (data.cwd === root()) post('entry-update', { id: data.id, patch: data.patch }); return; }
      if (type === 'stream') { if (data.cwd === root()) post('stream', { index: data.index, phase: data.phase, profile: data.profile, text: data.text }); return; }
      if (type === 'running') { if (data.cwd === root()) post('running', data); return; }
      if (type === 'history') { if (data.cwd === root() && view?.visible) post('history', { items: engine.history(data.cwd) }); pushState(); return; }
      if (type === 'probing') { post('probing', data); return; }
      pushState();
    }
  });

  for (const f of features) if (f.activate) { try { f.activate(featureCtx()); } catch (e) { console.error('[dualcode feature ' + f.id + ']', e); } }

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
        view = panel; viewReady = false;
        panel.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))] };
        panel.webview.html = html(panel.webview);
        panel.webview.onDidReceiveMessage(m => onMessage(m).catch(err => post('toast', { text: String(err.message || err) })));
        panel.onDidChangeVisibility(() => { if (panel.visible) { pushState(); engine.refreshUsage(false).then(pushState); } });
        panel.onDidDispose(() => { if (view === panel) { view = null; viewReady = false; } });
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
    vscode.commands.registerCommand('dualcode.askSelection', askSelection),
    vscode.commands.registerCommand('dualcode.addFile', addFile),
    vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('dualcode')) { pushState(); engine.refreshUsage(false).then(pushState); } }),
    vscode.window.onDidChangeActiveTextEditor(pushState),
    vscode.commands.registerCommand('dualcode.walkthrough', () => vscode.commands.executeCommand('workbench.action.openWalkthrough', 'naderdweik.dualcode#dualcode.start', false)),
    vscode.workspace.onDidChangeWorkspaceFolders(() => { post('log', { entries: root() ? engine.log(root()) : [] }); pushState(); }),
    vscode.workspace.onDidGrantWorkspaceTrust(pushState),
    { dispose: () => { clearInterval(pollTimer); clearInterval(statusTimer); } }
  );
  // A task waiting for capacity resumes even if the panel is never opened again.
  if (root()) engine.schedule(root());
  // The walkthrough opens once, on the first activation after install.
  if (!context.globalState.get('walkthroughShown')) {
    context.globalState.update('walkthroughShown', true);
    vscode.commands.executeCommand('workbench.action.openWalkthrough', 'naderdweik.dualcode#dualcode.start', false);
  }
}

function deactivate() { clearInterval(pollTimer); clearInterval(statusTimer); engine?.dispose(); }

module.exports = { activate, deactivate, _statusText: statusText, _notifyText: notifyText, _notifyJob: notifyJob, _doneSummary: doneSummary };
