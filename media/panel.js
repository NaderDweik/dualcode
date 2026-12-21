const vscode = acquireVsCodeApi();
const $ = id => document.getElementById(id);
const state = vscode.getState() || { messages: [] };
state.commands ||= [];
let running = false;
let stats = { claude: {}, codex: {} };
let codexLimits = null;

function selectTab(name) {
  for (const tab of ['chat', 'terminal', 'stats']) {
    const active = tab === name;
    $(`tab-${tab}`).classList.toggle('active', active);
    $(`tab-${tab}`).setAttribute('aria-selected', String(active));
    $(`${tab}-pane`).classList.toggle('active', active);
    $(`${tab}-pane`).hidden = !active;
  }
  state.tab = name;
  vscode.setState(state);
}

document.querySelectorAll('[data-tab]').forEach(button => button.addEventListener('click', () => selectTab(button.dataset.tab)));
document.querySelector('.tabs').addEventListener('keydown', event => {
  const names = ['chat', 'terminal', 'stats'];
  const current = names.indexOf(state.tab || 'chat');
  let next = current;
  if (event.key === 'ArrowRight') next = (current + 1) % names.length;
  if (event.key === 'ArrowLeft') next = (current + names.length - 1) % names.length;
  if (event.key === 'Home') next = 0;
  if (event.key === 'End') next = names.length - 1;
  if (next !== current) { event.preventDefault(); selectTab(names[next]); $(`tab-${names[next]}`).focus(); }
});
selectTab(['chat', 'terminal', 'stats'].includes(state.tab) ? state.tab : 'chat');

function renderCommand(item) {
  const card = document.createElement('details');
  card.className = 'command-card';
  card.dataset.id = item.id;
  const summary = document.createElement('summary');
  const provider = document.createElement('span');
  provider.className = `command-provider ${item.provider}`;
  provider.textContent = item.provider === 'claude' ? '✳ CLAUDE' : '◈ CODEX';
  const command = document.createElement('code');
  command.textContent = item.command || '(command unavailable)';
  const status = document.createElement('span');
  status.className = `command-status ${item.status}`;
  status.textContent = item.status === 'running' ? 'RUNNING' : item.status === 'failed' ? 'FAILED' : 'DONE';
  summary.append(provider, command, status);
  const output = document.createElement('pre');
  output.textContent = item.output || (item.status === 'running' ? 'Waiting for output…' : 'No output');
  const meta = document.createElement('div');
  meta.className = 'command-meta';
  meta.textContent = item.exitCode == null ? item.status : `Exit code ${item.exitCode}`;
  card.append(summary, output, meta);
  $('terminal-list').append(card);
  return card;
}

function updateCommand(item) {
  const index = state.commands.findIndex(x => x.id === item.id);
  if (index < 0) state.commands.push(item);
  else state.commands[index] = { ...state.commands[index], ...item };
  const current = state.commands[index < 0 ? state.commands.length - 1 : index];
  const old = [...$('terminal-list').children].find(x => x.dataset.id === item.id);
  const open = old?.open;
  const next = old?.nextSibling;
  if (old) old.remove();
  const card = renderCommand(current);
  if (next) $('terminal-list').insertBefore(card, next);
  card.open = open ?? current.status === 'running';
  $('terminal-empty').hidden = state.commands.length > 0;
  $('command-count').textContent = String(state.commands.length);
  vscode.setState(state);
}

for (const command of state.commands) renderCommand(command);
$('terminal-empty').hidden = state.commands.length > 0;
$('command-count').textContent = String(state.commands.length);

function statCell(label, value) {
  const cell = document.createElement('div');
  cell.className = 'stat-cell';
  const number = document.createElement('strong');
  number.textContent = value;
  const caption = document.createElement('span');
  caption.textContent = label;
  cell.append(number, caption);
  return cell;
}

function renderStats() {
  const list = $('stats-list');
  list.replaceChildren();
  for (const provider of ['claude', 'codex']) {
    const data = stats[provider] || {};
    const card = document.createElement('article');
    card.className = `stats-card ${provider}`;
    const title = document.createElement('div');
    title.className = 'stats-title';
    title.textContent = provider === 'claude' ? '✳ Claude Code' : '◈ Codex';
    const subtitle = document.createElement('small');
    subtitle.textContent = data.sessionId ? `Session ${data.sessionId.slice(0, 8)}…` : 'No session recorded yet';
    const grid = document.createElement('div');
    grid.className = 'stats-grid';
    grid.append(
      statCell('Turns', String(data.runs || 0)),
      statCell('Commands', String(data.commands || 0)),
      statCell('Input tokens', Number(data.inputTokens || 0).toLocaleString()),
      statCell('Output tokens', Number(data.outputTokens || 0).toLocaleString())
    );
    const foot = document.createElement('div');
    foot.className = 'stats-foot';
    const duration = Math.round((data.durationMs || 0) / 1000);
    const lastRun = data.lastRun ? new Date(data.lastRun).toLocaleString() : 'No completed turn';
    foot.textContent = `${duration}s active · Last turn: ${lastRun}`;
    card.append(title, subtitle, grid, foot);
    if (provider === 'codex' && codexLimits?.primary) {
      const limit = document.createElement('div');
      limit.className = 'stats-limit';
      limit.textContent = `Plan window: ${Math.round(codexLimits.primary.usedPercent)}% used`;
      card.append(limit);
    }
    list.append(card);
  }
}
renderStats();

function renderMessage(kind, text) {
  $('welcome').hidden = true;
  const item = document.createElement('div');
  item.className = `message ${kind}`;
  if (kind === 'user') {
    const label = document.createElement('span');
    label.className = 'message-label';
    label.textContent = 'YOU';
    item.append(label);
  }
  const content = document.createElement('div');
  content.textContent = text;
  item.append(content);
  $('conversation').append(item);
  $('conversation').scrollTop = $('conversation').scrollHeight;
}

function add(kind, text) {
  state.messages.push({ kind, text });
  state.messages = state.messages.slice(-250);
  vscode.setState(state);
  renderMessage(kind, text);
  if (kind === 'system') $('live-status').textContent = text;
}

for (const message of state.messages) renderMessage(message.kind, message.text);

function setRunning(value) {
  running = value;
  $('send').disabled = value;
  $('stop').disabled = !value;
  $('prompt').disabled = value;
  $('send').textContent = value ? 'Working…' : 'Send ↗';
  if (!value) $('prompt').focus();
}

function sendPrompt() {
  const prompt = $('prompt').value.trim();
  if (!prompt || running) return;
  add('user', prompt);
  $('prompt').value = '';
  setRunning(true);
  vscode.postMessage({ type: 'run', prompt, provider: $('provider').value });
}

$('send').addEventListener('click', sendPrompt);
$('stop').addEventListener('click', () => vscode.postMessage({ type: 'stop' }));
$('refresh').addEventListener('click', () => vscode.postMessage({ type: 'refresh' }));
$('open-folder').addEventListener('click', () => vscode.postMessage({ type: 'openFolder' }));
$('open-terminal').addEventListener('click', () => vscode.postMessage({ type: 'openTerminal' }));
document.querySelectorAll('[data-login]').forEach(button => button.addEventListener('click', () => vscode.postMessage({ type: 'login', provider: button.dataset.login })));
document.querySelectorAll('[data-suggestion]').forEach(button => button.addEventListener('click', () => {
  $('prompt').value = button.dataset.suggestion;
  $('prompt').focus();
}));

document.addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229) return;
  const modifier = event.ctrlKey || event.metaKey;
  if (event.target === $('prompt') && event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    sendPrompt();
    return;
  }
  if (modifier && event.key.toLowerCase() === 'l') {
    event.preventDefault();
    $('prompt').focus();
    return;
  }
  if (modifier && event.key === '.' && running) {
    event.preventDefault();
    $('stop').click();
    return;
  }
  if (event.altKey && ['1', '2', '3'].includes(event.key)) {
    event.preventDefault();
    $('provider').value = { '1': 'auto', '2': 'claude', '3': 'codex' }[event.key];
    $('prompt').focus();
    $('live-status').textContent = `${$('provider').selectedOptions[0].textContent} selected`;
  }
});

window.addEventListener('message', event => {
  const m = event.data;
  if (m.type === 'status') {
    $('project').textContent = m.project;
    const projectName = m.project.split('/').filter(Boolean).pop();
    $('project-name').textContent = projectName || 'Open a project';
    for (const provider of ['claude', 'codex']) {
      $(`${provider}-dot`).classList.toggle('on', m[provider].connected);
      $(`${provider}-dot`).setAttribute('aria-label', m[provider].connected ? 'Connected' : 'Disconnected');
      $(`${provider}-detail`).textContent = m[provider].connected ? m[provider].detail : 'Not signed in';
      document.querySelector(`[data-login="${provider}"]`).textContent = m[provider].connected ? 'Reconnect' : 'Connect';
    }
    const limits = m.codex.limits;
    codexLimits = limits;
    if (limits) {
      const windows = [limits.primary, limits.secondary].filter(Boolean).map(window => {
        const reset = window.resetsAt ? new Date(window.resetsAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '?';
        return `${Math.round(window.usedPercent)}% used · resets ${reset}`;
      });
      if (windows.length) $('codex-detail').textContent = windows.join(' / ');
      const used = Math.max(0, Math.min(100, Number(limits.primary?.usedPercent) || 0));
      $('codex-usage-fill').style.width = `${used}%`;
      $('codex-usage').setAttribute('aria-valuenow', String(Math.round(used)));
      $('codex-note').textContent = 'Primary usage window';
    }
    $('claude-note').textContent = m.sessions?.claude ? 'Session saved for this workspace' : 'Ready for a new session';
    renderStats();
    if (m.busy) setRunning(true);
  }
  if (m.type === 'stats') { stats = m.stats || stats; renderStats(); }
  if (m.type === 'command' || m.type === 'command-update') updateCommand(m);
  if (m.type === 'running') { setRunning(true); add('system', `${m.provider} is working…`); }
  if (m.type === 'log') add('agent', m.text);
  if (m.type === 'tool') add('tool', m.text);
  if (m.type === 'result') add('result', m.text);
  if (m.type === 'notice') add('system', m.text);
  if (m.type === 'done') { add('system', m.text); setRunning(false); }
});
