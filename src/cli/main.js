'use strict';
// `dualcode`: the same team as the editor extension, in a terminal. One task per folder; state lives in ~/.dualcode.

const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const pkg = require('../../package.json');
const { loadConfig } = require('./config');
const { renderEntry, palette } = require('./render');
const tui = require('./tui');

const HELP = `DualCode ${pkg.version}: your coding CLIs as one team. A lead plans, others build in parallel, another model reviews.

Usage
  dualcode                   Open a session in this folder: type tasks and questions
  dualcode "<task>"          Plan, build and review a task in this folder
  dualcode --chat "<question>"  One quick answer, no plan or review
  dualcode resume            Continue the open task from its last checkpoint
  dualcode approve           Build the plan that is waiting for approval
  dualcode status            Your CLIs, accounts and usage
  dualcode undo              Restore the files the last task changed
  dualcode close             Close the open task
  dualcode update            Install the newest version

Options
  -C, --cwd <dir>     Run in another folder
  --eco <mode>        max, balanced or eco (how much to spend)
  --lead <id>         Prefer this profile for the lead (see dualcode status)
  --team              Always run as a team task (plan, build, review)
  --approve-plan      Show the plan and ask before building
  -v, --verbose       Also print tool calls and commands
  --json              Print log entries as JSON lines
  --no-color          Plain text
  -h, --help          This help
  -V, --version       Version

The team comes from your editor's DualCode settings (VS Code, Cursor, Windsurf, VSCodium) and ~/.dualcode/settings.json.
The task can also come on stdin: git diff | dualcode "review this"`;

const COMMANDS = new Set(['resume', 'approve', 'status', 'undo', 'close', 'update', 'help', 'version']);

function parseArgs(argv) {
  const flags = { verbose: false, json: false, color: undefined, chat: false, team: false, approvePlan: false, cwd: '', eco: '', lead: '' };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => { const v = argv[++i]; if (v === undefined) throw new Error(a + ' needs a value.'); return v; };
    if (a === '--') { rest.push(...argv.slice(i + 1)); break; }
    else if (a === '-h' || a === '--help') return { cmd: 'help', flags, task: '' };
    else if (a === '-V' || a === '--version') return { cmd: 'version', flags, task: '' };
    else if (a === '-v' || a === '--verbose') flags.verbose = true;
    else if (a === '--json') flags.json = true;
    else if (a === '--no-color') flags.color = false;
    else if (a === '--chat') flags.chat = true;
    else if (a === '--team') flags.team = true;
    else if (a === '--approve-plan') flags.approvePlan = true;
    else if (a === '-C' || a === '--cwd') flags.cwd = value();
    else if (a === '--eco') { flags.eco = value(); if (!['max', 'balanced', 'eco'].includes(flags.eco)) throw new Error('--eco is max, balanced or eco.'); }
    else if (a === '--lead') flags.lead = value();
    else if (a.startsWith('-') && a.length > 1) throw new Error('Unknown option ' + a + '. See dualcode --help.');
    else rest.push(a);
  }
  if (rest.length && COMMANDS.has(rest[0]) && rest.length === 1) return { cmd: rest[0], flags, task: '' };
  return { cmd: rest.length ? 'run' : '', flags, task: rest.join(' ').trim() };
}

const home = (env = process.env) => env.DUALCODE_HOME || path.join(os.homedir(), '.dualcode');
const projectKey = cwd => crypto.createHash('sha1').update(path.resolve(cwd)).digest('hex').slice(0, 16);

const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// One run per folder: a second terminal in the same folder would overwrite the first one's checkpoints.
function takeLock(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let i = 0; i < 2; i++) {
    try { fs.writeFileSync(file, String(process.pid), { flag: 'wx' }); return true; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const holder = Number(fs.readFileSync(file, 'utf8')) || 0;
      if (holder && holder !== process.pid && alive(holder)) return false;
      fs.rmSync(file, { force: true });
    }
  }
  return false;
}

async function readStdin(stdin) {
  if (stdin.isTTY) return '';
  let text = '';
  for await (const chunk of stdin) { text += chunk; if (text.length > 200000) break; }
  return text.trim();
}

// io: { stdout, stderr, stdin, env, exit } and deps: { run, probe, createEngine } can be swapped in tests.
async function main(argv, io = {}, deps = {}) {
  const stdout = io.stdout || process.stdout, stderr = io.stderr || process.stderr, stdin = io.stdin || process.stdin, env = io.env || process.env;
  if (argv[0] === '__lmstudio') { await require('../lmstudio-cli').main(argv.slice(1)); return 0; }
  let args;
  try { args = parseArgs(argv); } catch (e) { stderr.write(e.message + '\n'); return 2; }
  const { flags } = args;
  if (args.cmd === 'help') { stdout.write(HELP + '\n'); return 0; }
  if (args.cmd === 'version') { stdout.write('dualcode ' + pkg.version + '\n'); return 0; }

  const color = flags.color ?? (!!stdout.isTTY && !env.NO_COLOR && !flags.json);
  const c = palette(color);
  if (args.cmd === 'update') {
    if (!env.DUALCODE_SELF) { stdout.write('This copy runs from source. Update it with git pull, or install the binary:\n  curl -fsSL https://naderdweik.com/dualcode/install.sh | bash\n'); return 0; }
    try {
      const r = await (deps.update || require('./update').update)({ current: pkg.version, say: m => stderr.write(c.gray(m) + '\n') });
      stdout.write((r.updated ? c.green('✔ ') : '') + r.message + '\n');
      return 0;
    } catch (e) { stderr.write(c.red('✖ ' + (e.message || e)) + '\n'); return 1; }
  }
  const cwd = path.resolve(flags.cwd || process.cwd());
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) { stderr.write('No such folder: ' + cwd + '\n'); return 2; }

  let task = args.task;
  const tty = !!stdin.isTTY && !!stdout.isTTY && !flags.json;
  const piped = args.cmd === 'run' || args.cmd === '' ? await readStdin(stdin) : '';
  if (piped) task = task ? task + '\n\n' + piped : piped;
  // `dualcode` (or `dualcode --chat`) with nothing to do opens a session in a terminal; elsewhere it prints the help.
  const interactive = !args.cmd && !task && tty;
  if (!args.cmd && !task && !interactive) { stdout.write((flags.chat ? 'Write a question after --chat.\n\n' : '') + HELP + '\n'); return flags.chat ? 2 : 0; }
  const cmd = interactive ? 'session' : args.cmd || 'run';

  // ——— settings and stores ———
  const { buildSettings } = require('../settings');
  const conf = loadConfig(cwd, { env, dualcodeHome: home(env) });
  const settingsNow = () => {
    const s = buildSettings(conf.get, { trusted: true });
    s.problems = [...conf.problems, ...s.problems];
    if (flags.eco) s.eco = flags.eco;
    if (flags.approvePlan) s.approvePlan = true;
    if (env.DUALCODE_SELF) s.profiles = s.profiles.map(p => (p.cli === 'lmstudio' && p.command === 'node' ? { ...p, command: process.execPath } : p));
    return s;
  };
  const cfg = settingsNow();
  const dir = home(env), key = projectKey(cwd);
  const { createFileStore } = require('../filestore');
  const store = createFileStore(path.join(dir, 'projects', key + '.json'));
  const global = createFileStore(path.join(dir, 'global.json'));
  const lockFile = path.join(dir, 'projects', key + '.lock');
  // The folder is locked only while a command changes it, so several sessions can stay open side by side.
  const release = () => { try { if (Number(fs.readFileSync(lockFile, 'utf8')) === process.pid) fs.rmSync(lockFile, { force: true }); } catch {} };
  const BUSY = 'DualCode is working in this folder in another terminal. Wait for it to finish, then try again.';

  // ——— output ———
  const labels = new Map(cfg.profiles.map(p => [p.id, p.label]));
  const label = id => labels.get(id) || id;
  const live = !!stderr.isTTY && !flags.json;
  const cols = () => Math.max(40, (stdout.columns || stderr.columns || 100));
  // The live panel is drawn on stderr below the log and redrawn in place; anything printed clears it first.
  let panelRows = 0;
  const clearStatus = () => { if (panelRows) { stderr.write('\r' + (panelRows > 1 ? '\x1b[' + (panelRows - 1) + 'A' : '') + '\x1b[J'); panelRows = 0; } };
  const print = lines => { if (!lines.length) return; clearStatus(); stdout.write(lines.join('\n') + '\n'); };
  // Who did what, from the route entries: the lead, and per package its builder and reviewer.
  const team = { lead: '', step: new Map() };
  const seenErrors = [];
  const onEntry = entry => {
    if (entry.kind === 'error') seenErrors.push(entry.text);
    if (entry.kind === 'route') {
      if (entry.phase === 'plan' || entry.phase === 'final' || entry.phase === 'direct') team.lead = entry.profile;
      else if (Number.isInteger(entry.index)) {
        const st = team.step.get(entry.index) || {};
        team.step.set(entry.index, { ...st, profile: entry.profile, [entry.phase === 'review' ? 'reviewer' : 'builder']: entry.profile });
      }
    }
    if (flags.json) { stdout.write(JSON.stringify(entry) + '\n'); return; }
    if (live && (entry.kind === 'result' || entry.kind === 'blocked')) print(teamSummary());
    print(renderEntry(entry, { color, verbose: flags.verbose, label, cols: cols(), live }));
  };
  // The finished team, once, above the report: every package with who built it and who reviewed it.
  const teamSummary = () => {
    const pk = engine.view(cwd).job?.workflow?.packages || [];
    if (!pk.length) return [];
    const short = id => (id ? label(id).replace(/^Claude /, '') : '');
    const goalCols = Math.max(20, Math.min(60, cols() - 30));
    return ['', ...pk.map((p, i) => {
      const st = team.step.get(i) || {}, ok = p.status === 'done' || p.verified;
      const by = [short(st.builder), st.reviewer ? short(st.reviewer) : ''].filter(Boolean).join(c.gray(' → '));
      return '  ' + (ok ? c.green('✓') : c.yellow('•')) + ' ' + c.gray(String(i + 1).padStart(2)) + '  ' + tui.pad(tui.truncate(p.goal, goalCols), goalCols) + '  ' + c.gray(by);
    })];
  };

  // ——— engine ———
  let doneWaiters = [];
  const { createEngine } = deps.createEngine ? { createEngine: deps.createEngine } : require('../engine');
  const { createHooks } = require('../hooks');
  const hooks = createHooks();
  for (const f of Object.values(require('../features/list'))) for (const [point, fn] of Object.entries(f.hooks || {})) hooks.on(point, fn);
  const cont = require('../continuity');
  const engine = createEngine({
    hooks, store, global,
    run: deps.run || require('../runner').runCli,
    probe: deps.probe || require('../usage').probeAccount,
    git: cont.changedFiles, snapshot: (dir2, o) => cont.snapshotTree(dir2, 8000, 2000, o?.extra),
    undoFiles: cont.undoFiles, progress: cont.writeProgress, rules: cont.readProjectRules,
    config: settingsNow,
    emit: (type, data) => {
      if (type === 'entry' && data.cwd === cwd) onEntry(data.entry);
      else if (type === 'done' && data.cwd === cwd) { const w = doneWaiters; doneWaiters = []; w.forEach(f => f()); }
    }
  });
  const nextDone = () => new Promise(r => doneWaiters.push(r));

  // Ctrl-C during a task stops it at the next saved step; a second one quits. At the session prompt the
  // terminal is in raw mode, so the prompt handles Ctrl-C itself.
  let stopping = false;
  const onSigint = () => {
    if (stopping) { clearStatus(); stderr.write('\n'); release(); (io.exit || process.exit)(130); return; }
    stopping = true;
    clearStatus();
    stderr.write(c.yellow('Stopping after the current step is saved. Press Ctrl-C again to quit now.') + '\n');
    engine.stop();
  };
  // SIGTERM (a closed terminal, kill) ends the process at once: stop the run, free the folder, leave.
  const onSigterm = () => { clearStatus(); engine.stop(); release(); (io.exit || process.exit)(143); };
  if (!io.noSignals) { process.on('SIGINT', onSigint); process.on('SIGTERM', onSigterm); process.on('SIGHUP', onSigterm); }

  let tick = 0, began = Date.now();
  const timer = live ? setInterval(() => {
    if (!engine.isRunning()) { clearStatus(); return; }
    const rows = tui.panel(engine.view(cwd), team, { tick: tick++, elapsed: Date.now() - began, c, cols: cols(), label });
    clearStatus();
    stderr.write(rows.join('\n'));
    panelRows = rows.length;
  }, 100) : null;

  const finish = code => {
    if (timer) clearInterval(timer);
    clearStatus();
    engine.dispose();
    release();
    if (!io.noSignals) { process.off('SIGINT', onSigint); process.off('SIGTERM', onSigterm); process.off('SIGHUP', onSigterm); }
    return code;
  };

  // One command: run, chat, resume, approve, undo, close or status. Returns the exit code.
  async function exec(what, text = '') {
    stopping = false; seenErrors.length = 0; began = Date.now(); team.lead = ''; team.step.clear();
    const locks = what !== 'status';
    if (locks && !takeLock(lockFile)) { print([c.yellow('! ' + BUSY)]); return 3; }
    store.reload?.(); global.reload?.();
    try {
      if (what === 'status') return await status(engine, cwd, conf, { print, c });
      if (what === 'undo') { await engine.undo(cwd); return 0; }
      if (what === 'close') { await engine.close(cwd); return 0; }
      if (!cfg.profiles.some(p => p.enabled)) { print([c.red('✖ No coding CLI is set up. Install Claude Code, Codex or Antigravity CLI, sign in, and run dualcode status.')]); return 2; }
      if (what === 'run' || what === 'chat') {
        const preference = flags.lead && cfg.profiles.some(p => p.id === flags.lead) ? flags.lead : 'auto';
        if (flags.lead && preference === 'auto') print([c.yellow('! No profile called ' + flags.lead + '. Using the usual lead.')]);
        await engine.launch(cwd, { type: 'run', prompt: text, mode: what === 'chat' ? 'direct' : 'workflow', preference });
      } else if (what === 'resume') await engine.launch(cwd, { type: 'resume' });
      else if (what === 'approve') await engine.approve(cwd);

      // Waiting for capacity: the engine resumes by itself at the reset; stay open until it does.
      for (;;) {
        const v = engine.view(cwd);
        if (stopping || !v.job || v.job.finished || !v.job.wake || v.job.wake <= Date.now()) break;
        const at = new Date(v.job.wake);
        print([c.gray('· Every plan is full. Waiting until ' + at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' to resume. Ctrl-C to stop; resume continues later.')]);
        began = Date.now();
        await nextDone();
      }

      // The plan is waiting for a yes.
      let v = engine.view(cwd);
      while (!stopping && v.job?.awaitingApproval) {
        if (!tty) { print([c.bold('The plan is waiting.') + ' Run ' + c.blue('dualcode approve') + ' to build it.']); return 0; }
        const answer = await ask(io, c.bold('Build this plan? ') + c.gray('[Enter] build · type changes for the lead · n to stop: '));
        if (answer === null || /^n(o)?$/i.test(answer)) { print([c.gray('· The plan is saved. Approve it later to build it.')]); return 0; }
        began = Date.now();
        if (answer.trim()) await engine.revise(cwd, answer.trim()); else await engine.approve(cwd);
        v = engine.view(cwd);
      }

      if (stopping) return 130;
      v = engine.view(cwd);
      if (v.job?.workflow?.phase === 'blocked') return 1;
      if (v.job && !v.job.finished && seenErrors.length) return 1;
      return 0;
    } catch (e) {
      print([c.red('✖ ' + (e.message || e))]);
      return 1;
    } finally { clearStatus(); if (locks) release(); }
  }

  try {
    for (const p of cfg.problems) print([c.yellow('! ' + p)]);
    if (cmd === 'session') return finish(await session({ exec, engine, cwd, cfg, flags, io, c, print, stdin, stdout }));
    return finish(await exec(cmd === 'run' ? (flags.chat ? 'chat' : flags.team ? 'run' : tui.intent(task) === 'chat' ? 'chat' : 'run') : cmd, task));
  } catch (e) {
    print([c.red('✖ ' + (e.message || e))]);
    return finish(1);
  }
}

// ——— the interactive session ———
const SESSION_HELP = [
  ['<message>', 'Questions get a quick answer; tasks are planned, built and reviewed'],
  ['/chat [question]', 'A quick answer, or answer everything until /auto'],
  ['/team [task]', 'Run with the team, or send everything to the team until /auto'],
  ['/auto', 'Decide per message (the default)'],
  ['/status', 'Your CLIs, accounts and usage'],
  ['/resume', 'Continue the open task'],
  ['/approve', 'Build the plan that is waiting'],
  ['/undo', 'Restore the files the last task changed'],
  ['/close', 'Close the open task'],
  ['/clear', 'Clear the screen'],
  ['/exit', 'Leave (or Ctrl-D, or Ctrl-C twice)']
];

function accountName(p, CLI_INFO) {
  const n = /[-_](\d+)\/?$/.exec(String(p.account).split(':').slice(1).join(':'))?.[1];
  return (CLI_INFO[p.cli]?.label || p.cli) + (n ? ' ' + n : '');
}

function banner({ cfg, cwd, engine, c, mode, cols }) {
  const { CLI_INFO } = require('../profiles');
  const accounts = new Map();
  for (const p of cfg.profiles.filter(x => x.enabled)) {
    const name = accountName(p, CLI_INFO);
    if (!accounts.has(name)) accounts.set(name, []);
    accounts.get(name).push(p.model || p.id);
  }
  let homeDir = os.homedir();
  try { homeDir = fs.realpathSync(homeDir); } catch {}
  let where = cwd;
  try { where = fs.realpathSync(cwd); } catch {}
  if (where === homeDir || where.startsWith(homeDir + path.sep)) where = '~' + where.slice(homeDir.length);
  const rows = [c.blue('✦ ') + c.bold('DualCode') + c.gray(' ' + pkg.version), c.gray(where), ''];
  for (const [name, models] of accounts) rows.push(c.green('● ') + name + '  ' + c.gray([...new Set(models)].join(' · ')));
  if (!accounts.size) rows.push(c.yellow('No coding CLI set up yet. Run /status.'));
  const out = ['', ...tui.card(rows, c, cols)];
  const hint = mode === 'chat' ? 'Chat mode: every message gets a quick answer. /team for tasks.'
    : mode === 'team' ? 'Team mode: every message is planned, built and reviewed. /auto to mix.'
    : 'Ask anything, or describe a task and the team builds it.';
  out.push('  ' + hint + c.gray('  /help'));
  const v = engine.view(cwd);
  if (v.job && !v.job.finished) out.push('', '  ' + c.yellow('Open task: ') + tui.truncate(v.job.goal, cols - 40) + c.gray('  /resume · /close'));
  out.push('');
  return out;
}

// Reads one entry under a thin rule. Lines that arrive together (a paste) are joined into one entry instead of
// running as separate tasks. On Enter the rule and prompt are replaced by the entry as a quiet line.
function readEntry({ stdin, stdout, c }, prompt, history) {
  const readline = require('node:readline');
  const cols = Math.max(40, stdout.columns || 100);
  stdout.write(c.gray('─'.repeat(tui.frameWidth(cols))) + '\n');
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: stdin, output: stdout, terminal: true, history: history.slice(), historySize: 200 });
    let done = false, buf = [], timer = null;
    const lead = tui.width(prompt);
    const end = v => {
      if (done) return;
      done = true; clearTimeout(timer);
      if (Array.isArray(rl.history)) history.splice(0, history.length, ...rl.history);
      rl.close();
      // Rows the box took: the top border, then the typed lines as they wrapped.
      const typed = v.line !== undefined ? v.line.split('\n') : [rl.line || ''];
      const rows = 1 + typed.reduce((n, l, i) => n + Math.max(1, Math.ceil(((i ? 0 : lead) + tui.width(l)) / cols)), 0);
      stdout.write('\x1b[' + (v.line !== undefined ? rows : rows - 1) + 'A\r\x1b[J');
      if (v.line !== undefined && v.line.trim()) stdout.write(c.gray('❯ ') + c.bold(tui.truncate(v.line.split('\n')[0], cols - 4)) + (typed.length > 1 ? c.gray('  (+' + (typed.length - 1) + ' lines)') : '') + '\n');
      resolve(v);
    };
    rl.on('line', l => { buf.push(l); clearTimeout(timer); timer = setTimeout(() => end({ line: buf.join('\n') }), 35); });
    rl.on('SIGINT', () => end({ interrupt: true, had: !!rl.line || buf.length > 0 }));
    rl.on('close', () => end(buf.length ? { line: buf.join('\n') } : { eof: true }));
    rl.setPrompt(prompt);
    rl.prompt();
  });
}

async function session({ exec, engine, cwd, cfg, flags, io, c, print, stdin, stdout }) {
  // auto: questions get a quick answer, tasks go to the team. chat and team force one of them.
  let mode = flags.chat ? 'chat' : flags.team ? 'team' : 'auto', armed = false;
  const history = [], cols = () => Math.max(40, stdout.columns || 100);
  print(banner({ cfg, cwd, engine, c, mode, cols: cols() }));
  for (;;) {
    const tag = mode === 'auto' ? '' : c.gray(mode + ' ');
    const got = await (io.readEntry || readEntry)({ stdin, stdout, c }, tag + c.blue('❯ '), history);
    if (got.eof) { print([c.gray('Bye.')]); return 0; }
    if (got.interrupt) {
      if (got.had) { armed = false; continue; }
      if (armed) { print([c.gray('Bye.')]); return 0; }
      armed = true; print([c.gray('  Press Ctrl-C again to leave, or type /exit.')]); continue;
    }
    armed = false;
    const text = got.line.trim();
    if (!text) continue;
    if (!text.startsWith('/')) {
      const as = mode === 'chat' ? 'chat' : mode === 'team' ? 'run' : tui.intent(text) === 'chat' ? 'chat' : 'run';
      await exec(as, text);
      print(['']);
      continue;
    }
    const word = text.split(/\s+/)[0], rest = text.slice(word.length).trim();
    switch (word.toLowerCase()) {
      case '/exit': case '/quit': case '/q': print([c.gray('Bye.')]); return 0;
      case '/help': case '/?': print(['', ...SESSION_HELP.map(([k, d]) => '  ' + c.blue(k.padEnd(18)) + d), '']); break;
      case '/chat': if (rest) { await exec('chat', rest); print(['']); } else { mode = 'chat'; print([c.gray('  Chat mode: every message gets a quick answer. /auto to mix, /team for tasks.')]); } break;
      case '/team': case '/task': if (rest) { await exec('run', rest); print(['']); } else { mode = 'team'; print([c.gray('  Team mode: every message is planned, built and reviewed. /auto to mix.')]); } break;
      case '/auto': mode = 'auto'; print([c.gray('  Auto: questions get a quick answer, tasks go to the team.')]); break;
      case '/status': case '/resume': case '/approve': case '/undo': case '/close': await exec(word.slice(1).toLowerCase()); print(['']); break;
      case '/clear': stdout.write('\x1b[2J\x1b[3J\x1b[H'); print(banner({ cfg, cwd, engine, c, mode, cols: cols() })); break;
      default: print([c.yellow('  Unknown command ' + word + '. /help lists them.')]);
    }
  }
}

async function status(engine, cwd, conf, { print, c }) {
  print([c.gray('Checking your CLIs and plans…')]);
  await engine.refreshUsage(true);
  const v = engine.view(cwd);
  const { CLI_INFO } = require('../profiles');
  const out = [];
  const groups = new Map();
  for (const p of v.profiles) { if (!groups.has(p.account)) groups.set(p.account, []); groups.get(p.account).push(p); }
  for (const [account, list] of groups) {
    const a = v.accounts[account] || {}, first = list[0];
    const name = accountName(first, CLI_INFO);
    const on = list.some(p => p.enabled);
    const mark = !on ? c.gray('○') : a.connected ? c.green('●') : a.installed === false ? c.gray('○') : c.yellow('●');
    const windows = (a.windows || []).filter(w => Number.isFinite(w.usedPercent)).map(w => w.label + ' ' + Math.round(w.usedPercent) + '%').join(' · ');
    out.push('', mark + ' ' + c.bold(name) + c.gray(' · ' + [a.detail || (a.connected ? 'Signed in' : 'Not checked'), windows].filter(Boolean).join(' · ')));
    for (const p of list) out.push('    ' + (p.enabled ? '' : c.gray('(off) ')) + p.id + c.gray((p.model && p.model !== p.id ? ' · ' + p.model : '') + (p.roles?.length ? ' · ' + p.roles.join(', ') : '')));
  }
  out.push('', c.bold('Settings from'), ...(conf.sources.length ? conf.sources.map(s => '  ' + s) : ['  Defaults (no DualCode settings found)']));
  const open = v.job && !v.job.finished;
  if (open) out.push('', c.bold('Open task') + ' ' + c.gray(v.job.status || ''), '  ' + v.job.goal.slice(0, 200), '  ' + c.gray('dualcode resume continues it; dualcode close closes it.'));
  print(out);
  return 0;
}

module.exports = { main, parseArgs, HELP, projectKey, readEntry };
