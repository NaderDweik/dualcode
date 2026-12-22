'use strict';
// `dualcode`: the same team as the editor extension, in a terminal. One task per folder; state lives in ~/.dualcode.

const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const pkg = require('../../package.json');
const CHAT_MODEL = 'chat-model';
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
  let conf = loadConfig(cwd, { env, dualcodeHome: home(env) });
  // Choices made inside a session (/model, /eco, plan mode) for the next run only.
  const overrides = {};
  const totals = { messages: 0, quick: 0, chats: 0, tasks: 0, ms: 0, fresh: 0, cached: 0, written: 0 };
  const settingsNow = () => {
    const s = buildSettings(conf.get, { trusted: true });
    s.problems = [...conf.problems, ...s.problems];
    if (flags.eco) s.eco = flags.eco;
    if (flags.approvePlan || overrides.approvePlan) s.approvePlan = true;
    if (overrides.eco) s.eco = overrides.eco;
    // The model picked with /model, as a profile on the same account (same sign-in, usage and limits).
    const pk = overrides.pick, base = pk && (s.profiles.find(p => p.id === pk.base && p.account === pk.account) || s.profiles.find(p => p.account === pk.account && p.enabled));
    if (base) s.profiles = [...s.profiles, { ...base, id: CHAT_MODEL, label: pk.group + ' · ' + pk.label, model: pk.model || base.model, effort: pk.effort || '' }];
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
  const cols = () => Math.max(20, (stdout.columns || stderr.columns || 100));
  // The live panel is drawn on stderr below the log and redrawn in place; anything printed clears it first.
  // panelAt: the row of the block the cursor was left on (the last row, or the caret in the input box under the panel).
  let panelRows = 0, panelAt = 0;
  const clearStatus = () => { if (panelRows) { stderr.write('\r' + (panelAt ? '\x1b[' + panelAt + 'A' : '') + '\x1b[J'); panelRows = 0; panelAt = 0; } };
  // While a run is on screen the session can add an input box under the panel and pick a package to open.
  // footer() → { lines, caretRow, caretCol }; pkRows maps each block row to its package for clicks; top is the
  // block's first screen row (from the cursor-position reply), 0 when unknown.
  const liveUI = { footer: null, sel: -1, open: -1, pkRows: [], top: 0, mouse: false, at: () => panelAt, redraw: () => {} };
  // Everything printed is kept (the last 4000 lines) so a resize can repaint the screen cleanly.
  const transcript = [];
  const keep = lines => { transcript.push(...lines); if (transcript.length > 4000) transcript.splice(0, transcript.length - 4000); };
  const print = lines => { if (!lines.length) return; clearStatus(); keep(lines); stdout.write(lines.join('\n') + '\n'); };
  // A function in the transcript is drawn again at the new width (the welcome card).
  const flat = () => transcript.flatMap(x => (typeof x === 'function' ? x() : [x]));
  const repaint = () => { panelRows = 0; panelAt = 0; const all = flat(); stdout.write('\x1b[2J\x1b[3J\x1b[H' + (all.length ? all.join('\n') + '\n' : '')); };
  print.live = fn => { transcript.push(fn); const lines = fn(); if (!lines.length) return; clearStatus(); stdout.write(lines.join('\n') + '\n'); };
  print.remember = fn => transcript.push(fn);
  print.reset = () => { transcript.length = 0; repaint(); };
  // Who did what, from the route entries: the lead, and per package its builder and reviewer.
  const team = { lead: '', step: new Map() };
  const seenErrors = [];
  const onEntry = entry => {
    if (entry.kind === 'error') seenErrors.push(entry.text);
    const tk = entry.cost?.tokens;
    if (tk) { totals.fresh += tk.read || 0; totals.cached += tk.cached || 0; totals.written += tk.written || 0; }
    if (entry.kind === 'route') {
      if (entry.phase === 'plan' || entry.phase === 'final' || entry.phase === 'direct') team.lead = entry.profile;
      else if (Number.isInteger(entry.index)) {
        const st = team.step.get(entry.index) || {};
        team.step.set(entry.index, { ...st, profile: entry.profile, [entry.phase === 'review' ? 'reviewer' : 'builder']: entry.profile });
      }
    }
    if (entry.quick) return; // already on screen: quick replies stream in as they are written
    if (flags.json) { stdout.write(JSON.stringify(entry) + '\n'); return; }
    if (live && (entry.kind === 'result' || entry.kind === 'blocked')) print(teamSummary());
    const draw = () => renderEntry(entry, { color, verbose: flags.verbose, label, cols: tui.frameWidth(cols()) + 1, live });
    if (live && print.live) print.live(draw); else print(draw());
  };
  // The finished team, once, above the report: every package with who built it and who reviewed it.
  const teamSummary = () => {
    const pk = engine.view(cwd).job?.workflow?.packages || [];
    if (!pk.length) return [];
    const short = id => (id ? label(id).replace(/^Claude /, '') : '');
    const goalCols = Math.max(20, Math.min(120, cols() - 30));
    return ['', ...pk.map((p, i) => {
      const st = team.step.get(i) || {}, ok = p.status === 'done' || p.verified;
      const by = [short(st.builder), st.reviewer ? short(st.reviewer) : ''].filter(Boolean).join(c.gray(' → '));
      return '  ' + (ok ? c.green('✓') : c.yellow('•')) + ' ' + c.gray(String(i + 1).padStart(2)) + '  ' + tui.pad(tui.truncate(String(p.goal).replace(/`/g, ''), goalCols), goalCols) + '  ' + c.gray(by);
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
  const drawLive = (advance = false) => {
    if (!engine.isRunning()) { clearStatus(); return; }
    const f = liveUI.footer ? liveUI.footer() : null;
    const height = Math.max(8, (stdout.rows || stderr.rows || 40) - 1 - (f ? f.lines.length : 0));
    const p = tui.panel(engine.view(cwd), team, { tick: advance ? tick++ : tick, elapsed: Date.now() - began, c, cols: cols(), label, sel: liveUI.sel, open: liveUI.open, maxRows: height - 1 });
    const rows = ['', ...p];
    liveUI.pkRows = [-1, ...(p.pkRow || [])];
    clearStatus();
    let at = rows.length - 1;
    if (f) { at = rows.length + f.caretRow; rows.push(...f.lines); }
    const up = rows.length - 1 - at;
    stderr.write(rows.join('\n') + (up ? '\x1b[' + up + 'A' : '') + (f ? '\r' + (f.caretCol ? '\x1b[' + f.caretCol + 'C' : '') : '') + (liveUI.mouse ? require('./mouse').ASK_POSITION : ''));
    panelRows = rows.length; panelAt = at;
  };
  liveUI.redraw = () => drawLive(false);
  const timer = live ? setInterval(() => drawLive(true), 100) : null;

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
        totals.messages++;
        const want = what === 'chat' && overrides.pick ? CHAT_MODEL : overrides.lead || flags.lead;
        const preference = want && settingsNow().profiles.some(p => p.id === want) ? want : 'auto';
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

  // Small talk: one lean call to the cheapest Claude model, streamed as it is written. null when none can take it.
  const quickLib = deps.quick || require('./quick');
  async function quick(text, recent = [], signal, pick = null) {
    const v = engine.view(cwd);
    let profile = quickLib.pickProfile(cfg.profiles, v.accounts || {});
    if (pick) { overrides.pick = pick; profile = settingsNow().profiles.find(p => p.id === CHAT_MODEL); if (profile?.cli !== 'claude') return null; }
    if (!profile) return null;
    let frame = 0, started = false, col = 0, shown = '';
    const W = tui.frameWidth(cols()) - 1;
    const spin = live ? setInterval(() => { if (!started) { stderr.write('\r\x1b[2K' + tui.star(frame++, c) + ' ' + tui.shimmer('Thinking…', frame, c)); } }, 80) : null;
    const write = chunk => {
      const out = s2 => { shown += s2; stdout.write(s2); };
      if (!started) { started = true; if (live) stderr.write('\r\x1b[2K'); out('\n' + c.accent('●') + ' '); col = 2; }
      for (const word of chunk.split(/(\s+)/)) {
        if (!word) continue;
        if (/\n/.test(word)) { out('\n  '); col = 2; continue; }
        if (/^\s+$/.test(word)) { if (col > 2) { out(' '); col++; } continue; }
        if (col + tui.width(word) > W) { out('\n  '); col = 2; }
        out(word); col += tui.width(word);
      }
    };
    let r = null;
    try { r = await quickLib.quickReply({ profile, text, cwd, recent, signal, onText: write }); }
    finally { if (spin) { clearInterval(spin); if (!started) stderr.write('\r\x1b[2K'); } }
    if (!r) return null;
    if (!started) write(r.text);
    stdout.write('\n');
    print.remember(() => renderEntry({ kind: 'agent', text: r.text }, { color, label, cols: tui.frameWidth(cols()) + 1, live: true }).slice(0, -1));
    totals.messages++; totals.fresh += r.tokens.read; totals.cached += r.tokens.cached; totals.written += r.tokens.written;
    const all = r.tokens.read + r.tokens.cached;
    print(['', c.gray('  ' + (r.ms / 1000).toFixed(1) + 's · ' + tui.compact(all) + ' tokens · ' + label(r.profile).replace(/^Claude /, ''))]);
    engine.addLog?.(cwd, { kind: 'user', text, quick: true });
    engine.addLog?.(cwd, { kind: 'agent', profile: r.profile, text: r.text, quick: true });
    return r;
  }

  // In a session, Esc or Ctrl-C stops the run; a second Ctrl-C while stopping quits.
  const interrupt = hard => {
    if (stopping && hard) { onSigint(); return; }
    if (stopping) return;
    stopping = true;
    clearStatus();
    print([c.yellow('  ⎋ Interrupted.') + c.gray(' Stopping after the current step is saved; /resume continues it.')]);
    engine.stop();
  };

  try {
    for (const p of cfg.problems) print([c.yellow('! ' + p)]);
    // /connect, /agents and /config write ~/.dualcode/settings.json, then read every settings file again.
    const settingsIO = {
      save: patch => require('./config').saveOwn(home(env), patch),
      reload: () => { conf = loadConfig(cwd, { env, dualcodeHome: home(env) }); return settingsNow(); },
      conf: () => conf
    };
    if (cmd === 'session') return finish(await session({ global, repaint, exec, quick, engine, cwd, cfg, settingsIO, flags, io, c, print, stdin, stdout, interrupt, totals, overrides, liveUI }));
    if (cmd === 'run' && !flags.chat && !flags.team && tui.intent(task) === 'small' && await quick(task)) return finish(0);
    return finish(await exec(cmd === 'run' ? (flags.chat ? 'chat' : flags.team ? 'run' : tui.intent(task) === 'task' ? 'run' : 'chat') : cmd, task));
  } catch (e) {
    print([c.red('✖ ' + (e.message || e))]);
    return finish(1);
  }
}

// ——— the interactive session ———
function accountName(p, CLI_INFO) {
  const n = /[-_](\d+)\/?$/.exec(String(p.account).split(':').slice(1).join(':'))?.[1];
  return (CLI_INFO[p.cli]?.label || p.cli) + (n ? ' ' + n : '');
}

// One question on the terminal, for the plan approval. Resolves null when stdin closes.
function ask(io, question) {
  if (io.ask) return io.ask(question);
  const readline = require('node:readline');
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: io.stdin || process.stdin, output: io.stdout || process.stdout, terminal: true });
    let done = false;
    rl.question(question, a => { done = true; rl.close(); resolve(a); });
    rl.on('close', () => { if (!done) resolve(null); });
  });
}

// The wordmark: three rows of block glyphs, tinted left to right.
const LOGO = [
  ['▛▀▖', '▌ ▌', '▞▀▖', '▌  ', '', '▞▀▖', '▞▀▖', '▛▀▖', '▛▀▘'],
  ['▌ ▌', '▌ ▌', '▛▀▌', '▌  ', '', '▌  ', '▌ ▌', '▌ ▌', '▛▀ '],
  ['▙▄▘', '▝▄▘', '▌ ▌', '▙▄▖', '', '▝▄▘', '▝▄▘', '▙▄▘', '▙▄▖']
];
const LOGO_TINTS = [75, 75, 111, 111, 147, 141, 177, 176, 211, 210];
function logo(c) {
  return LOGO.map(row => {
    const line = row.join(' ');
    if (c.accent('x') === 'x') return line;
    return [...line].map((ch, i) => (ch === ' ' ? ch : '\x1b[38;5;' + LOGO_TINTS[Math.min(LOGO_TINTS.length - 1, Math.floor((i / line.length) * LOGO_TINTS.length))] + 'm' + ch)).join('') + '\x1b[39m';
  });
}

function banner({ cfg, cwd, engine, c, cols, store, pick }) {
  const { CLI_INFO } = require('../profiles');
  const models = require('../models');
  const accounts = new Map(), counts = new Map();
  for (const p of cfg.profiles.filter(x => x.enabled && x.id !== CHAT_MODEL)) {
    const name = accountName(p, CLI_INFO);
    if (!accounts.has(name)) accounts.set(name, []);
    // A profile without a model runs the CLI's own default: show that model's name, not the profile id.
    accounts.get(name).push(p.model || (p.cli === 'codex' && models.codexDefault(p.configDir || '')?.model) || p.id);
    const cached = p.cli === 'claude' ? models.CLAUDE.length : store?.get?.('dualcode.models.' + p.cli)?.models?.length;
    if (cached) counts.set(name, cached);
  }
  let homeDir = os.homedir();
  try { homeDir = fs.realpathSync(homeDir); } catch {}
  let where = cwd;
  try { where = fs.realpathSync(cwd); } catch {}
  if (where === homeDir || where.startsWith(homeDir + path.sep)) where = '~' + where.slice(homeDir.length);
  // Four layouts: the block wordmark from 42 columns, a one-line title below that; text wraps or shortens to fit.
  const inner = tui.frameWidth(cols) - 4, rows = [];
  if (inner >= 44) { const l = logo(c); rows.push(l[0], l[1], l[2] + '   ' + c.gray('v' + pkg.version), ''); }
  else if (inner >= 35) { const l = logo(c); rows.push(...l, c.gray('v' + pkg.version), ''); }
  else rows.push(c.accent('✻ ') + c.bold('DualCode') + c.gray(' v' + pkg.version), '');
  rows.push(inner >= 52 ? c.bold('Welcome to DualCode') + c.gray(' · your coding CLIs as one team') : c.bold('Welcome to DualCode'));
  rows.push(c.gray(tui.tail((inner >= 30 ? 'cwd: ' : '') + where, inner)), '');
  for (const [name, list] of accounts) {
    const more = counts.get(name) > new Set(list).size ? ' · ' + counts.get(name) + ' models' : '';
    rows.push(c.green('● ') + name + (inner >= name.length + 12 ? '  ' + c.gray([...new Set(list)].join(' · ') + more) : ''));
  }
  rows.push('', c.gray('chat model: ') + c.accent(pick ? pick.group + ' · ' + pick.label + (pick.effort ? ' (' + pick.effort + ')' : '') : 'auto') + c.gray(inner >= 60 ? '  · /model to change' : ''));
  if (!accounts.size) rows.push(c.yellow('No coding CLI connected yet.'), c.accent('/connect') + c.gray(inner >= 50 ? ' adds Claude Code, Codex, Qwen, Antigravity…' : ' adds one'));
  else rows.push(c.accent('/connect') + c.gray(inner >= 66 ? ' to add Claude Code, Codex, Qwen, Antigravity… with your own plan' : inner >= 36 ? ' to add a provider' : ''));
  const out = ['', ...tui.card(rows, c, cols)];
  const W = tui.frameWidth(cols);
  const tip = W >= 50 ? tui.wrap('Tips: ask a question for a quick answer · describe a task and the team plans, builds and reviews it', W - 2, '  ', '  ').map(l => c.gray(l)) : [];
  const keys = [[c.accent('/'), 'commands'], [c.accent('/connect'), 'providers'], [c.accent('@'), 'files'], [c.accent('!'), 'shell'], [c.accent('#'), 'rules'], [c.accent('shift+tab'), 'modes'], [c.accent('/help'), '']]
    .map(([k, d]) => k + (d ? c.gray(' ' + d) : ''));
  out.push('', ...tip, ...tui.flow(keys, W, c.gray(' · ')));
  const v = engine.view(cwd);
  if (v.job && !v.job.finished && !engine.isRunning?.()) out.push('', '  ' + c.yellow('Open task: ') + tui.truncate(v.job.goal, cols - 40) + c.gray('  /resume · /close'));
  out.push('');
  return out;
}

const MODES = ['auto', 'team', 'plan', 'chat'];
// Each mode's line for the status bar, longest first; the bar uses the longest that fits.
const MODE_TEXT = {
  auto: ['◆ auto', 'questions answered, tasks go to the team', 'gray'],
  team: ['⏵⏵ team mode', 'every message is planned, built and reviewed', 'accent'],
  plan: ['⏸ plan mode', 'the plan waits for your yes before building', 'yellow'],
  chat: ['? chat mode', 'answers only, no changes to files', 'cyan']
};
const modeLines = (m, c) => { const [name, what, col] = MODE_TEXT[m]; const n = c[col](name); return [n + c.gray(' · ' + what + ' · shift+tab to switch'), n + c.gray(' · ' + what), n + c.gray(' · shift+tab'), n]; };
const MODE_LINE = Object.fromEntries(Object.keys(MODE_TEXT).map(m => [m, c => modeLines(m, c)[1]]));
const PLACEHOLDERS = ['Try "fix the failing tests"', 'Try "/connect" to add a provider', 'Try "how does routing work?"', 'Try "add a dark mode toggle"', 'Try "review my changes"', 'Try "/usage"', 'Try "@src/ explain this folder"'];

async function session({ global, repaint, exec, quick, engine, cwd, cfg, settingsIO = {}, flags, io, c, print, stdin, stdout, interrupt, totals, overrides, liveUI = null }) {
  const editor = require('./editor'), commands = require('./commands');
  const state = { mode: flags.chat ? 'chat' : flags.team ? 'team' : flags.approvePlan ? 'plan' : 'auto', lead: '', eco: '' };
  let armed = false, leaving = false, turn = 0;
  // The chat model from /model, remembered across sessions while its account is still set up.
  const saved = global?.get?.('cli.chatModel', null);
  if (saved && cfg.profiles.some(p => p.enabled && p.account === saved.account)) state.pick = saved;
  const history = [], recent = [], cols = () => Math.max(20, stdout.columns || 100);
  const showBanner = () => (print.live ? print.live(() => banner({ cfg, cwd, engine, c, cols: cols(), store: global, pick: state.pick })) : print(banner({ cfg, cwd, engine, c, cols: cols(), store: global, pick: state.pick })));
  showBanner();
  engine.refreshUsage?.(false)?.catch?.(() => {});

  // Usage on the right of the status bar: the busiest window of each signed-in account, long and short forms.
  const usageLines = () => {
    const { CLI_INFO } = require('../profiles');
    const v = engine.view(cwd), seen = new Set(), parts = [];
    for (const p of v.profiles || []) {
      if (!p.enabled || seen.has(p.account)) continue;
      seen.add(p.account);
      const ws = (v.accounts?.[p.account]?.windows || []).filter(w => Number.isFinite(w.usedPercent));
      if (!ws.length) continue;
      const pct = Math.round(Math.max(...ws.map(w => w.usedPercent)));
      const col = pct >= 90 ? c.red : pct >= 70 ? c.yellow : c.gray;
      const name = accountName(p, CLI_INFO).replace(/^Claude Code/, 'Claude');
      parts.push([c.gray(name + ' ') + col(pct + '%'), col(pct + '%')]);
    }
    return parts.length ? [parts.map(p => p[0]).join(c.gray(' · ')), parts.map(p => p[1]).join(c.gray(' · '))] : [''];
  };

  // Messages typed while something runs that wait for it to finish (commands, shell lines, the next chat message).
  const queued = [];
  // While something runs the input stays live, as in Claude Code: text goes to the team as a note (to the package picked
  // with ↑↓ or a click, else to the whole team) and reaches it at its next step; commands queue until the run ends.
  // ↑↓ with an empty input pick a package, ⏎ opens it to show what its agent is doing; esc closes it, then interrupts.
  const whileRunning = async (fn, { input = true } = {}) => {
    const raw = !!stdin.isTTY && typeof stdin.setRawMode === 'function';
    const ctl = new AbortController();
    const ui = input && raw && liveUI ? liveUI : null;
    const mouse = require('./mouse');
    const model = ui ? editor.createModel({ history, suggest: commands.suggest(cwd) }) : null;
    const twice = mouse.clicker();
    let held = '', heldTimer = null;
    const pasteState = { paste: null };
    const packages = () => engine.view(cwd).job?.workflow?.packages || [];
    const stop = hard => { ctl.abort(); interrupt(hard); };
    const send = text => {
      history.push(text);
      if (text.startsWith('#')) {
        const rule = text.replace(/^#+\s*/, '');
        if (rule) { commands.remember(cwd, rule); print([c.cyan('  # ') + rule + c.gray('  · saved to .dualcode/RULES.md')]); }
        return;
      }
      const job = engine.live?.(cwd);
      if (job?.workflow && !text.startsWith('/') && !text.startsWith('!')) {
        const index = ui.sel >= 0 && job.workflow.packages[ui.sel] ? ui.sel : null;
        job.notes = (job.notes || []).filter(n => !n.done).concat({ text: text.slice(0, 2000), index, at: Date.now() }).slice(-20);
        print([c.accent('  ↳ ') + c.gray('Note for ' + (index == null ? 'the team' : 'package ' + (index + 1)) + ': ') + tui.truncate(text, cols() - 30) + c.gray('  · its next step reads it')]);
        return;
      }
      queued.push(text);
      print([c.gray('  ⧗ Queued: ') + tui.truncate(text, cols() - 30) + c.gray('  · runs when this is done')]);
    };
    const pick = dir => {
      const n = packages().length;
      if (!n) return false;
      ui.sel = ui.sel < 0 ? (dir > 0 ? 0 : n - 1) : Math.max(0, Math.min(n - 1, ui.sel + dir));
      if (ui.open >= 0) ui.open = ui.sel;
      return true;
    };
    const onToken = k => {
      const name = k.name || (k.seq ? editor.SEQ[k.seq] : '') || ({ '\r': 'enter', '\x03': 'ctrl-c' })[k.ch] || '';
      const empty = !model.m.text, listOpen = model.m.listOpen && model.m.list?.length;
      if (name === 'escape') {
        if (!empty || listOpen) { model.press(k); return; }
        if (ui.open >= 0) { ui.open = -1; return; }
        if (ui.sel >= 0) { ui.sel = -1; return; }
        stop(false); return;
      }
      if (empty && !listOpen && (name === 'up' || name === 'down') && pick(name === 'down' ? 1 : -1)) return;
      if (empty && name === 'enter' && ui.sel >= 0) { ui.open = ui.open === ui.sel ? -1 : ui.sel; return; }
      const r = model.press(k);
      if (r?.interrupt) stop(true);
      else if (r?.submit !== undefined && r.submit.trim()) send(r.submit.trim());
    };
    const onMouse = e => {
      if ((e.button === 'up' || e.button === 'down') && e.press) return pick(e.button === 'down' ? 1 : -1);
      if (e.button !== 'left' || !e.press || !ui.top) return false;
      const i = ui.pkRows[e.y - ui.top];
      if (!Number.isInteger(i) || i < 0) return false;
      // A click picks the package; a second click (or a click on the picked one) opens or closes it.
      if (twice(i) || ui.sel === i) ui.open = ui.open === i ? -1 : i;
      ui.sel = i;
      return true;
    };
    const onKey = d => {
      if (!ui) { const k = String(d); if (k === '\x1b' || k === '\x03') stop(k === '\x03'); return; }
      // Mouse reports and position replies come whole; take them out first so they never join a held key.
      const parsed = mouse.parse(String(d));
      if (parsed.position) ui.top = parsed.position.row - ui.at();
      for (const e of parsed.mouse) onMouse(e);
      if (!parsed.rest) { if (parsed.mouse.length) ui.redraw(); return; }
      clearTimeout(heldTimer);
      let data = held + parsed.rest; held = '';
      // A key's escape sequence can arrive in two reads; hold a lone tail briefly (a lone Esc still interrupts).
      if (data && /\x1b(?:\[[<0-9;]*|O)?$/.test(data) && !pasteState.paste) {
        const cut = data.lastIndexOf('\x1b');
        held = data.slice(cut); data = data.slice(0, cut);
        heldTimer = setTimeout(() => { const h = held; held = ''; for (const k of editor.keys(h, pasteState)) onToken(k); ui.redraw(); }, 40);
      }
      if (data) for (const k of editor.keys(data, pasteState)) onToken(k);
      ui.redraw();
    };
    let rt = null;
    const onResize = () => { clearTimeout(rt); rt = setTimeout(() => { repaint(); ui?.redraw(); }, 60); };
    if (ui) {
      Object.assign(ui, { sel: -1, open: -1, top: 0, mouse: true });
      ui.footer = () => {
        const n = packages().length, team = !!engine.live?.(cwd)?.workflow;
        const hint = ui.open >= 0 ? ['↑↓ other agents · ⏎ close · esc close', 'esc close'] : n ? ['↑↓ pick an agent · ⏎ open · type to message the team · esc interrupt', '↑↓ agents · esc interrupt', 'esc interrupt']
          : team ? ['type to message the team · esc interrupt', 'esc interrupt'] : ['type to queue a message · esc interrupt', 'esc interrupt'];
        return editor.render(model, { c, cols: cols(), prompt: '❯ ', accent: 'gray',
          placeholder: ui.sel >= 0 ? 'Message package ' + (ui.sel + 1) + '…' : team ? 'Message the team…' : 'Queue a message…',
          status: hint.map(h => c.gray('  ' + h)), right: [''] });
      };
      stdout.write('\x1b[?2004h' + mouse.ON);
    }
    if (raw) { stdin.setRawMode(true); stdin.on('data', onKey); stdin.resume(); }
    stdout.on?.('resize', onResize);
    try { return await fn(ctl.signal); } finally {
      clearTimeout(rt); clearTimeout(heldTimer); stdout.off?.('resize', onResize);
      if (ui) { ui.footer = null; ui.mouse = false; ui.sel = -1; ui.open = -1; ui.top = 0; stdout.write(mouse.OFF + '\x1b[?2004l'); }
      if (raw) { stdin.off('data', onKey); stdin.setRawMode(false); stdin.pause(); }
    }
  };
  const lastAnswer = () => { const log = engine.log?.(cwd) || []; for (let i = log.length - 1; i >= 0; i--) if (log[i].kind === 'agent' || log[i].kind === 'result') return log[i].text; return ''; };
  // A run that stopped on calls needing approval: show them, offer to allow them, and continue when allowed.
  const afterRun = async () => {
    const v = engine.view(cwd);
    if (!v.job?.denied?.length) return;
    // Blocked: allowing continues the task. Finished anyway: allowing only helps the next task.
    if (await require('./permissions').offer(ctx, v.job.denied, { resume: !!v.canResume }) && v.canResume) await ctx.exec('resume');
  };
  const run = async (what, text, opts = {}) => {
    Object.assign(overrides, { approvePlan: !!opts.approvePlan || state.mode === 'plan', eco: state.eco, lead: state.lead, pick: state.pick });
    const t0 = Date.now();
    const code = await whileRunning(() => exec(what, text));
    totals.ms += Date.now() - t0;
    if (what === 'chat') totals.chats++; else if (what === 'run') totals.tasks++;
    if (text && (what === 'chat' || what === 'run')) { recent.push({ role: 'user', text }); const a = lastAnswer(); if (a) recent.push({ role: 'assistant', text: a.slice(0, 400) }); }
    print(['']);
    if (what === 'run') await afterRun();
    return code;
  };
  const say = async text => {
    const route = state.mode === 'chat' ? 'chat' : state.mode === 'team' || state.mode === 'plan' ? 'run' : tui.intent(text);
    if (route === 'small' && quick) {
      const t0 = Date.now();
      const r = await whileRunning(signal => quick(text, recent, signal, state.pick), { input: false });
      totals.ms += Date.now() - t0;
      if (r) { totals.quick++; recent.push({ role: 'user', text }, { role: 'assistant', text: r.text }); print(['']); return; }
    }
    await run(route === 'task' || route === 'run' ? 'run' : 'chat', text);
  };

  const ctx = {
    recent,
    engine, cwd, c, print, state, totals, accountName, cols, stdin, stdout, store: global, get cfg() { return { ...cfg, eco: state.eco || cfg.eco }; }, get conf() { return settingsIO.conf ? settingsIO.conf() : { get: () => undefined, sources: [], problems: [] }; },
    save: patch => settingsIO.save(patch),
    reload: () => { if (settingsIO.reload) cfg = settingsIO.reload(); engine.refreshUsage?.(false)?.catch?.(() => {}); },
    exec: (what, text, opts) => (what === 'run' || what === 'chat' ? run(what, text, opts)
      : whileRunning(() => exec(what, text)).then(async r => { print(['']); if (what === 'resume' || what === 'approve') await afterRun(); return r; })),
    run: name => commands.find(name).run(ctx, ''),
    setMode: m => { state.mode = m; print([c.gray('  ') + MODE_LINE[m](c)]); },
    leave: () => { leaving = true; },
    clearScreen: () => { print.reset ? print.reset() : stdout.write('\x1b[2J\x1b[3J\x1b[H'); showBanner(); }
  };

  const readOne = io.readEntry
    ? () => io.readEntry({ stdin, stdout, c }, c.accent('❯ '), history)
    : () => editor.prompt({
      stdin, stdout, c, history, suggest: commands.suggest(cwd), ticker: 1000,
      decorate: m => ({
        prompt: m.text.startsWith('!') ? '! ' : m.text.startsWith('#') ? '# ' : '❯ ',
        accent: m.text.startsWith('!') ? 'magenta' : m.text.startsWith('#') ? 'cyan' : state.mode === 'plan' ? 'yellow' : state.mode === 'team' ? 'accent' : 'gray',
        placeholder: PLACEHOLDERS[turn % PLACEHOLDERS.length],
        hint: m.text === '?' ? commands.SHORTCUTS.slice(0, 7).map(([k, d]) => c.accent(k) + c.gray(' ' + d)).join(c.gray(' · ')) : m.text.startsWith('!') ? c.magenta('! shell mode') + c.gray(' · runs in ' + path.basename(cwd)) : m.text.startsWith('#') ? c.cyan('# remember') + c.gray(' · saved to .dualcode/RULES.md, every agent reads it') : '',
        status: settingsIO.conf?.()?.get('fullAccess') === true ? modeLines(state.mode, c).map(l => c.red('⚠ full access') + c.gray(' · ') + l) : modeLines(state.mode, c), right: (() => {
          const m = state.pick ? state.pick.label + (state.pick.effort ? ' ' + state.pick.effort : '') : 'auto model';
          return usageLines().flatMap(u => (u ? [c.accent(m) + c.gray(' · ') + u, u] : [c.accent(m)])).concat(c.accent(state.pick ? state.pick.label : ''));
        })()
      }),
      onMode: () => { state.mode = MODES[(MODES.indexOf(state.mode) + 1) % MODES.length]; },
      onClear: () => { print.reset ? print.reset() : stdout.write('\x1b[2J\x1b[3J\x1b[H'); showBanner(); },
      onResize: repaint
    }).then(r => (r.submit !== undefined ? { line: r.submit } : r.interrupt ? { interrupt: true, had: false } : r));

  // Your message, set on a soft band like a chat bubble.
  const echo = (text, mark = '❯') => print.live ? print.live(() => band(text, mark)) : print(band(text, mark));
  const band = (text, mark) => {
    const W = tui.frameWidth(cols()), lines = text.split('\n');
    const shown = lines.slice(0, 6).map((l, i) => c.band(' ' + tui.pad((i ? '  ' : c.gray(mark) + ' ') + tui.truncate(l, W - 5), W - 2) + ' '));
    if (lines.length > 6) shown.push(c.band(' ' + tui.pad(c.gray('  … ' + (lines.length - 6) + ' more lines'), W - 2) + ' '));
    return shown;
  };

  for (;;) {
    if (leaving) { print([c.gray('  Bye.')]); return 0; }
    const got = queued.length ? { line: queued.shift() } : await readOne();
    if (got.eof) { print([c.gray('  Bye.')]); return 0; }
    if (got.interrupt) {
      if (got.had) { armed = false; continue; }
      if (armed) { print([c.gray('  Bye.')]); return 0; }
      armed = true; print([c.gray('  Press Ctrl-C again to leave, or type /exit.')]); continue;
    }
    armed = false;
    const text = got.line.trim();
    if (!text) continue;
    turn++;
    if (text === '?') { const h = commands.help(c, cols()); print(h.slice(h.findIndex(l => /Shortcuts/.test(l)) - 1)); continue; }
    if (text.startsWith('!')) {
      const cmd = text.slice(1).trim();
      echo(cmd, '!');
      if (cmd) { const r = require('node:child_process').spawnSync(process.env.SHELL || (process.platform === 'win32' ? 'cmd.exe' : 'sh'), [process.platform === 'win32' ? '/c' : '-c', cmd], { cwd, stdio: 'inherit' }); if (r.status) print([c.gray('  exit ' + r.status)]); }
      print(['']); continue;
    }
    if (text.startsWith('#')) {
      const rule = text.replace(/^#+\s*/, '');
      if (rule) { const file = commands.remember(cwd, rule); echo(rule, '#'); print([c.green('  ✓ ') + c.gray('Saved to ' + path.relative(cwd, file) + '. Every agent reads it on the next task.'), '']); }
      continue;
    }
    if (!text.startsWith('/')) { echo(text); await say(text); continue; }
    const word = text.split(/\s+/)[0].slice(1), rest = text.slice(word.length + 1).trim();
    const cmd = commands.find(word) || ({ q: 'exit', '?': 'help', task: 'team' }[word] && commands.find({ q: 'exit', '?': 'help', task: 'team' }[word]));
    if (!cmd) { print([c.yellow('  Unknown command /' + word + '. /help lists them.')]); continue; }
    echo(text);
    try { await cmd.run(ctx, rest); } catch (e) { print([c.red('  ✖ ' + (e.message || e))]); }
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

module.exports = { main, parseArgs, HELP, projectKey, banner, logo };
