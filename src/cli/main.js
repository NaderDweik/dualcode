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
  dualcode queue             Run the tasks lined up with /queue, waiting for resets
  dualcode audit [--since d] Every task in this folder as markdown (--json for JSON lines)
  dualcode dashboard         Your numbers as a local web page
  dualcode demo [--cast f]   A 30-second tour of a team task (no model calls)
  dualcode mcp               Serve DualCode to MCP clients (Claude Desktop, Cursor, Zed…)
  dualcode bench             Where the time goes on this machine (no model calls)
  dualcode watch             Follow the run in this folder from another terminal
  dualcode ci                Review this branch before a push (exit 1 on a blocking bug)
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
  --budget <tokens>   Stop the task once it has used this many tokens (100k, 1.5m)
  --screen-reader     Plain output for screen readers: no redraws, no animation
  -c, --continue      Open a session and continue the open task or the last conversation
  -r, --resume        Open a session and pick a conversation to continue (--resume=word filters)
  -p, --print         Run the task and print only the answer (for scripts and CI)
  --output-format F   With -p: text, json (one result object) or stream-json (every step, then the result)
  --classic           Inline mode: no full screen (drag-to-copy and scrollback are then the terminal's)
  -v, --verbose       Also print tool calls and commands
  --json              Print log entries as JSON lines
  --no-color          Plain text
  -h, --help          This help
  -V, --version       Version

The team comes from your editor's DualCode settings (VS Code, Cursor, Windsurf, VSCodium) and ~/.dualcode/settings.json.
The task can also come on stdin: git diff | dualcode "review this"`;

const COMMANDS = new Set(['resume', 'approve', 'status', 'undo', 'close', 'update', 'help', 'version', 'ci', 'watch', 'queue', 'bench', 'mcp', 'demo', 'dashboard', 'audit']);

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
    else if (a === '--budget') { flags.budget = tokensOf(value()); if (!flags.budget) throw new Error('--budget needs a token count, like 100k or 1.5m.'); }
    else if (a === '--team') flags.team = true;
    else if (a === '--approve-plan') flags.approvePlan = true;
    else if (a === '-C' || a === '--cwd') flags.cwd = value();
    else if (a === '--eco') { flags.eco = value(); if (!['max', 'balanced', 'eco'].includes(flags.eco)) throw new Error('--eco is max, balanced or eco.'); }
    else if (a === '--lead') flags.lead = value();
    else if (a === '--screen-reader') flags.screenReader = true;
    else if (a === '--classic') flags.classic = true;
    else if (a === '--at') flags.at = Number(value());
    else if (a === '-c' || a === '--continue') flags.continue = true;
    else if (a === '-r' || a === '--resume') flags.resume = '';
    else if (a.startsWith('--resume=')) flags.resume = a.slice(9);
    else if (a === '-p' || a === '--print') flags.print = true;
    else if (a === '--output-format' || a.startsWith('--output-format=')) { flags.print = true; flags.format = a.includes('=') ? a.split('=')[1] : value(); if (!['text', 'json', 'stream-json'].includes(flags.format)) throw new Error('--output-format is text, json or stream-json.'); }
    else if (a === '--cast') flags.cast = value();
    else if (a === '--since') { flags.since = Date.parse(value()); if (Number.isNaN(flags.since)) throw new Error('--since takes a date, like 2026-12-01.'); }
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
// "100k", "1.5m", "80000" → a token count; 0 when it is not one.
function tokensOf(v) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([km]?)\s*$/i.exec(String(v || ''));
  return m ? Math.round(Number(m[1]) * ({ k: 1e3, m: 1e6 }[m[2].toLowerCase()] || 1)) : 0;
}
// Every token a task has used so far, the same count the report shows as "tokens read" plus what was written.
function taskTokens(job) {
  let n = 0;
  for (const t of Object.values(job?.cost?.tokens || {})) n += (t.input || 0) + (t.cacheRead || 0) + (t.cacheWrite || 0) + (t.output || 0);
  return n;
}

async function main(argv, io = {}, deps = {}) {
  const stdout = io.stdout || process.stdout, stderr = io.stderr || process.stderr, stdin = io.stdin || process.stdin, env = io.env || process.env;
  if (argv[0] === '__lmstudio') { await require('../lmstudio-cli').main(argv.slice(1)); return 0; }
  let args;
  try { args = parseArgs(argv); } catch (e) { stderr.write(e.message + '\n'); return 2; }
  const { flags } = args;
  if (args.cmd === 'help') { stdout.write(HELP + '\n'); return 0; }
  if (args.cmd === 'version') { stdout.write('dualcode ' + pkg.version + '\n'); return 0; }
  // -p / --print: run the task with no screen output and print only the answer (text), one JSON object (json),
  // or every log entry as a JSON line and then the result (stream-json). For scripts and CI, as with claude -p.
  if (flags.print && !io.tap) {
    const fmt = flags.format || 'text', t0 = Date.now(), got = [];
    const sink = { isTTY: false, columns: 100, write: () => true, on() {}, once() {}, off() {}, removeListener() {} };
    const tap = e => { got.push(e); if (fmt === 'stream-json') stdout.write(JSON.stringify(e) + '\n'); };
    const code = await main(argv, { ...io, stdout: sink, stderr: flags.verbose ? stderr : sink, tap }, deps);
    const last = [...got].reverse().find(e => ['agent', 'result', 'blocked'].includes(e.kind) && e.text);
    const errors = got.filter(e => e.kind === 'error').map(e => e.text);
    const usage = { input_tokens: 0, cached_tokens: 0, output_tokens: 0 };
    for (const e of got) { const t = e.cost?.tokens || e.tokens; if (t) { usage.input_tokens += t.read || 0; usage.cached_tokens += t.cached || 0; usage.output_tokens += t.written || 0; } }
    const result = last?.text || '', isError = code !== 0 || (!result && errors.length > 0);
    if (fmt === 'text') { if (result) stdout.write(result.replace(/\s+$/, '') + '\n'); if (isError && errors.length) stderr.write(errors.at(-1) + '\n'); }
    else stdout.write(JSON.stringify({ type: 'result', subtype: isError ? 'error' : 'success', is_error: isError, result, exit_code: code, duration_ms: Date.now() - t0,
      models: [...new Set(got.map(e => e.profile).filter(Boolean))], usage, ...(errors.length ? { errors } : {}) }) + '\n');
    return code;
  }

  const color = flags.color ?? (!!stdout.isTTY && !env.NO_COLOR && !flags.json);
  const c = palette(color);
  if (args.cmd === 'update') {
    if (!env.DUALCODE_SELF) { stdout.write('This copy runs from source. Update it with git pull, or install the binary:\n  curl -fsSL https://naderdweik.com/dualcode/install.sh | bash\n'); return 0; }
    try {
      const upd = require('./update'), ui = upd.drawer({ stream: stderr, c, cap: require('./fx').caps({ env, stream: stderr }), live: !!stderr.isTTY && !flags.json });
      let r;
      try { r = await (deps.update || upd.update)({ current: pkg.version, say: ui.say, progress: ui.progress }); } finally { ui.done(); }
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
  // -c / -r open the session and continue there (the task, if any, is sent after it).
  const interactive = !args.cmd && tty && !flags.print && (!task || flags.continue || flags.resume !== undefined);
  if (!args.cmd && !task && !interactive) { stdout.write((flags.chat ? 'Write a question after --chat.\n\n' : '') + HELP + '\n'); return flags.chat ? 2 : 0; }
  const cmd = interactive ? 'session' : args.cmd || 'run';

  // ——— settings and stores ———
  const { buildSettings } = require('../settings');
  let conf = loadConfig(cwd, { env, dualcodeHome: home(env) });
  // Choices made inside a session (/model, /eco, plan mode) for the next run only.
  const overrides = {};
  const totals = { messages: 0, quick: 0, chats: 0, tasks: 0, ms: 0, fresh: 0, cached: 0, written: 0 };
  const settingsNow = () => {
    // Subagent files in .claude/agents and .dualcode/agents join as custom roles (settings win on the same id).
    const agents = (() => { try { return deps.run || deps.createEngine ? [] : require('./custom').agentRoles(cwd); } catch { return []; } })();
    const get = agents.length ? key => (key === 'customRoles' ? [...(conf.get('customRoles') || []), ...agents.filter(a => !(conf.get('customRoles') || []).some(r => r?.id === a.id))] : conf.get(key)) : conf.get;
    const s = buildSettings(get, { trusted: true });
    s.problems = [...conf.problems, ...s.problems];
    require('../policy').apply(s, require('../policy').read(cwd, s.problems));
    if (flags.eco) s.eco = flags.eco;
    if (flags.approvePlan || overrides.approvePlan) s.approvePlan = true;
    if (overrides.eco) s.eco = overrides.eco;
    if (overrides.style) s.answerStyle = overrides.style;
    if (overrides.addDirs?.length) s.addDirs = [...new Set([...(s.addDirs || []), ...overrides.addDirs])];
    // The model picked with /model, as a profile on the same account (same sign-in, usage and limits).
    let pk = overrides.pick;
    // Picked on a CLI you have two accounts of: the signed-in one with the most room this time.
    if (pk?.accounts?.length > 1) {
      try {
        const st = engine.view(cwd).accounts || {}, used = a => Math.max(0, ...(st[a]?.windows || []).map(w => w.usedPercent || 0));
        const ok = pk.accounts.filter(a => st[a]?.connected !== false && s.profiles.some(p => p.account === a && p.enabled));
        const best = ok.sort((a, b) => used(a) - used(b))[0];
        if (best && best !== pk.account) pk = { ...pk, account: best, base: (s.profiles.find(p => p.account === best && p.cli === pk.cli && p.enabled) || {}).id };
      } catch {}
    }
    const base = pk && (s.profiles.find(p => p.id === pk.base && p.account === pk.account) || s.profiles.find(p => p.account === pk.account && p.enabled));
    if (base) s.profiles = [...s.profiles, { ...base, id: CHAT_MODEL, label: pk.group + ' · ' + pk.label, model: pk.model || base.model, effort: pk.effort || '' }];
    if (env.DUALCODE_SELF) s.profiles = s.profiles.map(p => (p.cli === 'lmstudio' && p.command === 'node' ? { ...p, command: process.execPath } : p));
    return s;
  };
  const cfg = settingsNow();
  // ——— motion and colour (fx.js): what this terminal can show, and the `motion` / `theme` settings ———
  const fx = require('./fx');
  const cap = fx.caps({ env, stream: stderr, setting: conf.get('motion'), theme: conf.get('theme') || 'auto' });
  if (!color) Object.assign(cap, { color: false, truecolor: false, motion: 0, images: null });
  c.fx = cap;
  const lightNow = on => { require('./render').setTheme({ light: on }); cap.light = on; Object.assign(c, palette(color), { fx: cap }); };
  if (cap.light) lightNow(true);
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
  // Each agent in its provider's colour.
  const cliOf = new Map(cfg.profiles.map(p => [p.id, p.cli]));
  const tint = id => fx.tintOf(cliOf.get(id));
  const CLI_NAME = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', antigravity: 'Antigravity', qwen: 'Qwen', lmstudio: 'LM Studio' };
  // Screen readers: plain lines in order, nothing redrawn in place, no motion (--screen-reader, "screenReader": true).
  const screenReader = !!(flags.screenReader || conf.get('screenReader') || env.DUALCODE_SCREEN_READER);
  if (screenReader) Object.assign(cap, { motion: 0, links: false });
  const live = !!stderr.isTTY && !flags.json && !screenReader;
  const cols = () => Math.max(20, (stdout.columns || stderr.columns || 100));
  // The live panel is drawn on stderr below the log and redrawn in place; anything printed clears it first.
  // panelAt: the row of the block the cursor was left on (the last row, or the caret in the input box under the panel).
  // lastRows: the block as last drawn, so the next frame rewrites only the lines that changed.
  let panelRows = 0, panelAt = 0, lastRows = null;
  const clearStatus = () => { lastRows = null; if (panelRows) { stderr.write('\r' + (panelAt ? '\x1b[' + panelAt + 'A' : '') + '\x1b[J'); panelRows = 0; panelAt = 0; } };
  // While a run is on screen the session can add an input box under the panel and pick a package to open.
  // footer() → { lines, caretRow, caretCol }; pkRows maps each block row to its package for clicks; top is the
  // block's first screen row (from the cursor-position reply), 0 when unknown.
  const liveUI = { footer: null, sel: -1, open: -1, pkRows: [], top: 0, mouse: false, at: () => panelAt, redraw: () => {} };
  // Everything printed is kept (the last 4000 lines) so a resize can repaint the screen cleanly.
  const transcript = [];
  const keep = lines => { transcript.push(...lines); if (transcript.length > 4000) transcript.splice(0, transcript.length - 4000); };
  const print = lines => { if (typeof lines === 'string') lines = lines.split('\n'); if (!lines?.length) return; clearStatus(); keep(lines); stdout.write(lines.join('\n') + '\n'); };
  // A function in the transcript is drawn again at the new width (the welcome card).
  const flat = () => transcript.flatMap(x => (typeof x === 'function' ? x() : [x]));
  const repaint = () => { panelRows = 0; panelAt = 0; const all = flat(); stdout.write('\x1b[2J\x1b[3J\x1b[H' + (all.length ? all.join('\n') + '\n' : '')); };
  print.live = fn => { transcript.push(fn); const lines = fn(); if (!lines.length) return; clearStatus(); stdout.write(lines.join('\n') + '\n'); };
  print.remember = fn => transcript.push(fn);
  print.reset = () => { transcript.length = 0; repaint(); };
  // Who did what, from the route entries: the lead, and per package its builder and reviewer.
  const team = { lead: '', step: new Map() };
  const seenErrors = [];
  // /race's live track and the live token counter (drawn in the run panel).
  const raceTrack = require('./racetrack').create(), meterShown = { value: 0, target: 0 };
  const onEntry = entry => {
    io.tap?.(entry);
    raceTrack.entry(entry);
    if (entry.kind === 'error') { seenErrors.push(entry.text); motion.glitchAt = Date.now(); }
    const tk = entry.cost?.tokens;
    if (tk) { totals.fresh += tk.read || 0; totals.cached += tk.cached || 0; totals.written += tk.written || 0; }
    if (entry.kind === 'route') {
      if (entry.phase === 'plan' || entry.phase === 'final' || entry.phase === 'direct') team.lead = entry.profile;
      else if (Number.isInteger(entry.index)) {
        const st = team.step.get(entry.index) || {};
        if (entry.phase === 'review' && st.builder && st.builder !== entry.profile) motion.handoffs.push({ from: st.builder, to: entry.profile, at: Date.now() });
        team.step.set(entry.index, { ...st, profile: entry.profile, [entry.phase === 'review' ? 'reviewer' : 'builder']: entry.profile });
      }
    }
    if (entry.quick) return; // already on screen: quick replies stream in as they are written
    if (flags.json) { stdout.write(JSON.stringify(entry) + '\n'); return; }
    if (live && (entry.kind === 'result' || entry.kind === 'blocked')) print(teamSummary());
    if (live && (entry.kind === 'result' || entry.kind === 'blocked' || entry.kind === 'error') && !entry.quick) { try { require('./sound').play(entry.kind === 'result' ? 'done' : entry.kind, { store: global, dir }); } catch {} }
    if (live && (entry.kind === 'result' || entry.kind === 'blocked')) setImmediate(() => { try { require('./replay').save(dir, engine.log(cwd), Date.now(), cwd); } catch { /* a replay is a nice-to-have */ } });
    const draw = () => renderEntry(entry, { color, verbose: flags.verbose, label, cols: tui.frameWidth(cols()) + 1, links: cap.links ? cwd : '', live, seen: renderSeen });
    if (live && print.live) print.live(draw); else print(draw());
    if (entry.kind === 'result' && !entry.quick) fxRun.last = { entry, models: new Set([team.lead, ...[...team.step.values()].flatMap(st => [st.builder, st.reviewer])].filter(Boolean)).size };
    if (live && entry.kind === 'result' && !entry.quick) { print(finishCard(entry)); showImages(entry.files); celebrate = true; }
  };
  // The finish card under a finished task: what shipped, what it touched, what it cost. Its border runs green to blue.
  let celebrate = false;
  const renderSeen = {};
  const finishCard = e => {
    const pk = engine.view(cwd).job?.workflow?.packages || [];
    const ok = pk.filter(p => p.status === 'done' || p.verified).length, cost = e.cost || {}, tk = cost.tokens, files = e.files?.length || 0;
    const head = c.bold(c.green('✔ ') + (pk.length ? 'Shipped · ' + ok + ' of ' + pk.length + ' package' + (pk.length === 1 ? '' : 's') + ' verified' : 'Done'));
    const facts = [files ? files + ' file' + (files === 1 ? '' : 's') + ' changed' : 'no files changed', require('./render').duration(cost.durationMs),
      tk ? '↓ ' + tui.compact(tk.read || 0) + ' read · ↑ ' + tui.compact(tk.written || 0) + ' written' : ''].filter(Boolean);
    const plans = (cost.accounts || []).map(a => a.label + ' ' + a.deltas.map(d => (d.reset ? d.label + ' reset' : '+' + d.delta + '% ' + d.label)).join(', '));
    const W = Math.min(tui.frameWidth(cols()) - 2, 74), inner = W - 4;
    // What the work is worth at API prices, against every step on Opus; the running total goes to /stats.
    const savedLib = require('./saved');
    const worth = savedLib.value(engine.view(cwd).job?.cost?.tokens, cfg.profiles, cfg.prices);
    if (worth) savedLib.record(global, worth);
    // Where the tokens went, by model, biggest first: "Sonnet 62% · Haiku 38%".
    const per = Object.entries(engine.view(cwd).job?.cost?.tokens || {}).map(([id, t]) => [label(id).replace(/^Claude /, ''), (t.input || 0) + (t.cacheRead || 0) + (t.cacheWrite || 0) + (t.output || 0)]).filter(x => x[1] > 0);
    const all = per.reduce((a, x) => a + x[1], 0);
    const split = per.length > 1 && all ? per.sort((a, b) => b[1] - a[1]).map(([n, v]) => n + ' ' + Math.round(v / all * 100) + '%').join(' · ') : '';
    const body = [head, c.gray(facts.join(' · ')), ...(split ? [c.gray('tokens by model: ' + split)] : []), ...(plans.length ? [c.gray(plans.join(' · '))] : []), ...(worth ? [c.green(savedLib.line(worth))] : [])];
    const edge = t => (cap.color ? fx.gradient(cap, t, [fx.GREEN, fx.ACCENT]) : c.gray(t));
    const side = right => (cap.color ? fx.paint(cap, right ? fx.ACCENT : fx.GREEN, '│') : c.gray('│'));
    return ['', '  ' + edge('╭' + '─'.repeat(W - 2) + '╮'), ...body.map(t => '  ' + side() + ' ' + tui.pad(tui.truncate(t, inner), inner) + ' ' + side(true)), '  ' + edge('╰' + '─'.repeat(W - 2) + '╯')];
  };
  // Pictures the team made or changed (screenshots, icons), shown in terminals that draw images (kitty, Ghostty, iTerm2, WezTerm).
  const showImages = files => {
    if (!cap.images) return;
    for (const f of (files || []).filter(x => x.status !== 'deleted' && /\.(png|jpe?g|gif|webp)$/i.test(x.path)).slice(0, 2)) {
      try {
        const bytes = fs.readFileSync(path.join(cwd, f.path));
        const esc = bytes.length < 4e6 ? fx.image(cap, bytes, { cells: Math.min(60, cols() - 6), png: /\.png$/i.test(f.path) }) : '';
        if (esc) { clearStatus(); stdout.write('\n  ' + esc + '\n' + c.gray('  ▣ ' + f.path) + '\n'); }
      } catch {}
    }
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
  const plugged = require('../plugins').load({ home: home(env), cwd, cfg: { projectPlugins: conf.get('projectPlugins') === true } }); // not a WORKSPACE_SAFE key: only your user settings turn it on
  require('../plugins').wire(hooks, plugged.plugins);
  if (!flags.json) for (const t of plugged.problems) stderr.write('! ' + t + '\n');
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
  let stopping = false, budgetTimer = null;
  const onSigint = () => {
    if (stopping) { clearStatus(); stderr.write('\n'); release(); (io.exit || process.exit)(130); return; }
    stopping = true;
    clearStatus();
    stderr.write(c.yellow('Stopping after the current step is saved. Press Ctrl-C again to quit now.') + '\n');
    engine.stop();
  };
  // SIGTERM (a closed terminal, kill) ends the process at once: stop the run, free the folder, leave.
  const onSigterm = () => { clearStatus(); engine.stop(); require('./quick').killAll(); release(); (io.exit || process.exit)(143); };
  if (!io.noSignals) { process.on('SIGINT', onSigint); process.on('SIGTERM', onSigterm); process.on('SIGHUP', onSigterm); }

  let tick = 0, began = Date.now();
  // Motion state for the panel: each package's activity (its heartbeat), when it finished (its pop), the plan gauges,
  // and the live edit stream.
  const motion = { beats: new Map(), sig: new Map(), doneAt: new Map(), wasDone: new Map(), stamps: new Map(), fails: new Map(), lastBeat: 0, gauges: [], lastGauge: 0, watch: null, handoffs: [], glitchAt: 0, trainX: 0 };
  const resetMotion = () => { for (const k of ['beats', 'sig', 'doneAt', 'wasDone', 'stamps', 'fails']) motion[k].clear(); motion.lastBeat = 0; motion.lastGauge = 0; motion.gauges = []; motion.handoffs = []; motion.glitchAt = 0; motion.trainX = 0; };
  const sample = (view, now) => {
    const pk = view.job?.workflow?.packages || [];
    if (now - motion.lastBeat >= 400) {
      motion.lastBeat = now;
      pk.forEach((p, i) => {
        const sig = String(p.tail || '') + String(p.report || ''), prev = motion.sig.get(i), b = motion.beats.get(i) || [];
        b.push(prev === undefined || !p.running ? 0 : sig !== prev ? Math.min(9, 2 + Math.round(Math.abs(sig.length - prev.length) / 30)) : 0);
        if (b.length > 16) b.shift();
        motion.beats.set(i, b); motion.sig.set(i, sig);
      });
    }
    pk.forEach((p, i) => {
      const d = p.status === 'done' || !!p.verified;
      if (d && motion.wasDone.get(i) === false) { motion.doneAt.set(i, now); if (team.step.get(i)?.reviewer) motion.stamps.set(i, { kind: 'approved', at: now }); }
      motion.wasDone.set(i, d);
      // A review that sent the work back: a red stamp, a sad face, and the title glitches.
      const f = p.failures || 0;
      if (motion.fails.has(i) && f > motion.fails.get(i)) { motion.stamps.set(i, { kind: 'changes', at: now }); motion.glitchAt = now; }
      motion.fails.set(i, f);
    });
    // The train glides toward the share of finished packages.
    const ok = pk.filter(p => p.status === 'done' || p.verified);
    motion.trainX += ((pk.length ? ok.length / pk.length : 0) - motion.trainX) * 0.18;
    motion.cars = pk.map((p, i) => (p.status === 'done' || p.verified ? tint(team.step.get(i)?.builder) : null)).filter(Boolean);
    motion.handoffs = motion.handoffs.filter(h => now - h.at < 1000);
    if (now - motion.lastGauge >= 1000) {
      motion.lastGauge = now;
      const used = new Set([team.lead, ...[...team.step.values()].flatMap(st => [st.builder, st.reviewer])].filter(Boolean)), seen = new Set(), out = [];
      for (const p of cfg.profiles) {
        if (!used.has(p.id) || seen.has(p.account)) continue;
        seen.add(p.account);
        const ws = (view.accounts?.[p.account]?.windows || []).filter(w => Number.isFinite(w.usedPercent));
        if (ws.length) out.push({ name: CLI_NAME[p.cli] || p.cli, pct: Math.max(...ws.map(w => w.usedPercent)) });
      }
      motion.gauges = out.slice(0, 3);
    }
  };
  const drawLive = (advance = false) => {
    if (!engine.isRunning()) { clearStatus(); return; }
    const f = liveUI.footer ? liveUI.footer() : null;
    const height = Math.max(8, (stdout.rows || stderr.rows || 40) - 1 - (f ? f.lines.length : 0));
    const view = engine.view(cwd), now = Date.now();
    if (cap.color) sample(view, now);
    const fxs = cap.color ? { cap, now, tint, beats: motion.beats, doneAt: motion.doneAt, gauges: motion.gauges, feed: motion.watch?.feed || [], stamps: motion.stamps, handoffs: motion.handoffs, glitchAt: motion.glitchAt, train: { x: motion.trainX, cars: motion.cars || [] } } : null;
    // The live token counter: real costs of finished steps plus what the running CLIs report so far. It counts up
    // smoothly toward that figure and never goes back (an estimate corrected at a step's end does not show a drop).
    const want = taskTokens(view.job) + (engine.meter?.(cwd) || 0);
    if (want > meterShown.target) meterShown.target = want;
    meterShown.value += Math.max(meterShown.target > meterShown.value ? 1 : 0, (meterShown.target - meterShown.value) * 0.22);
    meterShown.value = Math.min(meterShown.value, meterShown.target);
    team.tokens = Math.round(meterShown.value);
    const raceRows = raceTrack.lines(view, { c, cols: cols(), now, tint: id => (cap.color && tint(id) ? s2 => fx.paint(cap, tint(id), s2) : null), color: cap.color });
    const p = tui.panel(view, team, { tick: advance ? tick++ : tick, elapsed: now - began, c, cols: cols(), label, sel: liveUI.sel, open: liveUI.open, maxRows: height - 1 - raceRows.length, fx: fxs, noMap: raceRows.length > 0 });
    const rows = ['', ...raceRows, ...p];
    liveUI.pkRows = [-1, ...raceRows.map(() => -1), ...(p.pkRow || [])];
    let at = rows.length - 1;
    if (f) { at = rows.length + f.caretRow; rows.push(...f.lines); }
    const up = rows.length - 1 - at;
    // Only the lines that changed are rewritten, inside synchronized output, so frames never flicker or tear.
    let out;
    if (lastRows && panelRows) {
      out = '\r' + (panelAt ? '\x1b[' + panelAt + 'A' : '');
      rows.forEach((r, i) => { if (i) out += '\n'; if (lastRows[i] !== r) out += '\r\x1b[2K' + r; });
      if (lastRows.length > rows.length) out += '\n\r\x1b[J\x1b[1A';
    } else { clearStatus(); out = rows.join('\n'); }
    stderr.write(fx.SYNC_ON + out + (up ? '\x1b[' + up + 'A' : '') + (f ? '\r' + (f.caretCol ? '\x1b[' + f.caretCol + 'C' : '') : '') + fx.SYNC_OFF + (liveUI.mouse ? require('./mouse').ASK_POSITION : ''));
    panelRows = rows.length; panelAt = at; lastRows = rows;
  };
  liveUI.redraw = () => drawLive(false);
  const timer = live ? setInterval(() => drawLive(true), cap.motion >= 2 ? 66 : 100) : null;
  // After a finished task: a short burst of confetti under the finish card, in the colours of the team that built it.
  const fxRun = {
    cap, last: null, jackpot: false,
    async after() {
      if (!celebrate) return;
      celebrate = false;
      if (cap.motion < 2 || !stderr.isTTY) return;
      // Celebrations: "subtle" (default) is a short confetti burst that leaves nothing behind; "full" adds the boss fight
      // and the jackpot, which stay in the scrollback; "off" shows nothing.
      const party = conf.get('celebrate') || 'subtle';
      if (party === 'off') return;
      const cost = fxRun.last?.entry?.cost || {};
      // A fix-it run that ends in a result becomes a boss fight instead of confetti.
      const boss = require('./boss');
      let fight = null;
      if (party === 'full') try { fight = boss.fight(engine.log(cwd), cfg.profiles); } catch {}
      if (party === 'full' && fight?.won) { await fx.play(stderr, boss.bossFrames(cap, Math.min(tui.frameWidth(cols()), 90), fight), { fps: 30, keep: true }); return; }
      if (party === 'full' && require('./eggs').jackpot({ ms: cost.durationMs, tokens: cost.tokens })) { fxRun.jackpot = true; await fx.play(stderr, require('./eggs').slotFrames(cap, Math.min(tui.frameWidth(cols()), 80)), { fps: 30, keep: true }); return; }
      const colours = [...new Set([team.lead, ...[...team.step.values()].map(st => st.builder)].filter(Boolean))].map(tint).concat([fx.GREEN, fx.ACCENT]);
      await fx.play(stderr, fx.confetti(cap, { rows: 6, cols: Math.min(tui.frameWidth(cols()) - 2, 74) + 2, colours, seed: Date.now() % 997 }), { fps: 30 });
    }
  };

  const finish = code => {
    if (timer) clearInterval(timer);
    // Comeback: a task still waiting for a plan reset gets an OS timer, so it continues after this terminal closes.
    try {
      const j = !deps.run && !deps.createEngine && settingsNow().autoResume !== false ? engine.view(cwd).job : null;
      if (j && !j.finished && j.wake > Date.now() && !env.DUALCODE_COMEBACK) {
        const rec = require('./comeback').schedule({ cwd, at: j.wake, home: home(env), env });
        if (rec) print([c.gray('· DualCode comes back at ' + new Date(rec.at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) + ' and continues this task, even with this terminal closed.'), c.gray('  Opening DualCode here before then continues it in the session instead.')]);
      }
    } catch {}
    clearStatus();
    engine.dispose();
    release();
    if (!io.noSignals) { process.off('SIGINT', onSigint); process.off('SIGTERM', onSigterm); process.off('SIGHUP', onSigterm); }
    return code;
  };

  // One command: run, chat, resume, approve, undo, close or status. Returns the exit code.
  async function exec(what, text = '') {
    raceTrack.reset(); meterShown.value = meterShown.target = 0; team.tokens = 0;
    stopping = false; seenErrors.length = 0; began = Date.now(); team.lead = ''; team.step.clear(); resetMotion(); celebrate = false; fxRun.last = null;
    const locks = what !== 'status';
    if (locks && !takeLock(lockFile)) { print([c.yellow('! ' + BUSY)]); return 3; }
    store.reload?.(); global.reload?.();
    try {
      if (what === 'status') return await status(engine, cwd, conf, { print, c });
      if (what === 'undo') { await engine.undo(cwd); return 0; }
      if (what === 'close') { await engine.close(cwd); return 0; }
      if (!cfg.profiles.some(p => p.enabled)) { print([c.red('✖ No coding CLI is set up. Install Claude Code, Codex or Antigravity CLI, sign in, and run dualcode status.')]); return 2; }
      if (live && cap.color && what !== 'chat') { motion.watch?.stop(); motion.watch = require('./livediff').watch(cwd); }
      if (what === 'run' || what === 'chat') {
        totals.messages++;
        const want = what === 'chat' && overrides.pick ? CHAT_MODEL : overrides.lead || flags.lead;
        const preference = want && settingsNow().profiles.some(p => p.id === want) ? want : 'auto';
        if (flags.lead && preference === 'auto') print([c.yellow('! No profile called ' + flags.lead + '. Using the usual lead.')]);
        await engine.launch(cwd, { type: 'run', prompt: text, mode: what === 'chat' ? 'direct' : 'workflow', preference, ...(what === 'run' && overrides.duel ? { duel: true } : {}), ...(overrides.readOnly ? { readOnly: true } : {}), ...(what === 'run' && (flags.team || overrides.team) ? { team: true } : {}), ...(what === 'run' && overrides.message ? overrides.message : {}) });
      } else if (what === 'resume') await engine.launch(cwd, { type: 'resume' });
      // A token budget for this task (--budget 100k, /budget): the task stops at the next saved step once it is spent.
      const budget = what === 'chat' ? 0 : overrides.budget || flags.budget || tokensOf(cfg.taskBudget);
      if (budget && !budgetTimer) budgetTimer = setInterval(() => {
        const used = taskTokens(engine.view(cwd).job);
        if (used <= budget || stopping) return;
        clearInterval(budgetTimer); budgetTimer = null; stopping = true;
        clearStatus();
        print([c.yellow('! Budget reached: ' + tui.compact(used) + ' of ' + tui.compact(budget) + ' tokens. Stopping after the current step is saved; resume continues.')]);
        engine.stop();
      }, 1000);
      else if (what === 'approve') { const edits = overrides.edits; delete overrides.edits; await engine.approve(cwd, edits); }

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
        const a = answer.trim();
        // A command here is a command, not a change for the lead (that cost a full re-plan before).
        if (/^\/?(approve|build|y|yes|ok|go)$/i.test(a)) { began = Date.now(); await engine.approve(cwd); v = engine.view(cwd); continue; }
        if (/^\/(n|no|stop|close|cancel)$/i.test(a)) { print([c.gray('· The plan is saved. /approve builds it later.')]); return 0; }
        if (/^\/(todos|plan)$/i.test(a)) { print((v.job.workflow?.packages || []).map((p, i) => c.gray('  ' + String(i + 1).padStart(2) + '  ') + String(p.goal || '').replace(/\s+/g, ' '))); continue; }
        if (a.startsWith('/')) { print([c.yellow('· ') + c.gray('Answer the plan first: Enter builds it, n keeps it for later (then ' + a.split(/\s/)[0] + ' runs), or type what to change.')]); continue; }
        began = Date.now();
        if (a) await engine.revise(cwd, a); else await engine.approve(cwd);
        v = engine.view(cwd);
      }

      // A long task (or a plan waiting) tells you when the terminal is not in front.
      if (!deps.run && !deps.createEngine && Date.now() - began > 20000) {
        const j = engine.view(cwd).job;
        if (j) {
          const done = j.finished && j.workflow?.phase === 'done', blocked = j.workflow?.phase === 'blocked';
          const title = j.awaitingApproval ? 'DualCode · the plan is ready' : done ? 'DualCode · done' : blocked ? 'DualCode · stopped' : j.finished ? 'DualCode · answered' : '';
          if (title && !stopping) require('./notify').notify(title, String(j.goal || '').replace(/\s+/g, ' ').slice(0, 140), { setting: conf.get('notify') || 'auto', env, write: stderr.isTTY ? s2 => stderr.write(s2) : null });
        }
      }
      if (stopping) return 130;
      v = engine.view(cwd);
      if (v.job?.workflow?.phase === 'blocked') return 1;
      if (v.job && !v.job.finished && seenErrors.length) return 1;
      return 0;
    } catch (e) {
      print([c.red('✖ ' + (e.message || e))]);
      return 1;
    } finally { clearStatus(); motion.watch?.stop(); motion.watch = null; if (budgetTimer) { clearInterval(budgetTimer); budgetTimer = null; } if (locks) release(); }
  }

  // Small talk: one lean call to the cheapest Claude model, streamed as it is written. null when none can take it.
  const quickLib = deps.quick || require('./quick');
  // A question goes to the lean read-only ask (about 10k tokens instead of ~50k) unless the dial is on max, the setting is off,
  // or it carries a picture or a pasted block the lean call would not see.
  const leanAsk = (text, route, eco) => route === 'chat' && cfg.leanAsk !== false && (eco || cfg.eco) !== 'max' && (!(deps.run || deps.createEngine) || deps.leanAsk) && !/```|\[Image #|\.(png|jpe?g|gif|webp)\b/i.test(String(text));
  async function quick(text, recent = [], signal, pick = null, kind = 'small') {
    const v = engine.view(cwd);
    let profile = quickLib.pickProfile(cfg.profiles, v.accounts || {}, kind);
    if (pick) { overrides.pick = pick; profile = settingsNow().profiles.find(p => p.id === CHAT_MODEL); if (profile?.cli !== 'claude') return null; }
    if (!profile) return null;
    let frame = 0, started = false, col = 0, shown = '';
    const W = tui.frameWidth(cols()) - 1;
    const qStart = Date.now(), qClock = () => c.gray(' ' + ((Date.now() - qStart) / 1000).toFixed(1) + 's');
    const think = () => (cap.color ? fx.paint(cap, fx.ACCENT, [...'·✢✳✶✻✽✽✻✶✳✢'][Math.floor(Date.now() / 120) % 11]) + ' ' + fx.shimmer(cap, 'Thinking…', Date.now()) : tui.star(frame++, c) + ' ' + tui.shimmer('Thinking…', frame, c)) + qClock();
    const spin = live ? setInterval(() => { if (!started) stderr.write('\r\x1b[2K' + think()); }, cap.motion >= 2 ? 50 : 80) : null;
    const write = chunk => {
      const out = s2 => { shown += s2; stdout.write(s2); };
      if (!started) { started = true; if (live) stderr.write('\r\x1b[2K'); out('\n' + c.accent('●') + ' '); col = 2; }
      for (const word of chunk.split(/(\s+)/)) {
        if (!word) continue;
        if (/\n/.test(word)) { out('\n  '); col = 2; mdState.bold = false; if (/\n\s*\n/.test(word)) mdState.code = false; continue; }
        if (/^\s+$/.test(word)) { if (col > 2) { out(' '); col++; } continue; }
        // Markdown as it streams: `code` in its colour, **bold** bold, without the marks; a heading line is bold.
        const { text: vis, styled } = md(word, col === 2);
        if (col + tui.width(vis) > W) { out('\n  '); col = 2; }
        out(styled); col += tui.width(vis);
      }
    };
    const mdState = { code: false, bold: false, head: false };
    const md = (word, lineStart) => {
      if (lineStart) { mdState.head = false; if (/^#{1,4}$/.test(word)) { mdState.head = true; return { text: '', styled: '' }; } }
      if (word.startsWith('```')) { mdState.code = !mdState.code; return { text: '', styled: '' }; }
      let text = '', styled = '', run = '';
      const flush = () => { if (!run) return; text += run; styled += mdState.code ? c.cyan(run) : mdState.bold || mdState.head ? c.bold(run) : run; run = ''; };
      for (let i = 0; i < word.length; i++) {
        if (word[i] === '`') { flush(); mdState.code = !mdState.code; continue; }
        if (!mdState.code && word[i] === '*' && word[i + 1] === '*') { flush(); mdState.bold = !mdState.bold; i++; continue; }
        run += word[i];
      }
      flush();
      return { text, styled };
    };
    let r = null;
    try { r = await quickLib.quickReply({ profile, text, cwd, recent, signal, kind, onText: write, style: overrides.style || cfg.answerStyle, effort: require('../features/think').wanted(text) }); }
    finally { if (spin) { clearInterval(spin); if (!started) stderr.write('\r\x1b[2K'); } }
    if (!r) return null;
    if (!started) write(r.text);
    stdout.write('\n');
    print.remember(() => renderEntry({ kind: 'agent', text: r.text }, { color, label, cols: tui.frameWidth(cols()) + 1, live: true }).slice(0, -1));
    totals.messages++; totals.fresh += r.tokens.read; totals.cached += r.tokens.cached; totals.written += r.tokens.written;
    const all = r.tokens.read + r.tokens.cached;
    print(['', c.gray('  ' + (r.ms / 1000).toFixed(1) + 's · ' + tui.compact(all) + ' tokens · ' + label(r.profile).replace(/^Claude /, ''))]);
    engine.addLog?.(cwd, { kind: 'user', text, quick: true });
    engine.addLog?.(cwd, { kind: 'agent', profile: r.profile, text: r.text, quick: true, tokens: r.tokens });
    return r;
  }
  quick.lean = leanAsk;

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
    if (cmd === 'session') {
      // A light terminal background gets deeper colours. Asked once at start; terminals that do not answer stay dark.
      if (cap.color && cap.theme === 'auto' && !env.COLORFGBG && !io.readEntry) { const light = await fx.askBackground(stdin, stdout); if (light) lightNow(true); }
      // Warm the coding CLIs (binary and node modules into the OS cache) so the first message starts faster.
      if (cfg.warmCli !== false && !deps.run && !deps.createEngine) {
        const findCli = c2 => require('../profiles').findAllCli(c2)[0] || '';
        for (const cmdName of new Set(cfg.profiles.filter(p => p.enabled).map(p => p.command || p.cli))) {
          const bin = findCli(cmdName);
          if (bin) try { require('node:child_process').spawn(bin, ['--version'], { stdio: 'ignore', detached: false }).on('error', () => {}).unref(); } catch {}
        }
      }
      // Full screen (screen.js): DualCode draws the whole window, so selecting copies, the wheel scrolls back and
      // links open on click. --classic or "screen": "classic" keeps the inline mode.
      const scr = require('./screen');
      if (live && !io.readEntry && stdout === process.stdout && scr.wanted({ stdin, stdout, env, flags, setting: conf.get('screen') })) {
        scr.start({ stdin, stdout, stderr, env, cwd });
        Object.assign(cap, { images: null, links: true });
      }
      flags.initial = task;
      return finish(await session({ global, repaint, exec, quick, engine, cwd, cfg, settingsIO, flags, io, c, print, stdin, stdout, interrupt, totals, overrides, liveUI, fxRun }));
    }
    // `dualcode audit [--since date] [--json]`: the task history of this folder.
    if (cmd === 'audit') {
      const a = require('./audit'), list = a.tasks(engine.log(cwd), flags.since || 0);
      if (flags.json) { for (const t of list) stdout.write(JSON.stringify(t) + '\n'); return finish(0); }
      const label = id => cfg.profiles.find(p => p.id === id)?.label || id;
      stdout.write(a.markdown(list, { folder: cwd, label }) + '\n');
      return finish(0);
    }
    // `dualcode dashboard`: your numbers as a local web page.
    if (cmd === 'dashboard') {
      const d = require('./dashboard'), file = d.write(global, home(env));
      print([c.green('✔ ') + file]);
      if (stdout.isTTY && !env.DUALCODE_NO_OPEN) d.open(file);
      return finish(0);
    }
    // `dualcode demo [--cast file]`: a scripted tour, no model calls.
    if (cmd === 'demo') {
      const d = require('./demo'), out = flags.cast || '';
      if (out) {
        const file = require('node:path').resolve(cwd, out);
        require('node:fs').writeFileSync(file, require('./replay').cast(d.record(), { cols: 100, rows: 30, profiles: d.PROFILES }));
        print([c.green('✔ ') + 'Wrote ' + file + c.gray(' · asciinema play ' + out)]);
        return finish(0);
      }
      await d.play({ print, c, cols: tui.frameWidth(cols()), renderEntry });
      return finish(0);
    }
    // `dualcode mcp`: serve DualCode to MCP clients over stdio (stdout carries only protocol messages).
    if (cmd === 'mcp') { await require('./mcpserver').serve({ stdin, stdout, cwd }); return finish(0); }
    // `dualcode bench`: where the time goes on this machine, with no model calls.
    if (cmd === 'bench') {
      const findCli = c2 => require('../profiles').findAllCli(c2)[0] || '', cp = require('node:child_process');
      const time = (bin, args, o = {}) => { const t = process.hrtime.bigint(); const r = cp.spawnSync(bin, args, { stdio: 'ignore', timeout: 20000, ...o }); return r.error ? null : Number(process.hrtime.bigint() - t) / 1e6; };
      const rows = [['DualCode start', Math.round(process.uptime() * 1000)]];
      for (const p of [...new Map(cfg.profiles.filter(x => x.enabled).map(x => [x.command || x.cli, x])).values()]) {
        const bin = findCli(p.command || p.cli);
        if (!bin) continue;
        const cold = time(bin, ['--version']), warm = time(bin, ['--version']);
        if (cold !== null) rows.push([(require('../profiles').CLI_INFO[p.cli]?.label || p.label) + ' start', Math.round(cold), Math.round(warm)]);
      }
      const g = time('git', ['status', '--porcelain'], { cwd });
      if (g !== null) rows.push(['git status', Math.round(g)]);
      const t0 = Date.now(); try { await require('../repomap').repoMap({ cwd, store: global }); rows.push(['Repo map', Date.now() - t0]); } catch {}
      print(['', c.bold('Bench') + c.gray(' · ' + cwd), '', ...rows.map(([n, a, b]) => '  ' + tui.pad(n, 24) + tui.pad(a + ' ms', 10) + (b !== undefined ? c.gray('warm ' + b + ' ms') : '')), '',
        c.gray('  Model time is not measured here: it depends on the plan and the task. /stats has your task times.'), '']);
      return finish(0);
    }
    // `dualcode queue`: run every queued task, waiting for resets in between (leave it running overnight).
    if (cmd === 'queue') {
      const q = require('./queue');
      const n = await q.runAll({ store: global, cwd, engine, exec: t => exec(tui.intent(t) === 'task' ? 'run' : 'chat', t), say: l => print(l.map(x => c.gray(x))) });
      print([c.gray('Queue done: ' + n + ' task' + (n === 1 ? '' : 's') + ' ran.')]);
      return finish(0);
    }
    // `dualcode watch`: follow the run in this folder from another terminal or tmux pane (read-only). Ctrl-C leaves.
    if (cmd === 'watch') {
      let seen = engine.log(cwd).length;
      print([c.gray('Watching ' + cwd + ' · Ctrl-C to leave')]);
      const seenMap = {};
      await new Promise(resolve => {
        const t = setInterval(() => {
          store.reload?.();
          const list = engine.log(cwd);
          if (list.length < seen) seen = 0;
          for (const e of list.slice(seen)) print(renderEntry(e, { color, label, cols: tui.frameWidth(cols()) + 1, seen: seenMap }));
          seen = list.length;
        }, 700);
        process.once('SIGINT', () => { clearInterval(t); resolve(); });
        if (deps.watchOnce) { clearInterval(t); resolve(); }
      });
      return finish(0);
    }
    // `dualcode ci`: a cheap read-only review of the branch (CI and the pre-push hook). Exit 1 only on a blocking bug.
    if (cmd === 'ci') {
      const g = require('./git'), d = await g.branchDiff(cwd).catch(() => null);
      if (!d?.diff.trim()) { print([c.gray('Nothing to review against ' + (d?.base || 'the base') + '.')]); return finish(0); }
      const r = await quick(g.ciPrompt(d), [], undefined, null, 'ask');
      if (!r) { print([c.yellow('! No Claude Code sign-in for the review. Skipped.')]); return finish(0); }
      const v = g.verdict(r.text);
      print([v === 'fail' ? c.red('✖ Blocking problems found. Fix them, or push with DUALCODE_SKIP=1.') : c.green('✔ ' + (v === 'pass' ? 'Nothing blocking.' : 'Reviewed; no clear verdict, not blocking.'))]);
      return finish(v === 'fail' ? 1 : 0);
    }
    // A comeback run (see comeback.js): wait for the reset when started by the fallback waiter, then continue the task.
    if (cmd === 'resume' && env.DUALCODE_COMEBACK) {
      if (flags.at > Date.now()) await new Promise(r => setTimeout(r, Math.min(flags.at - Date.now(), 2147483647)));
      require('./comeback').cancel({ cwd, home: home(env), self: true });
      const code = await exec('resume');
      const j = engine.view(cwd).job, done = j?.finished && j.workflow?.phase === 'done';
      require('./notify').notify(done ? 'DualCode came back and finished' : 'DualCode came back', (j?.goal || 'The task').slice(0, 120) + ' · ' + path.basename(cwd) + (done ? '' : ' · open DualCode there to see where it stands'), { setting: conf.get('notify') || 'auto', env });
      return finish(code);
    }
    if (cmd === 'run' && !flags.team && tui.intent(task) === 'small' && await quick(task)) return finish(0);
    if (cmd === 'run' && !flags.team && leanAsk(task, flags.chat ? 'chat' : tui.intent(task)) && await quick(task, [], undefined, null, 'ask')) return finish(0);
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
// t < 1: a frame of the opening, where each glyph resolves out of static, left to right, under a passing light.
function logo(c, t = 1, stops = null) {
  const fx = stops ? require('./fx') : null;
  return LOGO.map((row, r) => {
    const line = row.join(' ');
    if (c.accent('x') === 'x') return line;
    const n = line.length;
    return [...line].map((ch, i) => {
      if (ch === ' ') return ch;
      const at = (i / n) * (stops ? stops.length - 1 : 0), k = Math.min(stops ? stops.length - 2 : 0, Math.floor(at));
      const tint = fx ? fx.code(c.fx, fx.mix(stops[k], stops[k + 1] || stops[k], at - k)) : '\x1b[38;5;' + LOGO_TINTS[Math.min(LOGO_TINTS.length - 1, Math.floor((i / n) * LOGO_TINTS.length))] + 'm';
      if (t >= 1) return tint + ch;
      const h = ((i * 37 + r * 101) % 97) / 97, local = (t - ((i / n) * 0.5 + h * 0.25)) / 0.22;
      if (local <= 0) return ' ';
      if (local < 1) return '\x1b[38;5;' + (local < 0.5 ? 60 : 104) + 'm' + '░▒▓▚▞▙▟'[Math.floor(h * 7 + t * 40) % 7];
      return (Math.abs(i / n - (t * 1.5 - 0.25)) < 0.07 ? '\x1b[38;5;231m' : tint) + ch;
    }).join('') + '\x1b[39m';
  });
}

// The welcome card's greeting for a scene: "❄ Merry Christmas, Nader", "☾ Good evening, Nader".
function greet(scene, sc) {
  let name = '';
  try { const u = process.env.DUALCODE_NAME || os.userInfo().username; if (/^[a-z]{2,20}$/i.test(u) && !/^(root|user|admin|runner|ubuntu)$/i.test(u)) name = u[0].toUpperCase() + u.slice(1); } catch {}
  const h = new Date().getHours();
  const text = sc.sky ? { dawn: '✺ Good morning', day: '✺ Good afternoon', dusk: '◓ Good evening', night: h < 5 ? '☾ Up late' : '☾ Good evening' }[scene.id] : require('./vibes').greeting(scene).split(' · ')[0];
  return text + (name ? ', ' + name : '');
}

function banner({ cfg, cwd, engine, c, cols, store, pick, logoT = 1, scene = null }) {
  const { CLI_INFO } = require('../profiles');
  const models = require('../models');
  const accounts = new Map(), counts = new Map(), states = engine.view(cwd).accounts || {}, signedOut = new Set(), state = new Map();
  for (const p of cfg.profiles.filter(x => x.enabled && x.id !== CHAT_MODEL)) {
    const name = accountName(p, CLI_INFO);
    // Only signed-in providers are listed: one that is installed but signed out gets a quiet line under the list.
    if (states[p.account]?.connected === false) { if (!accounts.has(name)) signedOut.add(name); continue; }
    signedOut.delete(name);
    state.set(name, states[p.account]?.connected);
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
  // Compact, like Claude Code's: the wordmark with three lines beside it (name, providers, folder), then one line of keys.
  // No box: the welcome scrolls away with the first answer and should not cost a screen.
  const W = tui.frameWidth(cols), vibes = require('./vibes'), sc = scene && vibes.SCENES[scene.id], stops = sc && !sc.sky && c.fx?.color ? sc.colors : null;
  const hello = sc ? greet(scene, sc) : '';
  const helloText = hello ? (c.fx?.color ? '\x1b[1m' + require('./fx').gradient(c.fx, hello, sc.colors) + '\x1b[22m' : c.bold(hello)) : '';
  const wide = W >= 76, room = wide ? W - 2 - tui.width(LOGO[0].join(' ')) - 3 : W - 2;
  const fit = t => tui.truncate(t, room);
  const many = accounts.size > 2;
  const provs = [...accounts].map(([name, list]) => {
    const more = counts.get(name) > new Set(list).size ? ' · ' + counts.get(name) + ' models' : '';
    return (state.get(name) === true ? c.green('●') : c.gray('●')) + ' ' + name + (many ? '' : c.gray(' ' + [...new Set(list)].join(' · ') + more));
  });
  const right = [
    c.bold('DualCode') + c.gray(' v' + pkg.version) + (helloText ? c.gray(' · ') + helloText : c.gray(' · your coding CLIs as one team')),
    accounts.size ? provs.join('  ') : c.yellow('No coding CLI connected yet · ') + c.accent('/connect') + c.gray(' adds one'),
    c.gray(tui.tail(where, Math.max(12, room - 24))) + c.gray(' · chat: ') + c.accent(pick ? pick.group + ' · ' + pick.label + (pick.effort ? ' (' + pick.effort + ')' : '') : 'auto') + c.gray(' · /model')
  ].map(fit);
  const out = [''];
  if (wide) { const l = logo(c, logoT, stops); for (let i = 0; i < 3; i++) out.push('  ' + l[i] + '   ' + right[i]); }
  else out.push(...right.map(r => '  ' + r));
  if (signedOut.size) out.push('  ' + c.gray(tui.truncate('○ ' + [...signedOut].join(', ') + ' signed out · /accounts signs in or removes them', W - 2)));
  out.push('');
  const keys = [[c.gray('ask a question or describe a task'), ''], [c.accent('/'), 'commands'], [c.accent('@'), 'files'], [c.accent('!'), 'shell'], [c.accent('#'), 'rules'], [c.accent('shift+tab'), 'modes'], [c.accent('/help'), '']]
    .map(([k, d]) => k + (d ? c.gray(' ' + d) : ''));
  out.push(...tui.flow(keys, W, c.gray(' · ')));
  const v = engine.view(cwd);
  if (v.job && !v.job.finished && !engine.isRunning?.()) out.push('', '  ' + c.yellow('Open task: ') + tui.truncate(String(v.job.goal || '').replace(/\s+/g, ' '), cols - 40) + c.gray('  /resume · /close'));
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
// Tips shown under an answer now and then, like Claude Code's. The pet's comes first, once, then they rotate.
const TIPS = [
  ['/pet', 'or /bit · rename your pet, make it a fox or a robot, paint it rainbow'],
  ['shift+tab', 'switches mode: auto · team · plan · chat'],
  ['@file', 'adds a file to your message · drag one in from your file manager'],
  ['# rule', 'saves a project rule every agent reads'],
  ['/vibe', 'picks the scene above the input box · the holidays come by themselves'],
  ['/stats', 'shows your level, streak and badges · /wrapped plays your year'],
  ['/undo', 'restores the files the last task changed'],
  ['/resume', 'picks up an earlier task or question'],
  ['esc', 'interrupts a run · type while it runs to steer the team'],
  ['/model', 'picks who answers your questions'],
  ['/eco', 'spends less on this session'],
  ['/mcp', 'gives the builders tools like Playwright or Context7'],
  ['/feed', 'gives your pet a treat'],
  ['/birthday', 'MM-DD · the team bakes you a cake on the day'],
  ['/share', 'saves your stats as a card to post']
];
const PLACEHOLDERS = ['Try "fix the failing tests"', 'Try "how does routing work?"', 'Try "add a dark mode toggle"', 'Try "review my changes"', 'Try "@src/ explain this folder"',
  'Try "add input validation /race" to let two models compete', 'Try "! git status" to run a shell command', 'Try "# use pnpm, not npm" to add a project rule'];

async function session({ global, repaint, exec, quick, engine, cwd, cfg, settingsIO = {}, flags, io, c, print, stdin, stdout, interrupt, totals, overrides, liveUI = null, fxRun = null }) {
  const editor = require('./editor'), commands = require('./commands');
  const state = { mode: flags.chat ? 'chat' : flags.team ? 'team' : flags.approvePlan ? 'plan' : 'auto', lead: '', eco: '' };
  // /style lives in overrides so the quick answers (outside the session) see it too.
  Object.defineProperty(state, 'style', { get: () => overrides.style || '', set: v => { overrides.style = v; }, enumerable: true });
  let armed = false, leaving = false, turn = 0, shakeNext = false;
  // The chat model from /model, remembered across sessions while its account is still set up.
  const saved = global?.get?.('cli.chatModel', null);
  if (saved && cfg.profiles.some(p => p.enabled && p.account === saved.account)) state.pick = saved;
  const history = [], recent = [], cols = () => Math.max(20, stdout.columns || 100);
  // The vibe: the scene for today (a holiday, else the hour), from the `vibe` setting. Looked up again each minute.
  const vibes = require('./vibes');
  let vibeAt = { at: 0, key: null, scene: null };
  const setting = k => settingsIO.conf?.()?.get(k);
  const sceneNow = () => {
    if (state.god) return { id: 'god' };
    const key = setting('vibe') || 'auto', n = Date.now();
    if (n - vibeAt.at > 60000 || vibeAt.key !== key) vibeAt = { at: n, key, scene: vibes.pick(key, new Date(), { birthday: setting('birthday') }) };
    return vibeAt.scene;
  };
  const petMod = require('./pet');
  const catName = () => petMod.settings(global, vibes.catName(process.env.DUALCODE_NAME || require('node:os').userInfo().username)).name;
  const petNow = () => petMod.settings(global, catName());
  let promptAt = Date.now();
  const vibeLines = (now, W, o = {}) => {
    if (!c.fx?.color || (stdout.rows || 0) < 20 || W < 40) return [];
    const p = petNow();
    return vibes.render(sceneNow(), now, tui.frameWidth(W), c.fx, {
      reduced: c.fx.motion < 2, typing: o.typing || 0, pet: p.on ? { ...p, ...(state.pet || {}), idle: now - promptAt } : null,
      weather: setting('weather') === true ? require('./weather').now(global) : null
    });
  };
  // The pet says hello on the first session of the day.
  if (global?.get?.('cli.petHello') !== new Date().toDateString()) { try { global?.update?.('cli.petHello', new Date().toDateString()); } catch {} state.pet = { mood: 'hello', at: Date.now() + 600, say: petMod.line('hello', catName()) }; }
  const showBanner = () => (print.live ? print.live(() => banner({ cfg, cwd, engine, c, cols: cols(), store: global, pick: state.pick, scene: sceneNow() })) : print(banner({ cfg, cwd, engine, c, cols: cols(), store: global, pick: state.pick, scene: sceneNow() })));
  showBanner();
  // The opening: on the first session of the day the wordmark resolves out of static (about half a second).
  await (async () => {
    const cap = c.fx, fx = require('./fx');
    if (!cap || cap.motion < 2 || !stdout.isTTY || io.readEntry) return;
    const today = new Date().toDateString();
    if (global?.get?.('cli.introDay') === today && !process.env.DUALCODE_INTRO) return;
    const frame = t => banner({ cfg, cwd, engine, c, cols: cols(), store: global, pick: state.pick, logoT: t, scene: sceneNow() });
    const L = frame(1).length;
    if ((stdout.rows || 0) < L + 2 || tui.frameWidth(cols()) < 76) return;
    try { global?.update?.('cli.introDay', today); } catch {}
    stdout.write('\x1b[?25l');
    for (let k = 0, N = 18; k <= N; k++) {
      stdout.write(fx.SYNC_ON + '\x1b[' + (L - 1) + 'A\r' + frame(fx.ease.inOut(k / N)).slice(1, 4).map(l => '\x1b[2K' + l).join('\n') + '\x1b[' + (L - 3) + 'B\r' + fx.SYNC_OFF);
      await new Promise(res => setTimeout(res, 32));
    }
    stdout.write('\x1b[?25h');
  })();
  if (!global?.get?.('cli.petIntro') && petNow().on && c.fx?.color) {
    try { global?.update?.('cli.petIntro', new Date().toISOString()); } catch {}
    print([...tui.wrap(c.yellow('✦ New: ') + 'meet ' + c.bold(catName()) + c.gray(', your pet, at the right of the input box. ') + c.accent('/pet') + c.gray(' (or /bit) renames it, makes it a fox or a robot, or changes its colour.'), tui.frameWidth(cols()) - 4, '  ', '         '), '']);
  }
  engine.refreshUsage?.(false)?.catch?.(() => {});
  // Comeback: a task left waiting for a plan reset continues in this session (the OS timer is no longer needed),
  // and an unfinished one is named so /resume can pick it up.
  if (!io.readEntry) try {
    const env0 = io.env || process.env, had = require('./comeback').cancel({ cwd, home: home(env0) });
    const j = engine.view(cwd).job;
    if (j && !j.finished && !j.awaitingApproval) {
      const goal = String(j.goal || '').replace(/\s+/g, ' ').slice(0, 80);
      if (j.wake > Date.now() && cfg.autoResume !== false) {
        engine.schedule?.(cwd);
        print([c.yellow('◷ ') + 'Waiting for a plan reset: ' + c.bold(goal) + c.gray(' continues at ' + new Date(j.wake).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + (had ? ' (in this session now)' : '') + '.'), '']);
      } // an unfinished one is already named under the welcome box ("Open task: … /resume · /close")
    }
  } catch {}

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
      parts.push([c.gray(name + ' ') + (c.fx?.color ? require('./fx').gauge(c.fx, pct, 5) : col(pct + '%')), col(pct + '%')]);
    }
    return parts.length ? [parts.map(p => p[0]).join(c.gray(' · ')), parts.map(p => p[1]).join(c.gray(' · '))] : [''];
  };

  // Messages typed while something runs that wait for it to finish (commands, shell lines, the next chat message).
  const queued = [];
  const RUN_NOW = new Set(['usage', 'accounts', 'help', 'cost', 'status', 'context', 'copy', 'diff', 'why', 'todos', 'stats', 'agents', 'permissions', 'mcp', 'memory', 'report', 'doctor', 'pr-comments', 'add-dir', 'style', 'eco', 'budget', 'pet']);
  // -c continues the open task or the last conversation; -r picks one (--resume=word filters the list).
  if (flags.continue) queued.push('/resume last');
  else if (flags.resume !== undefined) queued.push('/resume ' + flags.resume);
  if ((flags.continue || flags.resume !== undefined) && flags.initial) queued.push(flags.initial);
  // While something runs the input stays live, as in Claude Code: text goes to the team as a note (to the package picked
  // with ↑↓ or a click, else to the whole team) and reaches it at its next step; commands queue until the run ends.
  // ↑↓ with an empty input pick a package, ⏎ opens it to show what its agent is doing; esc closes it, then interrupts.
  const suggestState = () => ({ job: engine.view(cwd).job, running: !!engine.isRunning?.() });
  const whileRunning = async (fn, { input = true, quickAnswer = false } = {}) => {
    whileRunning.aborted = false;
    const raw = !!stdin.isTTY && typeof stdin.setRawMode === 'function';
    const ctl = new AbortController();
    const ui = input && raw && liveUI ? liveUI : null;
    const mouse = require('./mouse');
    const model = ui ? editor.createModel({ history, suggest: commands.suggest(cwd, suggestState) }) : null;
    const twice = mouse.clicker();
    let held = '', heldTimer = null;
    const pasteState = { paste: null };
    const packages = () => engine.view(cwd).job?.workflow?.packages || [];
    // A quick answer has no saved steps to stop after: Esc just ends it, and nothing else starts in its place.
    const stop = hard => {
      if (quickAnswer) { if (ctl.signal.aborted && hard) return interrupt(true); ctl.abort(); whileRunning.aborted = true; return; }
      ctl.abort(); interrupt(hard);
    };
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
      // Commands that only show something (or change a setting for later) run at once, as in Claude Code; the rest wait.
      const word = text.startsWith('/') ? text.slice(1).split(/\s+/)[0] : '', now = word && commands.find(word);
      if (now && RUN_NOW.has(now.name)) {
        print([c.accent('  ❯ ') + tui.truncate(text, cols() - 6)]);
        Promise.resolve().then(() => now.run({ ...ctx, stdin: { isTTY: false } }, text.slice(word.length + 1).trim())).catch(e => print([c.red('  ✖ ' + (e.message || e))]));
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
      // The mouse stays with the terminal during a run so you can select and copy text (and scroll back).
      // "runMouse": true hands it to DualCode instead, for clicking agents; ↑↓ and ⏎ pick agents either way.
      const scr = require('./screen').current();
      const runMouse = settingsIO.conf?.()?.get?.('runMouse');
      const grab = scr ? runMouse !== false : runMouse === true;
      scr?.setWheelToApp(false);
      Object.assign(ui, { sel: -1, open: -1, top: 0, mouse: grab });
      ui.footer = () => {
        const n = packages().length, team = !!engine.live?.(cwd)?.workflow;
        const hint = ui.open >= 0 ? ['↑↓ other agents · ⏎ close · esc close', 'esc close'] : n ? ['↑↓ pick an agent · ⏎ open · type to message the team · esc interrupt', '↑↓ agents · esc interrupt', 'esc interrupt']
          : team ? ['type to message the team · esc interrupt', 'esc interrupt'] : ['type to queue a message · esc interrupt', 'esc interrupt'];
        return editor.render(model, { c, cols: cols(), prompt: '❯ ', accent: 'gray',
          placeholder: ui.sel >= 0 ? 'Message package ' + (ui.sel + 1) + '…' : team ? 'Message the team…' : 'Queue a message…',
          status: hint.map(h => c.gray('  ' + h)), right: [''] });
      };
      stdout.write('\x1b[?2004h' + (grab ? mouse.ON : ''));
    }
    if (raw) { stdin.setRawMode(true); stdin.on('data', onKey); stdin.resume(); }
    stdout.on?.('resize', onResize);
    try { return await fn(ctl.signal); } finally {
      clearTimeout(rt); clearTimeout(heldTimer); stdout.off?.('resize', onResize);
      if (ui) { ui.footer = null; ui.mouse = false; ui.sel = -1; ui.open = -1; ui.top = 0; stdout.write(mouse.OFF + '\x1b[?2004l'); require('./screen').current()?.setWheelToApp(true); }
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
  // XP, streak and badges after each message; the level-up, badges and streak are celebrated under the answer.
  const progress = require('./progress'), eggs = require('./eggs');
  const usedAccounts = () => [...new Set([state.pick?.account, ...(engine.view(cwd).profiles || []).filter(p => p.enabled && engine.view(cwd).accounts?.[p.account]?.connected).map(p => accountName(p, require('../profiles').CLI_INFO))].filter(Boolean))].slice(0, 6);
  let lastGain = null;
  const levelUp = async (e, quiet = false) => {
    let g; try { g = progress.record(global, e); } catch { return; }
    lastGain = g;
    const party = settingsIO.conf?.()?.get('celebrate') || 'subtle';
    if (party !== 'full') {
      // One quiet line at most: a level, a badge or a streak; plain XP is not worth a line.
      const bits = [g.levelUp && 'Level ' + g.level + (g.rankUp ? ' · ' + g.rank : ''), ...g.badges.map(b => 'badge: ' + b[1]), g.streakUp && g.streak + '-day streak'].filter(Boolean);
      if (party === 'subtle' && bits.length && !quiet) print([c.gray('  ✦ ' + bits.join(' · ') + ' · /badge')]);
      return;
    }
    const show = async f => { if (c.fx?.color) await eggs.show({ stdin, stdout, print }, f); };
    const W = tui.frameWidth(cols());
    for (const [i, b] of g.badges.entries()) { const f = eggs.badgeFrames(c.fx, W, b); await show(i ? [f[f.length - 1]] : f); }
    if (g.levelUp) await show(eggs.levelUpFrames(c.fx, W, { level: g.level, rank: g.rank, rankUp: g.rankUp }));
    if (g.auraGained && !quiet) await show(eggs.auraFrames(c.fx, W, { gained: g.auraGained, total: g.aura, name: g.auraRank, rankUp: g.auraRankUp }));
    if (g.streakUp && !quiet) print([c.gray('  ') + c.yellow('🔥 ' + g.streak + '-day streak') + c.gray(' · +' + Math.min(50, g.streak * 5) + ' XP')]);
    else if (!quiet && g.gained && c.fx?.color) print([c.gray('  +' + g.gained + ' XP · ' + g.rank)]);
  };
  // "?" in an empty box: every shortcut in columns, like Claude Code's.
  const shortcutPanel = () => {
    const W = tui.frameWidth(cols()) - 4, items = commands.SHORTCUTS.map(([k, d]) => [k, d]);
    // As many columns as fit without cutting a line off; one column (cut only if it must be) on a narrow terminal.
    const fits = n => { const rN = Math.ceil(items.length / n), w = Math.floor(W / n); return items.every(([k, d]) => tui.width(k) + 1 + tui.width(d) + 2 <= w) && rN; };
    const n = [3, 2].find(fits) || 1, colW = Math.floor(W / n);
    const rowsN = Math.ceil(items.length / n), out = [];
    for (let r = 0; r < rowsN; r++) out.push(Array.from({ length: n }, (_, k) => items[k * rowsN + r]).filter(Boolean).map(([k, d]) => tui.pad(c.accent(k) + ' ' + c.gray(tui.truncate(d, Math.max(8, colW - tui.width(k) - 3))), colW)).join('').trimEnd());
    return out;
  };
  const run = async (what, text, opts = {}) => {
    // A task still open here would refuse the new message: ask what to do instead of only saying so.
    const open = engine.view(cwd).job;
    if (open && !open.finished && !engine.isRunning?.()) {
      const pick = await commands.openTask(ctx, open);
      if (!pick) { print([c.gray('  Kept the open task. Your message was not sent; ↑ brings it back.')]); return; }
      if (pick === 'resume' || pick === 'approve') return ctx.exec(pick);
      await engine.close(cwd);
      print([c.gray('  Closed “' + tui.truncate(String(open.goal || '').replace(/\s+/g, ' '), 60) + '”. /resume still finds it.')]);
    }
    const jobBefore = engine.view(cwd).job;
    Object.assign(overrides, { approvePlan: !!opts.approvePlan || state.mode === 'plan', eco: state.eco, style: overrides.style, lead: state.lead, pick: state.pick, readOnly: !!opts.readOnly, duel: !!opts.duel });
    const t0 = Date.now();
    const code = await whileRunning(() => exec(what, text));
    await fxRun?.after();
    totals.ms += Date.now() - t0;
    if (what === 'chat') totals.chats++; else if (what === 'run') totals.tasks++;
    // Rewards only for a run that really started (a refused or cancelled one earns nothing).
    const jobNow = engine.view(cwd).job, started = !!jobNow && (!jobBefore || jobNow.startedAt !== jobBefore.startedAt);
    if ((what === 'run' || what === 'chat') && started) {
      const last = fxRun?.last, cost = last?.entry?.cost || {};
      await levelUp({ kind: what === 'run' ? 'task' : 'chat', ok: code === 0, files: last?.entry?.files?.length || 0, ms: cost.durationMs || Date.now() - t0, tokens: (cost.tokens?.read || 0) + (cost.tokens?.cached || 0), models: last?.models || 0, accounts: usedAccounts(), holiday: !!vibes.holiday(new Date()), jackpot: !!fxRun?.jackpot });
      if (fxRun) fxRun.jackpot = false;
      if (what === 'run') {
        const files = last?.entry?.files?.length || 0, ok = code === 0, g = lastGain;
        const say = !ok ? petMod.line('fail') : g?.levelUp ? 'LEVEL ' + g.level + '! ' + g.rank + ' era ✦' : g?.badges?.length ? 'new badge: ' + g.badges[0][1] + '!' : petMod.line('ship', files ? files + ' file' + (files === 1 ? '' : 's') : 'all done');
        state.pet = { mood: ok ? (g?.levelUp ? 'level' : 'cheer') : 'sad', at: Date.now() + 150, say };
      }
    }
    if (text && (what === 'chat' || what === 'run')) { recent.push({ role: 'user', text }); const a = lastAnswer(); if (a) recent.push({ role: 'assistant', text: a.slice(0, 400) }); }
    print(['']);
    if (what === 'run') await afterRun();
    return code;
  };
  // Text DualCode itself wrote (an answer copied from the screen and pasted back) is not a task: sending it to the team
  // costs a planning step that can only say so. Ask first.
  const flat = t => String(t || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const ownWords = text => {
    const t = flat(text);
    if (t.length < 60) return false;
    const mine = [...recent.filter(m => m.role === 'assistant').map(m => m.text), ...(engine.log?.(cwd) || []).slice(-40).filter(e => e.kind === 'agent' || e.kind === 'result').map(e => e.text)];
    return mine.some(a => { const f = flat(a); return f.length >= 60 && (f.includes(t.slice(0, 80)) || t.includes(f.slice(0, 80))); });
  };
  const say = async text => {
    if (ownWords(text) && commands.interactive?.(ctx)) {
      const got = await commands.ask(ctx, { title: 'This is DualCode\'s own answer', verbs: { enter: 'choose' }, rows: [
        { label: 'Don\'t send it', note: 'it looks pasted from the screen', value: false },
        { label: 'Send it anyway', value: true }] });
      if (!got?.row.value) { print([c.gray('  Not sent. Ask a question or describe a task.')]); return; }
    }
    // "add feature cards /race" (or /team, /plan) at the end of a message: that command, with the rest as its task.
    const tail = /^([\s\S]*\S)\s+\/(race|team|plan)\b\s*([\s\S]*)$/.exec(text);
    if (tail && commands.find(tail[2])) { print([c.gray('  → /' + tail[2])]); return commands.find(tail[2]).run(ctx, (tail[1] + ' ' + tail[3]).trim()); }
    const route = state.mode === 'chat' ? 'chat' : state.mode === 'team' || state.mode === 'plan' ? 'run' : tui.intent(text);
    if (route === 'small' && quick) {
      const t0 = Date.now();
      const r = await whileRunning(signal => quick(text, recent, signal, state.pick), { input: false, quickAnswer: true });
      if (!r && whileRunning.aborted) { print([c.gray('  ⎋ Stopped. Nothing was changed.')]); return; }
      totals.ms += Date.now() - t0;
      if (r) { await levelUp({ kind: 'quick', ms: Date.now() - t0 }, true); totals.quick++; recent.push({ role: 'user', text }, { role: 'assistant', text: r.text }); print(['']); return; }
    }
    if (quick?.lean?.(text, route === 'small' ? 'chat' : route, state.eco)) {
      const t0 = Date.now();
      const r = await whileRunning(signal => quick(text, recent, signal, state.pick, 'ask'), { input: false, quickAnswer: true });
      if (!r && whileRunning.aborted) { print([c.gray('  ⎋ Stopped. Nothing was changed.')]); return; }
      totals.ms += Date.now() - t0;
      if (r) { await levelUp({ kind: 'quick', ms: Date.now() - t0 }, true); totals.quick++; recent.push({ role: 'user', text }, { role: 'assistant', text: r.text.slice(0, 400) }); print(['']); return; }
    }
    if (overrides) overrides.team = state.mode === 'team' || state.mode === 'plan';
    await run(route === 'task' || route === 'run' ? 'run' : 'chat', text);
  };

  // "statusLine": your own command's first line of output, in front of the status bar (see statusline.js).
  const userStatus = require('./statusline').create({ setting: settingsIO.conf?.()?.get?.('statusLine'), cwd });
  const withStatus = lines => {
    if (!userStatus.command) return lines;
    const t = userStatus.text({ model: { display_name: state.pick?.label || 'auto' }, mode: state.mode, version: pkg.version, cost: { total_tokens: totals.fresh + totals.cached + totals.written } });
    return t ? [...lines.map(l => t + c.gray(' · ') + l), t] : lines;
  };
  // A newer release, found in the background (cached for 6 hours): a note under the input until /update installs it.
  const newer = { v: '' };
  const withUpdate = lines => { if (!newer.v) return lines; const n = c.green('↑ ' + newer.v + ' is out') + c.gray(' · ') + c.accent('/update'); return lines.map(l => n + c.gray(' · ') + l).concat(lines, [n]); };
  if (process.env.DUALCODE_SELF && !process.env.DUALCODE_NO_UPDATE_CHECK) require('./update').check({ current: pkg.version, store: global }).then(v => { newer.v = v || ''; }, () => {});
  const ctx = {
    recent, catName, newer, quick, overrides: overrides || {}, home: home((io && io.env) || process.env),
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

  let tagAt = 0, tagText = '';
  const progressTag = () => { if (Date.now() - tagAt > 5000) { tagAt = Date.now(); try { tagText = progress.tag(progress.load(global)); } catch { tagText = ''; } } return tagText; };
  // A tip under every 4th answer: the next one in TIPS, remembered across sessions.
  let answered = 0;
  const tip = () => {
    if (++answered % 4 !== 2) return;
    const i = (global?.get?.('cli.tipAt', 0) || 0) % TIPS.length, [k, d] = TIPS[i];
    try { global?.update?.('cli.tipAt', i + 1); } catch {}
    print([c.gray('  ✦ Tip: ') + c.accent(k) + c.gray(' ' + d), '']);
  };
  // ↑↑↓↓←→←→BA anywhere at the prompt: god mode for the rest of the session.
  const konami = eggs.konami();
  let godNew = false;
  const onKonami = d => { if (!state.god && konami.feed(d)) { state.god = true; godNew = true; } };
  // A listener alone would start stdin flowing; keep it paused so it only hears what the input box reads.
  if (stdin.on && stdin.isTTY) { const paused = stdin.isPaused?.() ?? true; stdin.on('data', onKonami); if (paused) stdin.pause(); }
  // /voice: Space in an empty box records (editor.js); whisper.cpp turns it into text here (voice.js).
  const voiceIO = (() => {
    const v = require('./voice'), get = k => settingsIO.conf?.()?.get(k);
    const home = process.env.DUALCODE_HOME || path.join(os.homedir(), '.dualcode');
    const st = () => v.status({ home, setting: { whisper: get('whisperPath'), model: get('voiceModel') } });
    // whisper-server keeps the model loaded while you use voice; it stops after 3 quiet minutes to give back its memory.
    let srv = null, idle = null, vadTried = false;
    const touch = () => { clearTimeout(idle); idle = setTimeout(() => { srv?.stop(); srv = null; }, 180000); idle.unref?.(); };
    const warm = s => {
      if (!s.vad && !vadTried) { vadTried = true; v.download(v.VAD_URL, s.vadPath).then(() => { srv?.stop(); srv = null; }, () => {}); }
      if ((!srv || !srv.alive()) && s.server) srv = v.server({ bin: s.server, model: s.model, vad: s.vad, gpu: get('voiceGpu') === true });
      touch();
    };
    return {
      on: () => get('voice') === true,
      prepare: () => { try { const s = st(); if (!s.missing.length) warm(s); } catch {} },
      begin: () => {
        const s = st();
        if (s.missing.length) return { error: 'Voice needs ' + s.missing.map(x => ({ recorder: 'a sound recorder', whisper: 'whisper.cpp', model: 'the speech model' })[x]).join(' and ') + '.' };
        warm(s);
        return v.record(s.recorder);
      },
      transcribe: async (pcm, signal, lang) => {
        const s = st(), l = lang || get('voiceLanguage') || 'auto';
        touch();
        // Until the server is up (2 s after the box opens), a pass goes through whisper-cli instead of waiting.
        if (srv?.isReady()) { const got = await srv.transcribe(pcm, { lang: l, signal }); if (got.error !== 'server') return got; }
        return v.transcribe(pcm, { whisper: s.whisper, model: s.model, vad: s.vad, lang: l, gpu: get('voiceGpu') === true, signal });
      }
    };
  })();
  const readOne = io.readEntry
    ? () => io.readEntry({ stdin, stdout, c }, c.accent('❯ '), history)
    : () => editor.prompt({
      stdin, stdout, c, history, suggest: commands.suggest(cwd, suggestState), ticker: 1000, palette: true, scene: vibeLines, voice: voiceIO, aura: (() => { try { return progress.load(global).aura || 0; } catch { return 0; } })(), shake: (() => { const s = shakeNext; shakeNext = false; return s; })(),
      decorate: m => ({
        prompt: m.text.startsWith('!') ? '! ' : m.text.startsWith('#') ? '# ' : '❯ ',
        accent: m.text.startsWith('!') ? 'magenta' : m.text.startsWith('#') ? 'cyan' : /^\/[\w:-]+/.test(m.text) && commands.find(m.text.slice(1).split(/\s/)[0]) ? 'blue' : state.mode === 'plan' ? 'yellow' : state.mode === 'team' ? 'accent' : 'gray',
        placeholder: PLACEHOLDERS[turn % PLACEHOLDERS.length],
        // A command that will run is coloured as one: /name at the start (built-in or your own), or /race, /team or
        // /plan at the end of a message. Anything else that starts with / (a path) stays plain.
        highlight: (row, i) => row.replace(/(^|\s)(\/[\w:-]+)(?=\s|$)/g, (all, sp, w, at) => {
          const name = w.slice(1).toLowerCase(), first = i === 0 && at === 0 && m.text.startsWith(w);
          const known = commands.find(name) || ({ q: 1, '?': 1 })[name] || (first && require('./custom').load(cwd).some(k => k.name === name));
          const tail = !first && /^(race|team|plan)$/.test(name) && new RegExp('\\s\\/' + name + '\\b').test(m.text);
          return known && (first || tail) ? sp + c.accent(c.bold(w)) : all;
        }),
        hint: m.text === '?' ? shortcutPanel() : m.text.startsWith('!') ? c.magenta('! shell mode') + c.gray(' · runs in ' + path.basename(cwd)) : m.text.startsWith('#') ? c.cyan('# remember') + c.gray(' · saved to .dualcode/RULES.md, every agent reads it') : '',
        status: withStatus(withUpdate((settingsIO.conf?.()?.get('fullAccess') === true ? modeLines(state.mode, c).map(l => c.red('⚠ full access') + c.gray(' · ') + l) : modeLines(state.mode, c)).map((l, i) => (i || !progressTag() ? l : l + c.gray(' · ') + c.yellow(progressTag()))))), right: (() => {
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
    promptAt = Date.now();
    const got = queued.length ? { line: queued.shift() } : (voiceIO.on() && voiceIO.prepare(), await readOne());
    if (godNew) { godNew = false; await eggs.show({ stdin, stdout, print }, eggs.godFrames(c.fx, tui.frameWidth(cols()))); await levelUp({ kind: 'konami' }, true); }
    if (got.eof) { print([c.gray('  Bye.')]); return 0; }
    if (got.palette) { queued.push('/help'); continue; } // ctrl+k: every command, type to filter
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
      // Full screen: the output is printed into the conversation (in colour), like the rest; programs that need
      // the terminal itself (editors, pagers, ssh …) get the normal screen while they run.
      const interactive = /^(?:sudo\s+)?(?:vi|vim|nvim|nano|emacs|micro|hx|less|more|man|top|htop|btop|ssh|tmux|screen|fzf|python3?|node|irb|psql|mysql|sqlite3)(?:\s|$)/.test(cmd);
      const inline = require('./screen').active() && !interactive;
      if (cmd && inline) {
        const r = require('node:child_process').spawnSync(process.env.SHELL || (process.platform === 'win32' ? 'cmd.exe' : 'sh'), [process.platform === 'win32' ? '/c' : '-c', cmd], { cwd, stdio: ['inherit', 'pipe', 'pipe'], env: { ...process.env, FORCE_COLOR: '1', CLICOLOR_FORCE: '1' }, maxBuffer: 32 << 20 });
        const out = (String(r.stdout || '') + String(r.stderr || '')).replace(/\r?\n$/, '');
        if (out) print(out.split(/\r?\n/).map(l => '  ' + l));
        if (r.status) print([c.gray('  exit ' + r.status)]);
      } else if (cmd) { const r = require('./screen').around(() => require('node:child_process').spawnSync(process.env.SHELL || (process.platform === 'win32' ? 'cmd.exe' : 'sh'), [process.platform === 'win32' ? '/c' : '-c', cmd], { cwd, stdio: 'inherit' })); if (r.status) print([c.gray('  exit ' + r.status)]); }
      print(['']); continue;
    }
    if (text.startsWith('#')) {
      const rule = text.replace(/^#+\s*/, '');
      if (rule) { const file = commands.remember(cwd, rule); echo(rule, '#'); print([c.green('  ✓ ') + c.gray('Saved to ' + path.relative(cwd, file) + '. Every agent reads it on the next task.'), '']); }
      continue;
    }
    if (!text.startsWith('/')) {
      echo(text);
      const egg = eggs.react(text);
      if (egg) {
        const W = tui.frameWidth(cols()), f = { calm: eggs.calmFrames, thanks: eggs.heartsFrames, 42: eggs.answerFrames }[egg.kind];
        if (f && c.fx?.color) await eggs.show({ stdin, stdout, print }, f(c.fx, W)); else print(egg.lines.map(l => c.gray('  ' + l)));
        if (egg.kind === 'thanks') state.pet = { mood: 'love', at: Date.now(), say: 'aww. thank YOU ♥' };
        if (!egg.run) { print(['']); continue; }
      }
      await say(egg?.text || text); tip(); continue;
    }
    const word = text.split(/\s+/)[0].slice(1).replace(/^\/+/, ''), rest = text.replace(/^\/+\S*/, '').trim(); // //usage is /usage
    const cmd = commands.find(word) || ({ q: 'exit', '?': 'help', task: 'team' }[word] && commands.find({ q: 'exit', '?': 'help', task: 'team' }[word]));
    // Your own commands (.dualcode/commands, .claude/commands, ~/.dualcode/commands, ~/.claude/commands): the file is the prompt.
    const mine = !cmd && require('./custom').load(cwd, (io.env || process.env).HOME).find(k => k.name === word.toLowerCase());
    if (mine) { echo(text); print([c.gray('  ' + mine.scope + ' command · ' + path.relative(cwd, mine.file).replace(/^(\.\.\/)+/, '~/'))]); await say(require('./custom').expand(mine, rest)); tip(); continue; }
    if (!cmd) {
      // A near miss names the command it probably was (one typo, a swapped pair, or a known prefix).
      const near = (a, b) => { if (Math.abs(a.length - b.length) > 1) return false; const d = Array.from({ length: a.length + 1 }, (_, i) => [i]); for (let j = 1; j <= b.length; j++) d[0][j] = j;
        for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) { d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1); }
        return d[a.length][b.length] <= 1; };
      const w = word.toLowerCase(), guess = w.length > 2 && commands.COMMANDS.filter(k => !k.hidden).map(k => k.name).find(n => near(w, n));
      print([c.yellow('  Unknown command /' + word + '.') + c.gray(guess ? ' Did you mean ' : ' /help lists them.') + (guess ? c.blue('/' + guess + (rest ? ' ' + rest : '')) + c.gray('?') : '')]);
      shakeNext = true; continue;
    }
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
    const mark = !on ? c.gray('○') : a.connected || /^Ready/.test(a.detail || '') ? c.green('●') : a.installed === false ? c.gray('○') : c.yellow('●');
    const windows = (a.windows || []).filter(w => Number.isFinite(w.usedPercent)).map(w => w.label + ' ' + Math.round(w.usedPercent) + '%').join(' · ');
    out.push('', mark + ' ' + c.bold(name) + c.gray(' · ' + [a.detail || (a.connected ? 'Signed in' : 'Not checked'), windows].filter(Boolean).join(' · ')));
    for (const p of list) out.push('    ' + (p.enabled ? '' : c.gray('(off) ')) + p.id + c.gray((p.model && p.model !== p.id ? ' · ' + p.model : '') + (p.roles?.length ? ' · ' + p.roles.join(', ') : '')));
  }
  const tilde = s => { const h = require('node:os').homedir(); return String(s).startsWith(h) ? '~' + String(s).slice(h.length) : s; };
  out.push('', c.bold('Settings from'), ...(conf.sources.length ? conf.sources.map(s => '  ' + tilde(s)) : ['  Defaults (no DualCode settings found)']));
  const open = v.job && !v.job.finished;
  if (open) out.push('', c.bold('Open task') + ' ' + c.gray(v.job.status || ''), '  ' + v.job.goal.slice(0, 200), '  ' + c.gray('dualcode resume continues it; dualcode close closes it.'));
  print(out);
  return 0;
}

module.exports = { tokensOf, taskTokens, main, parseArgs, HELP, projectKey, banner, logo };
