'use strict';
// Slash commands of the session, named like Claude Code's where they mean the same thing, plus DualCode's own.
// Each run(ctx, args) gets the session context from main.js; suggest() feeds the composer's list (commands and @files).

const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const tui = require('./tui');

const PRESETS = {
  review: 'Review my uncommitted changes (git diff and new files). Report bugs, risky edits and missing tests, ranked by severity, with file:line. Do not change any files.',
  explain: 'Explain this project to a new developer: what it does, how it is structured, how to run and test it, and the three files to read first. Do not change any files.',
  init: 'Write .dualcode/RULES.md for this project: the commands to install, build, test and lint, the code style and conventions you can see in the code, the folder layout, and anything a new contributor must not break. Keep it under 80 lines, facts only, taken from the repository. Change no other file.',
  tests: 'Run the test suite, find why the failing tests fail, fix the root cause in the code (not the tests unless a test is wrong), and run the suite again until it passes.'
};

const bar = (pct, c, w = 20) => {
  const p = Math.max(0, Math.min(100, Number(pct) || 0)), full = Math.round((p / 100) * w);
  const col = p >= 90 ? c.red : p >= 70 ? c.yellow : c.green;
  return col('█'.repeat(full)) + c.gray('░'.repeat(w - full));
};
const until = iso => {
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const total = Math.round(ms / 60e3), h = Math.floor(total / 60), m = total % 60;
  return 'resets in ' + (h >= 24 ? Math.floor(h / 24) + 'd ' + (h % 24) + 'h' : h ? h + 'h ' + m + 'm' : m + 'm');
};

function accountsView(ctx) {
  const { CLI_INFO } = require('../profiles');
  const v = ctx.engine.view(ctx.cwd), groups = new Map();
  for (const p of v.profiles) if (p.enabled) { if (!groups.has(p.account)) groups.set(p.account, []); groups.get(p.account).push(p); }
  return [...groups].map(([id, list]) => ({ id, name: ctx.accountName(list[0], CLI_INFO), profiles: list, state: v.accounts[id] || {} }));
}

const COMMANDS = [
  { name: 'help', desc: 'Commands and shortcuts', run: ctx => ctx.print(help(ctx.c, ctx.cols?.() || 100)) },
  { name: 'usage', desc: 'Plan usage for every account', run: async ctx => {
    ctx.print([ctx.c.gray('  Checking your plans…')]);
    await ctx.engine.refreshUsage(true);
    const out = [''];
    for (const a of accountsView(ctx)) {
      const s = a.state;
      out.push('  ' + (s.connected ? ctx.c.green('●') : ctx.c.yellow('●')) + ' ' + ctx.c.bold(a.name) + ctx.c.gray('  ' + (s.detail || '')));
      const ws = (s.windows || []).filter(w => Number.isFinite(w.usedPercent));
      if (!ws.length) out.push(ctx.c.gray('    No usage numbers from this CLI.'));
      // Wide: label, bar, percent and reset on one line. Narrow: the label on its own line, the bar under it.
      const cols = ctx.cols?.() || 100, barW = Math.max(8, Math.min(30, cols - 40));
      for (const w of ws) {
        const tail = ' ' + tui.pad(Math.round(w.usedPercent) + '%', 5) + ctx.c.gray(until(w.resetsAt));
        if (cols >= 26 + barW + 30) out.push('    ' + tui.pad(w.label, 26) + bar(w.usedPercent, ctx.c, barW) + tail);
        else out.push('    ' + tui.truncate(w.label, cols - 6), '    ' + bar(w.usedPercent, ctx.c, Math.max(8, Math.min(30, cols - 26))) + tail);
      }
    }
    ctx.print([...out, '']);
  } },
  { name: 'cost', desc: 'Time and tokens this session', run: ctx => {
    const t = ctx.totals, c = ctx.c;
    ctx.print(['', '  ' + c.bold('This session'), '    Messages      ' + t.messages + c.gray(' (' + t.quick + ' quick, ' + t.chats + ' answers, ' + t.tasks + ' team tasks)'),
      '    Time working  ' + (tui.clock(t.ms) || '0:00'), '    Tokens        ' + compact(t.fresh) + ' new · ' + compact(t.cached) + ' cached · ' + compact(t.written) + ' written',
      c.gray('    Plan usage per account: /usage'), '']);
  } },
  { name: 'status', desc: 'Version, folder, settings and accounts', run: ctx => ctx.exec('status') },
  { name: 'model', args: '[name]', desc: 'Pick the model for chat, from every connected provider', run: async (ctx, arg) => {
    const c = ctx.c;
    ctx.print([c.gray('  Reading the models each provider offers…')]);
    const rows = await modelRows(ctx);
    if (arg) {
      const q = arg.toLowerCase();
      const r = q === 'auto' ? rows[0] : rows.find(x => x.value && (x.value.model.toLowerCase() === q || x.label.toLowerCase() === q)) || rows.find(x => x.value && (x.value.model + ' ' + x.label).toLowerCase().includes(q));
      if (!r) { ctx.print([c.yellow('  No model matches ' + arg + '. /model shows them all.')]); return; }
      return choose(ctx, r, r.effort);
    }
    if (!ctx.stdin?.isTTY) { ctx.print(rows.map(r => '  ' + (r.group ? r.group + ' · ' : '') + r.label)); return; }
    const got = await require('./picker').pick({ stdin: ctx.stdin, stdout: ctx.stdout, c, title: 'Model for chat', rows,
      hint: 'Questions and small talk use this model. Team tasks keep their roles (/agents). Your choice is remembered.' });
    if (!got) { ctx.print([c.gray('  Kept ' + currentLabel(ctx) + '.')]); return; }
    return choose(ctx, got.row, got.effort);
  } },
  { name: 'agents', desc: 'Who plays each role', run: ctx => {
    const v = ctx.engine.view(ctx.cwd), c = ctx.c, lab = id => v.profiles.find(p => p.id === id)?.label || id;
    ctx.print(['', ...Object.entries(v.chains).map(([role, chain]) => '  ' + tui.pad(c.bold(role.replace(/^custom:/, '')), 16) + chain.map(x => lab(typeof x === 'string' ? x : x.profile)).join(c.gray(' → '))),
      c.gray('  Change the team in your editor (DualCode → Team) or in ~/.dualcode/settings.json.'), '']);
  } },
  { name: 'config', desc: 'Where settings come from, and the main ones', run: ctx => {
    const c = ctx.c, cfg = ctx.cfg;
    ctx.print(['', '  ' + c.bold('Settings from'), ...(ctx.conf.sources.length ? ctx.conf.sources.map(s => '    ' + s) : ['    Defaults']),
      '', '  ' + c.bold('Run'), '    eco            ' + cfg.eco + c.gray('  (/eco max|balanced|eco)'), '    max parallel   ' + cfg.maxParallel, '    approve plan   ' + (cfg.approvePlan ? 'yes' : 'no') + c.gray('  (shift+tab to plan mode)'),
      '    rules file     ' + path.join(ctx.cwd, '.dualcode', 'RULES.md') + c.gray('  (/memory)'), '']);
  } },
  { name: 'eco', args: 'max|balanced|eco', desc: 'How much to spend on this session', run: (ctx, arg) => {
    if (!['max', 'balanced', 'eco'].includes(arg)) { ctx.print([ctx.c.gray('  Eco is ' + ctx.cfg.eco + '. /eco max, /eco balanced or /eco eco.')]); return; }
    ctx.state.eco = arg; ctx.print([ctx.c.gray('  Eco set to ' + arg + ' for this session.')]);
  } },
  { name: 'init', desc: 'Write .dualcode/RULES.md for this project', run: ctx => ctx.exec('run', PRESETS.init) },
  { name: 'memory', desc: 'Open the project rules (.dualcode/RULES.md)', run: ctx => openEditor(ctx, path.join(ctx.cwd, '.dualcode', 'RULES.md')) },
  { name: 'review', desc: 'Review your uncommitted changes', run: ctx => ctx.exec('run', PRESETS.review) },
  { name: 'explain', desc: 'Explain this project', run: ctx => ctx.exec('chat', PRESETS.explain) },
  { name: 'fix-tests', desc: 'Find and fix failing tests', run: ctx => ctx.exec('run', PRESETS.tests) },
  { name: 'context', desc: 'What the next message starts with', run: ctx => {
    const v = ctx.engine.view(ctx.cwd), c = ctx.c, rules = readRules(ctx.cwd);
    ctx.print(['', '  ' + c.bold('Handoff from earlier tasks  ') + (v.memory?.hasHandoff ? 'yes' : 'none'),
      '  ' + c.bold('Project rules  ') + (rules ? rules.length + ' characters in .dualcode/RULES.md' : 'none · /init writes them'),
      '  ' + c.bold('Chat session  ') + (v.memory?.native ? 'continues the last answer' : 'starts fresh'), c.gray('  /clear starts over without the handoff.'), '']);
  } },
  { name: 'compact', desc: 'Handoffs are kept short already; shows their size', run: ctx => ctx.run('context') },
  { name: 'clear', desc: 'Clear the screen and start a fresh conversation', run: async ctx => { await ctx.engine.forget(ctx.cwd); ctx.clearScreen(); } },
  { name: 'resume', desc: 'Continue the open task', run: ctx => ctx.exec('resume') },
  { name: 'approve', desc: 'Build the plan that is waiting', run: ctx => ctx.exec('approve') },
  { name: 'undo', desc: 'Restore the files the last task changed', run: ctx => ctx.exec('undo') },
  { name: 'rewind', desc: 'Same as /undo', run: ctx => ctx.exec('undo') },
  { name: 'close', desc: 'Close the open task', run: ctx => ctx.exec('close') },
  { name: 'todos', desc: 'The current plan and where each package is', run: ctx => {
    const w = ctx.engine.view(ctx.cwd).job?.workflow, c = ctx.c;
    if (!w?.packages?.length) { ctx.print([c.gray('  No plan yet.')]); return; }
    ctx.print(['', ...w.packages.map((p, i) => '  ' + (p.status === 'done' ? c.green('✓') : p.running ? c.blue('◐') : c.gray('○')) + ' ' + c.gray(String(i + 1).padStart(2)) + '  ' + p.goal), '']);
  } },
  { name: 'doctor', desc: 'Check every CLI: installed, version, signed in', run: async ctx => {
    const { findCli, CLI_INFO } = require('../profiles'), c = ctx.c, out = [''];
    ctx.print([c.gray('  Checking…')]);
    await ctx.engine.refreshUsage(true);
    const v = ctx.engine.view(ctx.cwd), seen = new Set();
    for (const p of v.profiles) {
      if (seen.has(p.cli)) continue; seen.add(p.cli);
      const bin = findCli(ctx.cfg.profiles.find(x => x.id === p.id)?.command || CLI_INFO[p.cli]?.bin || p.cli);
      let version = '';
      if (bin) try { version = cp.execFileSync(bin, ['--version'], { timeout: 8000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n')[0]; } catch {}
      const a = v.accounts[p.account] || {};
      out.push('  ' + (bin && a.connected ? c.green('✓') : bin ? c.yellow('!') : c.red('✖')) + ' ' + tui.pad(c.bold(CLI_INFO[p.cli]?.label || p.cli), 20) + c.gray([bin ? version || 'installed' : 'not installed', a.detail].filter(Boolean).join(' · ')));
    }
    for (const pr of ctx.cfg.problems) out.push('  ' + c.yellow('! ') + pr);
    ctx.print([...out, '']);
  } },
  { name: 'login', args: '[cli]', desc: 'Sign in to a CLI (claude, codex, …)', run: async (ctx, arg) => {
    const { findCli, CLI_INFO, envFor } = require('../profiles'), c = ctx.c;
    const p = ctx.cfg.profiles.find(x => x.cli === (arg || 'claude') || x.id === arg);
    if (!p) { ctx.print([c.yellow('  No ' + (arg || 'claude') + ' in your team.')]); return; }
    const args = { claude: ['auth', 'login', '--claudeai'], codex: ['login'], cursor: ['login'], opencode: ['auth', 'login'] }[p.cli];
    const bin = findCli(p.command);
    if (!args || !bin) { ctx.print([c.yellow('  Sign in to ' + (CLI_INFO[p.cli]?.label || p.cli) + ' from its own command.')]); return; }
    cp.spawnSync(bin, args, { stdio: 'inherit', env: { ...process.env, ...envFor(p) } });
  } },
  { name: 'export', args: '[file]', desc: 'Save this conversation to a Markdown file', run: (ctx, arg) => {
    const file = path.resolve(ctx.cwd, arg || 'dualcode-session-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.md');
    const log = ctx.engine.log(ctx.cwd).filter(e => ['user', 'agent', 'plan', 'result', 'blocked', 'notice', 'error'].includes(e.kind));
    const md = log.map(e => e.kind === 'user' ? '## ❯ ' + e.text : e.kind === 'plan' ? '**Plan**\n\n' + (e.packages || []).map((p, i) => (i + 1) + '. ' + p.goal).join('\n') : e.kind === 'notice' ? '> ' + e.text : e.text).join('\n\n');
    fs.writeFileSync(file, '# DualCode session\n\n' + md + '\n');
    ctx.print([ctx.c.gray('  Saved ' + log.length + ' entries to ' + file)]);
  } },
  { name: 'chat', args: '[question]', desc: 'A quick answer, or answer everything', run: (ctx, arg) => arg ? ctx.exec('chat', arg) : ctx.setMode('chat') },
  { name: 'team', args: '[task]', desc: 'Run with the team, or send everything to the team', run: (ctx, arg) => arg ? ctx.exec('run', arg) : ctx.setMode('team') },
  { name: 'plan', args: '[task]', desc: 'Plan first and ask before building', run: (ctx, arg) => arg ? ctx.exec('run', arg, { approvePlan: true }) : ctx.setMode('plan') },
  { name: 'auto', desc: 'Decide per message (the default)', run: ctx => ctx.setMode('auto') },
  { name: 'release-notes', desc: "What's new in DualCode", run: ctx => ctx.print([ctx.c.gray('  https://github.com/NaderDweik/dualcode/releases')]) },
  { name: 'bug', desc: 'Report a problem', run: ctx => ctx.print([ctx.c.gray('  https://github.com/NaderDweik/dualcode/issues/new')]) },
  { name: 'exit', desc: 'Leave (Ctrl+D)', run: ctx => ctx.leave() },
  { name: 'quit', desc: 'Leave', hidden: true, run: ctx => ctx.leave() }
];

// Every connected account and the models its CLI offers right now: Codex, Antigravity and Ollama list their own
// (cached for a day), Claude Code's documented names, and for other CLIs the models set in your profiles.
async function modelRows(ctx) {
  const { CLI_INFO, findCli, envFor } = require('../profiles');
  const models = require('../models');
  const run = (bin, args, o = {}) => new Promise((res, rej) => cp.execFile(bin, args, { timeout: o.timeout, env: { ...process.env, ...(o.env || {}) }, maxBuffer: 32 << 20 }, (e, out) => (e ? rej(e) : res(out))));
  const cfg = ctx.cfg, pick = ctx.state.pick;
  const rows = [{ label: 'Auto', note: 'DualCode chooses: small talk on the cheapest model, questions on the lead', value: null, current: !pick }];
  const accounts = new Map();
  for (const p of cfg.profiles) if (p.enabled) { if (!accounts.has(p.account)) accounts.set(p.account, []); accounts.get(p.account).push(p); }
  const lists = await Promise.all([...accounts].map(async ([account, list]) => {
    const base = list[0], cli = base.cli, bin = findCli(base.command || CLI_INFO[cli]?.bin || cli);
    let cat = null;
    try { cat = bin ? await models.catalog(cli, { run, store: ctx.store, bin, env: envFor(base), configDir: base.configDir || '' }) : null; } catch {}
    const found = (cat?.models || []).map(m => ({ ...m }));
    // Models set in profiles that the catalog does not list (custom names, other CLIs) still appear.
    for (const p of list) if (p.model && !found.some(m => m.id === p.model)) found.push({ id: p.model, label: p.model, note: p.label, efforts: [], defaultEffort: p.effort || '' });
    if (!found.length) found.push({ id: '', label: 'Default model', note: (CLI_INFO[cli]?.label || cli) + ' decides', efforts: [], defaultEffort: '' });
    const def = cat?.fallback?.model, defEffort = cat?.fallback?.effort || '';
    return { account, base, group: ctx.accountName(base, CLI_INFO), found, def, defEffort };
  }));
  for (const { account, base, group, found, def, defEffort } of lists) {
    for (const m of found) {
      const efforts = m.efforts || [];
      const inProfile = base.model === m.id ? base.effort : '';
      // Start from: the effort you picked before, the profile's, your CLI's configured one, the model's default, medium.
      const effort = pick?.account === account && pick.model === m.id ? pick.effort
        : [inProfile, efforts.includes(defEffort) ? defEffort : '', m.defaultEffort, efforts.includes('medium') ? 'medium' : efforts[0] || ''].find(Boolean) || '';
      rows.push({ group, label: m.label, note: [m.id === def ? 'default' : '', m.note].filter(Boolean).join(' · '), efforts, effort,
        current: !!pick && pick.account === account && pick.model === m.id,
        value: { account, base: base.id, cli: base.cli, model: m.id, label: m.label, group } });
    }
  }
  return rows;
}

function currentLabel(ctx) { const p = ctx.state.pick; return p ? p.group + ' · ' + p.label + (p.effort ? ' (' + p.effort + ')' : '') : 'Auto'; }

function choose(ctx, row, effort) {
  ctx.state.pick = row.value ? { ...row.value, effort: effort || '' } : null;
  try { ctx.store?.update('cli.chatModel', ctx.state.pick); } catch {}
  ctx.print(['', '  ' + ctx.c.green('✓ ') + 'Chat model: ' + ctx.c.bold(currentLabel(ctx)) + (row.value ? '' : ctx.c.gray(' · DualCode picks per message')), '']);
}

const compact = n => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k' : String(n || 0));

const SHORTCUTS = [
  ['/', 'commands'], ['@', 'mention a file'], ['!', 'run a shell command'], ['#', 'add a project rule'],
  ['shift+tab', 'switch mode: auto · team · plan · chat'], ['esc', 'interrupt a running task'], ['esc esc', 'clear the input'],
  ['\\ ⏎  alt+⏎', 'new line'], ['↑ ↓', 'history'], ['tab', 'complete'], ['ctrl+l', 'clear the screen'], ['ctrl+c', 'clear the input, then leave'], ['ctrl+d', 'leave']
];

// Two columns when they fit; in a narrow window each description goes under its name.
function help(c, cols = 100) {
  const keyW = cols >= 90 ? 26 : 18, twoCol = cols >= keyW + 34;
  const row = (k, d) => (twoCol ? tui.wrap(d, cols - 5 - keyW, '    ' + c.blue(tui.pad(k, keyW)), ' '.repeat(4 + keyW)) : ['    ' + c.blue(k), ...tui.wrap(d, cols - 8, '      ', '      ').map(l => c.gray(l))]);
  const out = ['', '  ' + c.bold('Commands')];
  for (const k of COMMANDS.filter(x => !x.hidden)) out.push(...row('/' + k.name + (k.args ? ' ' + k.args : ''), k.desc));
  out.push('', '  ' + c.bold('Shortcuts'));
  for (const [k, d] of SHORTCUTS) out.push(...row(k, d));
  out.push('');
  return out;
}

function readRules(cwd) { try { return fs.readFileSync(path.join(cwd, '.dualcode', 'RULES.md'), 'utf8'); } catch { return ''; } }

function openEditor(ctx, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, '# Project rules for DualCode\n\n');
  const editor = process.env.VISUAL || process.env.EDITOR || (process.platform === 'win32' ? 'notepad' : 'nano');
  const r = cp.spawnSync(editor, [file], { stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.error) ctx.print([ctx.c.yellow('  Could not open ' + editor + '. The rules are in ' + file)]);
}

// Appends one rule to .dualcode/RULES.md (the `#` shortcut).
function remember(cwd, text) {
  const file = path.join(cwd, '.dualcode', 'RULES.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const before = readRules(cwd);
  fs.writeFileSync(file, (before || '# Project rules for DualCode\n') + (before.endsWith('\n') || !before ? '' : '\n') + '- ' + text.trim() + '\n');
  return file;
}

// Files for @ completion: git's list when there is one, else a shallow walk. Cached per folder for 30 s.
const fileCache = new Map();
function projectFiles(cwd) {
  const hit = fileCache.get(cwd);
  if (hit && Date.now() - hit.t < 30000) return hit.files;
  let files = [];
  try { files = cp.execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd, encoding: 'utf8', timeout: 3000, maxBuffer: 16 << 20, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean); }
  catch {
    const walk = (dir, depth) => { if (depth > 3 || files.length > 5000) return; for (const e of fs.readdirSync(path.join(cwd, dir), { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const rel = dir ? dir + '/' + e.name : e.name;
      if (e.isDirectory()) walk(rel, depth + 1); else files.push(rel);
    } };
    try { walk('', 0); } catch {}
  }
  fileCache.set(cwd, { t: Date.now(), files });
  return files;
}

// Suggestions for the composer: commands while typing the first word after '/', files after '@'.
function suggest(cwd) {
  return (text, caret) => {
    const before = text.slice(0, caret);
    const cmd = /^\/([\w-]*)$/.exec(before);
    if (cmd) {
      const q = cmd[1].toLowerCase();
      const list = COMMANDS.filter(k => !k.hidden && k.name.startsWith(q));
      const more = q ? COMMANDS.filter(k => !k.hidden && !k.name.startsWith(q) && k.name.includes(q)) : [];
      return [...list, ...more].map(k => ({ label: '/' + k.name, detail: k.desc, insert: '/' + k.name + (k.args ? ' ' : ''), from: 0, to: caret, kind: 'command' }));
    }
    const at = /(^|\s)@([^\s@]*)$/.exec(before);
    if (at) {
      const q = at[2].toLowerCase(), from = caret - at[2].length - 1;
      const files = projectFiles(cwd);
      const starts = files.filter(f => f.toLowerCase().startsWith(q)), has = files.filter(f => !f.toLowerCase().startsWith(q) && f.toLowerCase().includes(q));
      return [...starts, ...has].slice(0, 40).map(f => ({ label: '@' + f, detail: '', insert: '@' + f + ' ', from, to: caret, kind: 'file' }));
    }
    return [];
  };
}

function find(name) { return COMMANDS.find(k => k.name === name.toLowerCase()); }

module.exports = { modelRows, currentLabel, COMMANDS, SHORTCUTS, PRESETS, help, suggest, find, remember, projectFiles, bar };
