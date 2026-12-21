const vscode = require('vscode');
const cp = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const LIMIT = /rate.?limit|usage.?limit|quota|limit reached|too many requests|try again (?:after|at)/i;
let view;
let task;
let store;

function cli(name) {
  const candidates = name === 'claude'
    ? [path.join(os.homedir(), '.local/bin/claude'), 'claude']
    : [path.join(os.homedir(), '.nvm/versions/node'), 'codex'];
  if (name === 'codex' && fs.existsSync(candidates[0])) {
    const versions = fs.readdirSync(candidates[0]).sort().reverse();
    for (const version of versions) {
      const binary = path.join(candidates[0], version, 'bin/codex');
      if (fs.existsSync(binary)) return binary;
    }
  }
  return fs.existsSync(candidates[0]) && name === 'claude' ? candidates[0] : candidates.at(-1);
}

function send(type, data = {}) { view?.webview.postMessage({ type, ...data }); }
function root() { return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath; }
function key(provider) { return `session:${root()}:${provider}`; }
function statsKey(provider) { return `stats:${root()}:${provider}`; }
function getStats(provider) {
  return store.stats[statsKey(provider)] || store.context.workspaceState.get(statsKey(provider), { runs: 0, commands: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, durationMs: 0, lastRun: null, sessionId: null });
}
function updateStats(provider, patch) {
  const next = { ...getStats(provider), ...patch };
  store.stats[statsKey(provider)] = next;
  store.context.workspaceState.update(statsKey(provider), next);
  send('stats', { stats: { claude: getStats('claude'), codex: getStats('codex'), [provider]: next } });
}
function sendStats() { send('stats', { stats: { claude: getStats('claude'), codex: getStats('codex') } }); }
function gitStatus(cwd) {
  const r = cp.spawnSync('git', ['status', '--porcelain', '-uall'], { cwd, encoding: 'utf8', timeout: 5000 });
  return r.status === 0 ? r.stdout : null;
}

function commandStatus(command, args) {
  return new Promise(resolve => {
    const p = cp.spawn(command, args, { timeout: 10000 });
    let output = '';
    p.stdout.on('data', chunk => { output += chunk; });
    p.stderr.on('data', chunk => { output += chunk; });
    p.on('error', () => resolve({ ok: false, text: 'CLI not found' }));
    p.on('close', code => resolve({ ok: code === 0, text: output.trim() }));
  });
}

function codexLimits() {
  return new Promise(resolve => {
    const child = cp.spawn(cli('codex'), ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let buffer = '';
    let done = false;
    const timer = setTimeout(() => finish(null), 8000);
    function finish(value) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill();
      resolve(value);
    }
    child.on('error', () => finish(null));
    child.on('close', () => finish(null));
    child.stdout.on('data', chunk => {
      buffer += chunk.toString();
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event.id === 0 && !event.error) {
          child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
          child.stdin.write(JSON.stringify({ id: 1, method: 'account/rateLimits/read' }) + '\n');
        }
        if (event.id === 1) finish(event.result?.rateLimits || null);
      }
    });
    child.stdin.write(JSON.stringify({ id: 0, method: 'initialize', params: { clientInfo: { name: 'dualcode_local', title: 'DualCode', version: '0.3.0' } } }) + '\n');
  });
}

async function refresh() {
  const [claude, codex, limits] = await Promise.all([
    commandStatus(cli('claude'), ['auth', 'status']),
    commandStatus(cli('codex'), ['login', 'status']),
    codexLimits()
  ]);
  let auth = {};
  try { auth = JSON.parse(claude.text); } catch {}
  send('status', {
    project: root() || 'Open a folder to begin',
    busy: task?.provider || null,
    claude: { connected: !!auth.loggedIn, detail: auth.loggedIn ? `${auth.authMethod || 'signed in'}${auth.loginExpiresAt ? ` · login ends ${new Date(auth.loginExpiresAt).toLocaleDateString()}` : ''}` : claude.text.slice(0, 100) },
    codex: { connected: codex.ok && /logged in/i.test(codex.text), detail: codex.text.slice(0, 100), limits },
    cooldown: store.cooldown,
    sessions: { claude: !!store.context.workspaceState.get(key('claude')), codex: !!store.context.workspaceState.get(key('codex')) }
  });
  sendStats();
}

function stream(provider, prompt, cwd) {
  return new Promise(resolve => {
    const session = store.context.workspaceState.get(key(provider));
    const args = provider === 'claude'
      ? ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', '--permission-prompts', 'none', ...(session ? ['--resume', session] : [])]
      : session
        ? ['exec', 'resume', '--json', session, prompt]
        : ['exec', '--json', '-C', cwd, '--sandbox', 'workspace-write', prompt];
    const child = cp.spawn(cli(provider), args, { cwd, env: process.env });
    child.stdin.end();
    task = { provider, child };
    send('running', { provider });
    let buffer = '';
    let errors = '';
    let sawLimit = false;
    let completed = false;
    let sawAssistantText = false;
    const commands = new Set();
    const started = Date.now();
    function commandStart(id, command) {
      if (!id || commands.has(id)) return;
      commands.add(id);
      send('command', { id: `${provider}:${id}`, provider, command: String(command || ''), status: 'running' });
      updateStats(provider, { commands: getStats(provider).commands + 1 });
    }
    function commandEnd(id, output, exitCode, failed) {
      if (!id || !commands.has(id)) return;
      send('command-update', { id: `${provider}:${id}`, output: String(output || ''), exitCode: exitCode ?? null, status: failed ? 'failed' : 'done' });
    }
    function handleLine(line) {
      if (!line.trim()) return;
      let event;
      try { event = JSON.parse(line); } catch { send('log', { text: line }); return; }
      if (provider === 'claude') {
        if (event.type === 'system' && event.session_id) {
          store.context.workspaceState.update(key(provider), event.session_id);
          updateStats(provider, { sessionId: event.session_id });
        }
        if (event.type === 'assistant') {
          for (const part of event.message?.content || []) {
            if (part.type === 'text') { sawAssistantText = true; send('log', { text: part.text + '\n' }); }
            if (part.type === 'tool_use' && part.name === 'Bash') commandStart(part.id, part.input?.command);
            else if (part.type === 'tool_use') send('tool', { text: `${part.name}: ${JSON.stringify(part.input).slice(0, 200)}` });
          }
        }
        if (event.type === 'user') {
          for (const part of event.message?.content || []) {
            if (part.type === 'tool_result' && commands.has(part.tool_use_id)) {
              const output = typeof part.content === 'string' ? part.content : (part.content || []).map(x => x.text || '').join('\n');
              commandEnd(part.tool_use_id, output, null, !!part.is_error);
            }
          }
        }
        if (event.type === 'result') {
          completed = !event.is_error && event.subtype === 'success';
          if (event.result && !sawAssistantText) send('result', { text: event.result });
          if (event.errors) errors += JSON.stringify(event.errors);
          const usage = event.usage || {};
          const old = getStats(provider);
          updateStats(provider, {
            runs: old.runs + 1,
            inputTokens: old.inputTokens + (usage.input_tokens || 0),
            outputTokens: old.outputTokens + (usage.output_tokens || 0),
            cacheReadTokens: old.cacheReadTokens + (usage.cache_read_input_tokens || 0),
            durationMs: old.durationMs + (event.duration_ms || Date.now() - started),
            lastRun: Date.now(),
            costUsd: (old.costUsd || 0) + (event.total_cost_usd || 0)
          });
        }
      } else {
        if (event.type === 'thread.started' && event.thread_id) {
          store.context.workspaceState.update(key(provider), event.thread_id);
          updateStats(provider, { sessionId: event.thread_id });
        }
        if (event.type === 'item.completed' && event.item?.type === 'agent_message') send('log', { text: event.item.text + '\n' });
        if (event.type === 'item.started' && event.item?.type === 'command_execution') commandStart(event.item.id, event.item.command);
        if (event.type === 'item.completed' && event.item?.type === 'command_execution') {
          commandStart(event.item.id, event.item.command);
          commandEnd(event.item.id, event.item.aggregated_output || event.item.output, event.item.exit_code, event.item.status !== 'completed' || event.item.exit_code !== 0);
        }
        if (event.type === 'turn.completed') {
          completed = true;
          const usage = event.usage || {};
          const old = getStats(provider);
          updateStats(provider, {
            runs: old.runs + 1,
            inputTokens: old.inputTokens + (usage.input_tokens || 0),
            outputTokens: old.outputTokens + (usage.output_tokens || 0),
            cacheReadTokens: old.cacheReadTokens + (usage.cached_input_tokens || 0),
            durationMs: old.durationMs + Date.now() - started,
            lastRun: Date.now()
          });
        }
        if (event.type === 'turn.failed' || event.type === 'error') errors += JSON.stringify(event);
      }
      if (LIMIT.test(line) && (event.type === 'error' || event.type === 'turn.failed' || event.type === 'result' || event.type === 'rate_limit_event')) sawLimit = true;
    }
    child.stdout.on('data', chunk => {
      buffer += chunk.toString();
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) { handleLine(buffer.slice(0, index)); buffer = buffer.slice(index + 1); }
    });
    child.stderr.on('data', chunk => { const s = chunk.toString(); errors += s; send('tool', { text: s.trim() }); });
    child.on('error', e => { errors += e.message; });
    child.on('close', code => {
      if (buffer.trim()) handleLine(buffer);
      task = null;
      resolve({ ok: code === 0 && completed, limit: sawLimit || LIMIT.test(errors), error: errors.slice(-1000), code });
    });
  });
}

async function run(prompt, preference) {
  const cwd = root();
  if (!cwd) { send('notice', { text: 'Open a project folder first.' }); return; }
  if (task) { send('notice', { text: 'A task is already running.' }); return; }
  const order = preference === 'auto' ? ['claude', 'codex'] : [preference];
  for (const provider of order) {
    if (store.cooldown[provider] > Date.now()) continue;
    const before = gitStatus(cwd);
    send('log', { text: `\n▶ ${provider.toUpperCase()}\n` });
    const result = await stream(provider, prompt, cwd);
    if (result.ok) { send('done', { text: `${provider} finished.` }); await refresh(); return; }
    if (result.limit) {
      store.cooldown[provider] = Date.now() + 30 * 60 * 1000;
      if (preference === 'auto' && provider === 'claude' && before === '' && gitStatus(cwd) === '') {
        send('notice', { text: 'Claude reached a limit. Trying Codex.' });
        continue;
      }
      send('done', { text: `${provider} reached a limit. Check the worktree before retrying.` });
    } else send('done', { text: `${provider} stopped (${result.code ?? 'error'}). ${result.error}` });
    await refresh();
    return;
  }
  send('done', { text: 'Both providers are cooling down.' });
}

function activate(context) {
  store = { context, cooldown: { claude: 0, codex: 0 }, stats: {} };
  context.subscriptions.push(vscode.window.registerWebviewViewProvider('dualcode.panel', {
    resolveWebviewView(panel) {
      view = panel;
      panel.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))] };
      const nonce = Math.random().toString(36).slice(2);
      const script = panel.webview.asWebviewUri(vscode.Uri.file(path.join(context.extensionPath, 'media/panel.js')));
      const style = panel.webview.asWebviewUri(vscode.Uri.file(path.join(context.extensionPath, 'media/panel.css')));
      panel.webview.html = fs.readFileSync(path.join(context.extensionPath, 'media/panel.html'), 'utf8')
        .replaceAll('{{CSP}}', panel.webview.cspSource)
        .replaceAll('{{NONCE}}', nonce)
        .replaceAll('{{STYLE}}', style.toString())
        .replaceAll('{{SCRIPT}}', script.toString());
      panel.webview.onDidReceiveMessage(async message => {
        if (message.type === 'refresh') await refresh();
        if (message.type === 'run' && typeof message.prompt === 'string' && message.prompt.trim() && ['auto', 'claude', 'codex'].includes(message.provider)) run(message.prompt.trim(), message.provider);
        if (message.type === 'stop' && task) { task.child.kill('SIGTERM'); send('notice', { text: 'Stopping task…' }); }
        if (message.type === 'login' && ['claude', 'codex'].includes(message.provider)) {
          const terminal = vscode.window.createTerminal(`Sign in to ${message.provider}`);
          terminal.show();
          terminal.sendText(message.provider === 'claude' ? `${cli('claude')} auth login --claudeai` : `${cli('codex')} login`);
        }
        if (message.type === 'openFolder') vscode.commands.executeCommand('vscode.openFolder');
        if (message.type === 'openTerminal') {
          const terminal = vscode.window.createTerminal({ name: 'DualCode Terminal', cwd: root() });
          terminal.show();
        }
      });
      refresh();
    }
  }));
  context.subscriptions.push(vscode.commands.registerCommand('dualcode.open', () => vscode.commands.executeCommand('workbench.view.extension.dualcode')));
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => refresh()));
  if (!context.globalState.get('firstOpenComplete')) {
    context.globalState.update('firstOpenComplete', true);
    setTimeout(() => vscode.commands.executeCommand('workbench.view.extension.dualcode'), 1200);
  }
}

function deactivate() { if (task) task.child.kill('SIGTERM'); }
module.exports = { activate, deactivate };
