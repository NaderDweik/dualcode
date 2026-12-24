'use strict';
// Slash commands of the session, named like Claude Code's where they mean the same thing, plus DualCode's own.
// Each run(ctx, args) gets the session context from main.js; suggest() feeds the composer's list (commands and @files).

const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process');
const tui = require('./tui');

const PRESETS = {
  security: 'Do a security review of my uncommitted changes (git diff, staged and new files). Look for injection (SQL, shell, path), auth and access-control mistakes, secrets in code, unsafe deserialization, SSRF, XSS, missing input checks and risky dependencies. Report only real, exploitable issues ranked by severity, each with file:line, how it is exploited and the fix. Say plainly if you find none. Do not change any files.',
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

// Menus: ↑↓ or the mouse to choose, ⏎ to act, esc to leave. Without a terminal (tests, pipes) commands print instead.
const interactive = ctx => !!ctx.pick || (!!ctx.stdin?.isTTY && typeof ctx.stdin.setRawMode === 'function');
const ask = (ctx, opts) => (ctx.pick || require('./picker').pick)({ stdin: ctx.stdin, stdout: ctx.stdout, c: ctx.c, ...opts });
// A yes/no menu. Without a terminal the answer is yes, as typing the command already asked for it.
async function sure(ctx, title, yes, note, tone) {
  if (!interactive(ctx)) return true;
  const got = await ask(ctx, { title, verbs: { enter: 'choose' }, rows: [{ label: yes, note, value: true, tone }, { label: 'Cancel', value: false }] });
  return !!got?.row.value;
}
// A new message while a task is still open: start the new one (the open one is closed and stays in /resume as
// context), continue the open one, or keep it and send nothing. → 'new' | 'resume' | 'approve' | null
async function openTask(ctx, job) {
  const goal = tui.truncate(String(job.goal || 'the open task').replace(/\s+/g, ' '), 70);
  if (!interactive(ctx)) return 'new';
  const waiting = job.awaitingApproval, wake = job.wake > Date.now();
  const got = await ask(ctx, { title: 'A task is still open: ' + goal, verbs: { enter: 'choose' }, rows: [
    { label: 'Start the new one', note: 'closes the open task; /resume still finds it', value: 'new', tone: 'green' },
    { label: waiting ? 'Build the waiting plan' : wake ? 'Keep waiting for it' : 'Continue the open task', note: waiting ? 'your message is not sent' : 'it picks up where it stopped; your message is not sent', value: waiting ? 'approve' : wake ? null : 'resume' },
    { label: 'Cancel', value: null }] });
  return got?.row.value || null;
}
const BOOL = ['off', 'on'];
// /config: each setting with its values; ←→ or a click on ‹ › changes it and saves at once.
const SETTINGS = [
  { key: 'eco', label: 'Spending', values: ['eco', 'balanced', 'max'], note: 'eco saves usage · max uses the strongest models everywhere' },
  { key: 'approvePlan', label: 'Ask before building', values: BOOL, note: 'Show the plan and wait for your yes' },
  { key: 'reviewBeforeApply', label: 'Review before apply', values: BOOL, note: 'You accept each change before it lands' },
  { key: 'maxParallel', label: 'Packages at once', values: ['1', '2', '3', '4'], note: 'How many builders work side by side' },
  { key: 'isolateParallel', label: 'Separate copies', values: BOOL, note: 'Parallel builders work in their own git worktree' },
  { key: 'strictRoles', label: 'Strict roles', values: BOOL, note: 'A model only takes the roles you gave it' },
  { key: 'fullAccess', label: 'Full access', values: BOOL, note: 'Builders skip every permission check and sandbox, like --dangerously-skip-permissions' },
  { key: 'chatRole', label: 'Who answers', values: ['lead', 'supervisor', 'worker', 'reviewer'], note: 'The role that answers questions in auto mode' },
  { key: 'answerStyle', label: 'Answer style', values: ['concise', 'normal', 'explanatory', 'learning'], note: 'How answers read · /style changes it for this session' },
  { key: 'reuseSessions', label: 'Keep builder context', values: BOOL, note: 'A fix after the review continues the builder\'s own session (cached, far fewer tokens)' },
  { key: 'notify', label: 'Notifications', values: ['auto', 'always', 'off'], note: 'A desktop notification when a long task finishes · auto: only when the terminal is not in front' },
  { key: 'autoResume', label: 'Resume after limits', values: BOOL, note: 'Continue by itself when a usage limit resets' },
  { key: 'idleTimeoutMinutes', label: 'Silent step limit', values: ['10', '20', '30', '60'], note: 'Minutes before a step that prints nothing is stopped' },
  { key: 'useProjectRules', label: 'Project rules', values: BOOL, note: 'Agents read .dualcode/RULES.md, CLAUDE.md and AGENTS.md' },
  { key: 'motion', label: 'Animation', values: ['full', 'reduced', 'off'], note: 'Team map, pulses, confetti · reduced keeps colour, drops movement' },
  { key: 'voice', label: 'Voice input', values: BOOL, note: 'Hold Space in an empty box and talk · /voice sets up speech to text' },
  { key: 'celebrate', label: 'Celebrations', values: ['subtle', 'full', 'off'], note: 'After a task · subtle: a short confetti and one line · full: boss fights, jackpots, level-up banners' },
  { key: 'weather', label: 'Live weather', values: BOOL, note: 'Rain, snow or fog over the sky scenes, from wttr.in every 30 minutes' },
  { key: 'theme', label: 'Theme', values: ['auto', 'dark', 'light'], note: 'auto asks the terminal for its background colour' }
];
const MODES = [
  ['auto', 'Questions get an answer, tasks go to the team'], ['team', 'Every message is planned, built and reviewed'],
  ['plan', 'The plan waits for your yes before building'], ['chat', 'Answers only, no changes to files']
];
const ECO = [['eco', 'Cheaper models wherever the checks still pass'], ['balanced', 'A strong lead, cheaper builders (the default)'], ['max', 'The strongest model for every step']];

const COMMANDS = [
  { name: 'help', group: 'DualCode', desc: 'Every command, ready to run', run: async ctx => {
    if (!interactive(ctx)) return ctx.print(help(ctx.c, ctx.cols?.() || 100));
    const rows = sorted().filter(k => k.name !== 'help').map(k => ({ group: k.group, label: '/' + k.name, note: k.desc, value: k.name }));
    const got = await ask(ctx, { title: 'Commands', rows, verbs: { enter: 'run' }, hint: 'Type ? at the prompt for the keyboard shortcuts.' });
    if (got) return find(got.row.value).run(ctx, '');
  } },
  { name: 'connect', args: '[provider]', group: 'Providers', desc: 'Add Claude Code, Codex, Qwen, Antigravity… with your own subscription', run: (ctx, arg) => require('./connect').connect(ctx, arg) },
  { name: 'model', args: '[name]', group: 'Providers', desc: 'Pick the model for chat, from every connected provider', run: async (ctx, arg) => {
    const c = ctx.c;
    ctx.print([c.gray('  Reading the models each provider offers…')]);
    const all = await modelRows(ctx), rows = all;
    if (arg) {
      const rows = all.filter(x => !x.value || x.value.model !== undefined);
      const q = arg.toLowerCase();
      const r = q === 'auto' ? rows[0] : rows.find(x => x.value && (x.value.model.toLowerCase() === q || x.label.toLowerCase() === q)) || rows.find(x => x.value && (x.value.model + ' ' + x.label).toLowerCase().includes(q));
      if (!r) { ctx.print([c.yellow('  No model matches ' + arg + '. /model shows them all.')]); return; }
      return choose(ctx, r, r.effort);
    }
    if (!interactive(ctx)) { ctx.print(rows.map(r => '  ' + (r.group ? r.group + ' · ' : '') + r.label)); return; }
    const got = await ask(ctx, { title: 'Model for chat', rows,
      hint: 'Questions and small talk use this model. Team tasks keep their roles (/agents). Missing a provider? /connect adds it.' });
    if (!got) { ctx.print([c.gray('  Kept ' + currentLabel(ctx) + '.')]); return; }
    if (got.row.value?.kind === 'accounts') return require('./connect').manageAll(ctx);
    return choose(ctx, got.row, got.effort);
  } },
  { name: 'usage', group: 'Providers', desc: 'Plan usage for every account', run: async ctx => {
    ctx.print([ctx.c.gray('  Checking your plans…')]);
    await ctx.engine.refreshUsage(true);
    const out = [''], list = accountsView(ctx);
    for (const [n, a] of list.entries()) {
      const s = a.state;
      if (n) out.push(''); // a blank line between accounts
      out.push('  ' + (s.connected ? ctx.c.green('●') : s.connected === false ? ctx.c.yellow('●') : ctx.c.gray('●')) + ' ' + ctx.c.bold(a.name) + ctx.c.gray('  ' + (s.detail || '')));
      const ws = (s.windows || []).filter(w => Number.isFinite(w.usedPercent));
      if (!ws.length && !(s.connected !== false && /no usage numbers/i.test(s.detail || ''))) out.push(ctx.c.gray(s.connected === false ? '    Signed out · /accounts signs it in or removes it' : '    This CLI shows no usage numbers.'));
      // Wide: label, bar, percent and reset on one line. Narrow: the label on its own line, the bar under it.
      const cols = ctx.cols?.() || 100, barW = Math.max(8, Math.min(30, cols - 40));
      for (const w of ws) {
        const pace = require('../features/pacing'), fc = pace.forecast(w);
        const tail = ' ' + tui.pad(Math.round(w.usedPercent) + '%', 5) + ctx.c.gray(until(w.resetsAt));
        const wide = cols >= 26 + barW + 30;
        if (wide) out.push('    ' + tui.pad(w.label, 26) + bar(w.usedPercent, ctx.c, barW) + tail);
        else out.push('    ' + tui.truncate(w.label, cols - 6), '    ' + bar(w.usedPercent, ctx.c, Math.max(8, Math.min(30, cols - 26))) + tail);
        // Running ahead of the reset: its own line, under the bar, so it never wraps.
        if (fc && fc.fullIn !== null) out.push('    ' + (wide ? ' '.repeat(26) : '') + ctx.c.yellow('↑ ' + tui.truncate(pace.forecastText(w), cols - (wide ? 34 : 8))));
      }
    }
    if (!list.length) out.push(ctx.c.yellow('  Nothing connected yet. /connect adds a provider.'));
    ctx.print([...out, '']);
    // Signed-out accounts: deal with them right here (remove, sign in again, or manage) instead of a hint to go elsewhere.
    const cn = require('./connect'), gone = cn.stale(ctx);
    if (!gone.length) { if (list.length) ctx.print([ctx.c.gray('  /accounts manages your subscriptions.'), '']); return; }
    const who = gone.map(a => a.name), say = who.length <= 2 ? who.join(' and ') : who.slice(0, -1).join(', ') + ' and ' + who.at(-1);
    if (!interactive(ctx)) { ctx.print([ctx.c.yellow('  ' + say + (who.length === 1 ? ' is' : ' are') + ' signed out.') + ctx.c.gray(' /accounts signs them in again or removes them.'), '']); return; }
    const got = await ask(ctx, { title: say + (who.length === 1 ? ' is' : ' are') + ' signed out', verbs: { enter: 'choose' }, rows: [
      { label: 'Sign ' + (who.length === 1 ? 'it' : 'them') + ' in again', note: 'one login after another', value: 'signin' },
      { label: 'Remove ' + (who.length === 1 ? 'it' : 'them'), note: 'they leave every role; /connect adds them back any time', value: 'remove', tone: 'red' },
      { label: 'Manage all accounts…', note: 'turn off, change models, remove one', value: 'all' },
      { label: 'Leave them', note: 'their steps keep going to the others', value: null }] });
    const v = got?.row.value;
    if (v === 'remove') await cn.removeMany(ctx, gone);
    else if (v === 'signin') { for (const a of gone) await cn.signIn(ctx, a.profiles[0]); ctx.reload?.(); }
    else if (v === 'all') await cn.manageAll(ctx);
  } },
  { name: 'accounts', group: 'Providers', desc: 'Your subscriptions: sign in, turn off, change models, remove, add', run: async ctx => {
    if (!interactive(ctx)) return find('usage').run(ctx, '');
    await ctx.engine.refreshUsage?.(false);
    return require('./connect').manageAll(ctx);
  } },
  { name: 'agents', group: 'Providers', desc: 'Who plays each role: lead, builders, reviewers', run: async ctx => {
    const c = ctx.c, { CLI_INFO } = require('../profiles'), { entries, store } = require('../roles');
    const ids = chain => chain.map(x => (typeof x === 'string' ? x : x.profile));
    for (let start;;) {
      const v = ctx.engine.view(ctx.cwd), lab = id => v.profiles.find(p => p.id === id)?.label || id;
      if (!interactive(ctx)) {
        ctx.print(['', ...Object.entries(v.chains).map(([role, chain]) => '  ' + tui.pad(c.bold(role.replace(/^custom:/, '')), 16) + ids(chain).map(lab).join(c.gray(' → '))), '']);
        return;
      }
      const roles = Object.entries(v.chains);
      // Signed-out accounts are skipped when a step is handed out, so the chain shows who can actually take it.
      const outOf = id => v.accounts?.[v.profiles.find(p => p.id === id)?.account]?.connected === false;
      const chainText = chain => { const all = ids(chain), live = all.filter(id => !outOf(id)), gone = all.length - live.length;
        return (live.map(lab).join(' → ') || 'nobody signed in') + (gone ? '  (+' + gone + ' signed out)' : ''); };
      const rows = roles.map(([role, chain]) => ({ group: role.startsWith('custom:') ? 'Your roles' : 'Roles', label: role.replace(/^custom:/, ''), note: chainText(chain), value: role }));
      const got = await ask(ctx, { title: 'Who does what', rows, verbs: { enter: 'change' }, start,
        hint: 'The first model in a role does the work; the next take over when it is busy or out of usage. ⏎ picks who goes first.' });
      if (!got) return;
      const role = got.row.value, chain = ids(v.chains[role] || []);
      start = rows.indexOf(got.row);
      if (role.startsWith('custom:')) { ctx.print([c.gray('  Your own roles are edited in the editor (DualCode → Team).')]); continue; }
      const people = ctx.cfg.profiles.filter(p => p.enabled && p.id !== 'chat-model').map(p => ({ group: ctx.accountName(p, CLI_INFO), label: p.label,
        note: require('./connect').modelOf(p) + (chain.includes(p.id) ? ' · in this role, #' + (chain.indexOf(p.id) + 1) : ''), value: p.id, current: chain[0] === p.id }));
      const who = await ask(ctx, { title: 'First choice for ' + role, rows: people, verbs: { enter: 'choose' } });
      if (!who) continue;
      const configured = ctx.conf.get('roles') || {};
      const cur = entries(configured[role]).length ? entries(configured[role]) : chain.map(id => ({ id, effort: v.efforts?.[role]?.[id] || '' }));
      const moved = [cur.find(e => e.id === who.row.value) || { id: who.row.value, effort: '' }, ...cur.filter(e => e.id !== who.row.value)];
      ctx.save({ roles: { ...configured, [role]: store(moved) } });
      ctx.reload();
      ctx.print([c.green('  ✓ ') + c.bold(role) + '  ' + moved.map(e => lab(e.id)).join(c.gray(' → '))]);
    }
  } },
  { name: 'login', hidden: true, args: '[provider]', group: 'Providers', desc: 'Sign an account in again', run: async (ctx, arg) => {
    const connect = require('./connect'), c = ctx.c;
    const list = connect.accounts(ctx).filter(a => !['ollama', 'lmstudio', 'stdio', 'aider'].includes(a.cli));
    if (!list.length) { ctx.print([c.yellow('  Nothing to sign in to. /connect adds a provider.')]); return; }
    let a = arg ? list.find(x => x.cli === arg.toLowerCase() || x.name.toLowerCase() === arg.toLowerCase()) : list.length === 1 ? list[0] : null;
    if (arg && !a) { ctx.print([c.yellow('  No ' + arg + ' in your team. /connect adds it.')]); return; }
    if (!a) {
      if (!interactive(ctx)) { ctx.print(list.map(x => '  ' + x.name + c.gray('  /login ' + x.cli))); return; }
      const got = await ask(ctx, { title: 'Sign in to', verbs: { enter: 'sign in' }, rows: list.map(x => ({ label: x.name, note: x.state.connected === true ? 'Signed in' : x.state.detail || '', value: x })) });
      if (!got) return;
      a = got.row.value;
    }
    return connect.signIn(ctx, a.profiles[0]);
  } },
  { name: 'doctor', group: 'Providers', desc: 'Check every CLI: installed, version, signed in; fix what is not', run: async ctx => {
    const { findCli, CLI_INFO } = require('../profiles'), c = ctx.c, out = [''], fixes = [];
    ctx.print([c.gray('  Checking…')]);
    await ctx.engine.refreshUsage(true);
    const v = ctx.engine.view(ctx.cwd), seen = new Set();
    for (const p of v.profiles) {
      if (p.id === 'chat-model' || seen.has(p.account)) continue; seen.add(p.account);
      const bin = findCli(ctx.cfg.profiles.find(x => x.id === p.id)?.command || CLI_INFO[p.cli]?.bin || p.cli);
      let version = '';
      if (bin) try { version = cp.execFileSync(bin, ['--version'], { timeout: 8000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().split('\n')[0]; } catch {}
      const a = v.accounts[p.account] || {}, name = ctx.accountName(p, CLI_INFO);
      out.push('  ' + (bin && (a.connected || /^Ready/.test(a.detail || '')) ? c.green('✓') : bin ? c.yellow('!') : c.red('✖')) + ' ' + tui.pad(c.bold(name), 20) + c.gray([bin ? version || 'installed' : 'not installed', a.detail].filter(Boolean).join(' · ')));
      if (!bin && CLI_INFO[p.cli]?.install) fixes.push({ label: 'Install ' + CLI_INFO[p.cli].label, note: CLI_INFO[p.cli].install, value: { install: p.cli } });
      else if (bin && a.connected === false) fixes.push({ label: 'Sign in to ' + name, note: a.detail || '', value: { signin: p.id } });
    }
    for (const pr of ctx.cfg.problems) out.push('  ' + c.yellow('! ') + pr);
    if (!seen.size) out.push(c.yellow('  Nothing connected yet. /connect adds a provider.'));
    ctx.print([...out, '']);
    if (!fixes.length || !interactive(ctx)) return;
    const got = await ask(ctx, { title: 'Fix it now?', rows: [...fixes, { label: 'Not now', value: null }], verbs: { enter: 'fix' } });
    const f = got?.row.value;
    if (f?.install) return require('./connect').install(ctx, f.install);
    if (f?.signin) return require('./connect').signIn(ctx, ctx.cfg.profiles.find(p => p.id === f.signin));
  } },
  { name: 'update', group: 'Session', desc: 'Install the newest DualCode, with a live download bar', run: async ctx => {
    const c = ctx.c, upd = require('./update'), current = require('../../package.json').version;
    if (!process.env.DUALCODE_SELF) { ctx.print(c.gray('  This copy runs from source. Update it with git pull.')); return; }
    const ui = upd.drawer({ stream: ctx.stdout, c, cap: c.fx, live: !!ctx.stdout?.isTTY });
    let r;
    try { r = await upd.update({ current, say: m => ui.say('  ' + m), progress: ui.progress }); }
    catch (e) { ui.done(); ctx.print(c.red('  ✖ ' + (e.message || e))); return; }
    ui.done();
    if (ctx.newer) ctx.newer.v = '';
    ctx.print(r.updated ? ['  ' + c.green('✔ ') + r.message, c.gray('  Restart to use it: /exit, then dualcode.')] : c.gray('  ' + r.message));
  } },
  { name: 'mcp', group: 'Providers', desc: 'Tools (MCP servers) the builders can use', run: ctx => require('./mcp').command(ctx) },
  { name: 'permissions', group: 'Providers', desc: 'What builders may run without asking', run: ctx => require('./permissions').command(ctx) },
  { name: 'review', args: '[PR]', group: 'Work', desc: 'Review your uncommitted changes, or a pull request (#12 or its URL)', run: async (ctx, arg) => {
    const { reference, operations } = require('../shipping');
    const ref = arg && reference(String(arg).trim(), 'pull', true);
    if (!arg) return ctx.exec('chat', PRESETS.review, { readOnly: true }); // read-only, like /security-review: a review never edits files
    if (!ref) { ctx.print([ctx.c.yellow('  Give a pull request number or URL, like /review 12.')]); return; }
    let m;
    try { m = await operations().review(ctx.cwd, ref, ctx.cfg); } catch (e) { ctx.print([ctx.c.red('  ✖ ' + String(e.message).split('\n').slice(0, 3).join(' '))]); return; }
    ctx.overrides.message = { workflow: m.workflow };
    try { return await ctx.exec('run', m.prompt); } finally { delete ctx.overrides.message; }
  } },
  { name: 'plugins', args: '[new]', group: 'DualCode', desc: 'Your plugins: extra steps and rules on DualCode\'s hook points', run: (ctx, arg) => {
    const pl = require('../plugins'), c = ctx.c, fs = require('node:fs'), path = require('node:path');
    const home = process.env.DUALCODE_HOME || path.join(require('node:os').homedir(), '.dualcode');
    if (/^new$/i.test(String(arg || '').trim())) {
      const dir = path.join(home, 'plugins'); fs.mkdirSync(dir, { recursive: true });
      let file = path.join(dir, 'lint-after-build.js'); for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, 'lint-after-build-' + i + '.js');
      fs.writeFileSync(file, pl.TEMPLATE);
      ctx.print([c.green('  ✔ ') + file + c.gray(' · edit it, then start a new session')]);
      return;
    }
    const projectOn = ctx.conf?.get?.('projectPlugins') === true, r = pl.load({ home, cwd: ctx.cwd, cfg: { projectPlugins: projectOn } });
    const proj = path.join(ctx.cwd, '.dualcode', 'plugins'), waiting = !projectOn && fs.existsSync(proj) && fs.readdirSync(proj).some(f => /\.c?js$/.test(f));
    ctx.print(['', ...(r.plugins.length ? r.plugins.map(p => '  ' + c.green('●') + ' ' + p.name + c.gray('  ' + p.scope + ' · ' + Object.keys(p.hooks).join(', '))) : [c.gray('  No plugins. /plugins new writes an example to ' + path.join(home, 'plugins') + '.')]),
      ...r.problems.map(t => '  ' + c.yellow('! ' + t)),
      ...(waiting ? ['', c.gray('  This project has its own plugins in .dualcode/plugins. They run code, so they load only with "projectPlugins": true in your user settings.')] : []), '']);
  } },
  { name: 'open', args: '[N|file]', group: 'Work', desc: 'Open the files the last task changed in your editor', run: (ctx, arg) => {
    const g = require('./git'), c = ctx.c, path = require('node:path'), cp = require('node:child_process');
    const e = g.lastShippable(ctx.engine.log(ctx.cwd)) || [...ctx.engine.log(ctx.cwd)].reverse().find(x => x.files?.length);
    let files = (e?.files || []).map(f => f.path);
    const a = String(arg || '').trim();
    if (/^\d+$/.test(a)) files = files.slice(Number(a) - 1, Number(a)); else if (a) { const hit = files.filter(f => f === a || f.endsWith('/' + a)); files = hit.length ? hit : [a]; }
    if (!files.length) { ctx.print([c.gray('  Nothing to open. The last task changed no files.')]); return; }
    const abs = files.slice(0, 20).map(f => path.resolve(ctx.cwd, f));
    const term = process.env.TERM_PROGRAM === 'vscode', code = ['code', 'cursor', 'codium', 'windsurf'].find(b => { try { return !cp.spawnSync(b, ['--version'], { stdio: 'ignore', timeout: 4000 }).error; } catch { return false; } });
    if (code && (term || (!process.env.VISUAL && !process.env.EDITOR))) {
      cp.spawn(code, ['-r', ...abs.flatMap(f => ['-g', f])], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
      ctx.print([c.green('  ✔ Opened ' + abs.length + ' file' + (abs.length === 1 ? '' : 's') + ' in ' + code)]);
      return;
    }
    const ed = process.env.VISUAL || process.env.EDITOR;
    if (!ed) { ctx.print([c.gray('  Set $EDITOR (or install the code command) to open files from here.'), ...files.map(f => '  ' + f)]); return; }
    require('./screen').around(() => cp.spawnSync(ed, abs, { stdio: 'inherit', shell: process.platform === 'win32' }));
  } },
  { name: 'copy', args: '[N]', group: 'Session', desc: 'Copy the last answer (or the Nth from the end) to the clipboard', run: (ctx, arg) => {
    const c = ctx.c, n = Math.max(1, Number(arg) || 1);
    const answers = ctx.engine.log(ctx.cwd).filter(e => (e.kind === 'agent' || e.kind === 'result' || e.kind === 'blocked') && e.text);
    const e = answers[answers.length - n];
    if (!e) { ctx.print([c.gray('  No answer to copy yet.')]); return; }
    const ok = require('./clipboard').copy(e.text);
    ctx.print([ok ? c.green('  ✔ Copied') + c.gray(' ' + e.text.length + ' characters') : c.yellow('  No clipboard tool found (install wl-clipboard or xclip).')]);
  } },
  { name: 'card', when: s => !!s.job, group: 'Task', desc: 'Copy a markdown summary of the last task, for a PR or a chat', run: ctx => {
    const k = require('./card'), md = k.card(ctx.engine.log(ctx.cwd)), c = ctx.c;
    if (!md) { ctx.print([c.gray('  No finished task yet.')]); return; }
    const fs = require('node:fs'), path = require('node:path'), dir = path.join(ctx.cwd, '.dualcode', 'cards'), file = path.join(dir, new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.md');
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, md + '\n');
    ctx.print([c.green('  ✔ ') + (k.copy(md) ? 'Copied to the clipboard' : 'Saved') + c.gray(' · ' + path.relative(ctx.cwd, file))]);
  } },
  { name: 'badge', group: 'DualCode', desc: 'The "Built with DualCode" badge for your README', run: ctx => {
    const k = require('./card'), c = ctx.c;
    ctx.print(['', '  ' + k.BADGE, '', c.gray(k.copy(k.BADGE) ? '  Copied. Paste it near the top of your README.' : '  Paste it near the top of your README.'), '']);
  } },
  { name: 'diff', args: '[file]', group: 'Git', desc: 'The changes the last task made, as coloured hunks', run: async (ctx, arg) => {
    const g = require('./git'), c = ctx.c, e = g.lastShippable(ctx.engine.log(ctx.cwd)) || [...ctx.engine.log(ctx.cwd)].reverse().find(x => x.files?.length);
    let files = (e?.files || []).map(f => f.path);
    if (arg) files = files.filter(f => f === arg.trim() || f.endsWith('/' + arg.trim()));
    let yours = false;
    if (!files.length) {
      // No task changes: show your own uncommitted ones instead of only saying so (like git diff, with untracked files).
      const st = await g.git(ctx.cwd, ['status', '--porcelain']).catch(() => null);
      const mine = st == null ? [] : st.split('\n').filter(Boolean).map(l => l.slice(3).replace(/^.* -> /, '')).filter(f => !f.startsWith('.dualcode/') && (!arg || f === arg.trim() || f.endsWith('/' + arg.trim())));
      if (!mine.length) { ctx.print([c.gray(st == null ? '  Not a git repository, and no task has changed files here yet.' : arg ? '  ' + arg + ' has no changes.' : '  No changes: the working tree matches the last commit.')]); return; }
      files = mine; yours = true;
    }
    const col = c.bold('x') !== 'x' ? '--color=always' : '--color=never', out = yours ? [c.bold('Your uncommitted changes') + c.gray(' · no task has changed files yet'), ''] : [];
    for (const f of files.slice(0, 30)) {
      const tracked = await g.git(ctx.cwd, ['ls-files', '--error-unmatch', '--', f]).then(() => true, () => false);
      const d = tracked ? await g.git(ctx.cwd, ['diff', col, 'HEAD', '--', f]).catch(() => '')
        : await new Promise(r => require('node:child_process').execFile('git', ['diff', col, '--no-index', '--', '/dev/null', f], { cwd: ctx.cwd, maxBuffer: 8 << 20 }, (_, o) => r(String(o || ''))));
      out.push(...d.split('\n').filter(l => l !== ''));
    }
    const max = 600;
    ctx.print(['', ...out.slice(0, max).map(l => '  ' + l), ...(out.length > max ? [c.gray('  … ' + (out.length - max) + ' more lines. /diff <file> shows one file.')] : []), '', c.gray(yours ? '  These are your own edits; /undo only reverts what a task changed.' : '  /undo restores them all · /commit commits them'), '']);
  } },
  { name: 'commit', args: '[split|message]', group: 'Git', desc: 'Commit what the last task changed (split: one commit per package)', run: async (ctx, arg) => {
    const g = require('./git'), c = ctx.c;
    let e = g.lastShippable(ctx.engine.log(ctx.cwd));
    if (!e) {
      // The last task changed nothing (or was stopped): an earlier task's changes that are still uncommitted can go instead.
      const old = g.lastShippable(ctx.engine.log(ctx.cwd), { any: true });
      const dirty = old && await g.git(ctx.cwd, ['status', '--porcelain', '--', ...old.files.map(f => f.path)]).catch(() => '');
      const log = ctx.engine.log(ctx.cwd), at = old ? log.indexOf(old) : -1;
      const goal = at > 0 ? log.slice(0, at).reverse().find(x => x.kind === 'user' && !x.quick)?.text : '';
      if (!dirty?.trim() || !interactive(ctx) || !await sure(ctx, 'The last task changed nothing. Commit an earlier one?', 'Commit ' + old.files.length + ' file' + (old.files.length === 1 ? '' : 's'), tui.truncate(String(goal || old.shipping.message).replace(/\s+/g, ' '), 70), 'green')) {
        ctx.print([c.gray('  The last task has no changes to commit.' + (dirty?.trim() ? '' : ' Your own edits: git commit, or /diff to see them.'))]); return;
      }
      e = old;
    }
    const split = /^split$/i.test(String(arg || '').trim());
    try {
      if (split) {
        const made = await g.commitGroups(ctx.cwd, g.groups(e, ctx.engine.view(ctx.cwd).job?.workflow));
        ctx.print(['', ...made.map(m => '  ' + c.green('✔ ') + m), '']);
        return;
      }
      const message = String(arg || '').trim() || e.shipping.message;
      const out = await require('../shipping').operations().publish(ctx.cwd, e, { action: 'commit', message });
      ctx.print(['', '  ' + c.green('✔ ') + String(out).split('\n')[0].trim(), '']);
    } catch (err) { ctx.print([c.red('  ✖ ' + String(err.message).split('\n').slice(0, 3).join(' '))]); }
  } },
  { name: 'pr', args: '[title]', group: 'Git', desc: 'Open a draft pull request with the last task (needs gh)', run: async (ctx, arg) => {
    const g = require('./git'), c = ctx.c, e = g.lastShippable(ctx.engine.log(ctx.cwd));
    if (!e) { ctx.print([c.gray('  The last task has no changes to put in a pull request.')]); return; }
    if (!e.shipping.draft) { ctx.print([c.gray('  Only team tasks can open a pull request. Use /commit for this one.')]); return; }
    const [subject, ...rest] = String(e.shipping.message).split('\n');
    const title = String(arg || '').trim() || subject;
    const body = [String(e.text || '').slice(0, 6000), '', rest.join('\n').trim()].join('\n').trim();
    if (await sure(ctx, 'Open a draft pull request?', 'Push branch dualcode/' + g.slug(title), title, 'yellow')) {
      try {
        const out = await require('../shipping').operations().publish(ctx.cwd, e, { action: 'draft', branch: 'dualcode/' + g.slug(title), message: e.shipping.message, title, body });
        ctx.print(['', '  ' + c.green('✔ ') + String(out).trim().split('\n').pop(), '']);
      } catch (err) { ctx.print([c.red('  ✖ ' + String(err.message).split('\n').slice(0, 3).join(' '))]); }
    }
  } },
  { name: 'ci', args: '[base]', group: 'Git', desc: 'Cheap read-only review of this branch; fails on a blocking bug', run: async (ctx, arg) => {
    const g = require('./git'), c = ctx.c;
    const d = await g.branchDiff(ctx.cwd, String(arg || '').trim() || undefined).catch(() => null);
    if (!d?.diff.trim()) {
      let branch = ''; try { branch = require('node:child_process').execFileSync('git', ['branch', '--show-current'], { cwd: ctx.cwd, encoding: 'utf8', timeout: 3000 }).trim(); } catch {}
      const base = d?.base || 'the base';
      ctx.print([c.gray(branch && branch === String(base).replace(/^origin\//, '') ? '  You are on ' + branch + ' itself. /ci reviews a branch\'s commits against ' + base + '; for uncommitted work use /review.' : '  This branch has no commits beyond ' + base + '. Uncommitted work: /review.')]);
      return;
    }
    const r = ctx.quick ? await ctx.quick(g.ciPrompt(d), [], undefined, null, 'ask') : null;
    if (!r) return ctx.exec('run', g.ciPrompt(d));
    const v = g.verdict(r.text);
    ctx.print([v === 'fail' ? c.red('  ✖ Blocking problems found.') : v === 'pass' ? c.green('  ✔ Nothing blocking.') : c.yellow('  ! No clear verdict.')]);
  } },
  { name: 'hook', args: '[off]', group: 'Git', desc: 'Review every git push before it leaves (pre-push hook)', run: async (ctx, arg) => {
    const c = ctx.c, a = String(arg || '').trim().toLowerCase();
    let off = /^(off|remove|uninstall)$/.test(a);
    // No argument: say whether it is on and ask, instead of installing a hook (that spends a review on every push) unasked.
    if (!a) {
      let on = false;
      try { const dir = path.resolve(ctx.cwd, require('node:child_process').execFileSync('git', ['rev-parse', '--git-path', 'hooks'], { cwd: ctx.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()); on = (fs.readFileSync(path.join(dir, 'pre-push'), 'utf8')).includes(require('./git').HOOK_MARK); } catch {}
      if (!interactive(ctx)) { ctx.print(['  Pre-push review is ' + (on ? c.green('on') : c.gray('off')) + c.gray(' · /hook on turns it on, /hook off turns it off. Each push runs a short read-only review (/ci).')]); return; }
      const got = await ask(ctx, { title: 'Pre-push review · ' + (on ? 'on' : 'off'), verbs: { enter: 'choose' }, rows: [
        on ? { label: 'Turn it off', note: 'git push works as before', value: 'off' } : { label: 'Turn it on', note: 'every git push first gets a short read-only review (/ci) that stops a blocking bug; uses some plan usage per push', value: 'on' },
        { label: 'Leave it ' + (on ? 'on' : 'off'), value: null }] });
      if (!got?.row.value) return;
      off = got.row.value === 'off';
    }
    try {
      const r = await require('./git').installHook(ctx.cwd, { remove: off });
      ctx.print(['  ' + (r.installed ? c.green('✔ Pre-push review on. ') + c.gray('Skip once: DUALCODE_SKIP=1 git push') : r.removed ? c.green('✔ Pre-push review off.') : r.exists ? c.yellow('! ' + r.file + ' exists and is not DualCode\'s. Left alone.') : c.gray('No DualCode hook to remove.'))]);
    } catch (e) { ctx.print([c.red('  ✖ Not a git repository.')]); }
  } },
  { name: 'resolve', group: 'Git', desc: 'Resolve merge conflicts, keeping both sides', run: async ctx => {
    const g = require('./git'), files = await g.conflicts(ctx.cwd).catch(() => []);
    if (!files.length) { ctx.print([ctx.c.gray('  No merge conflicts.')]); return; }
    return oneBuilder(ctx, g.resolvePrompt(files));
  } },
  { name: 'changelog', group: 'Git', desc: 'Draft a CHANGELOG entry from the commits since the last tag', run: async ctx => {
    const p = await require('./git').changelogPrompt(ctx.cwd).catch(() => null);
    if (!p) { ctx.print([ctx.c.gray('  No commits to write up.')]); return; }
    return oneBuilder(ctx, p.prompt);
  } },
  { name: 'explain', group: 'Work', desc: 'Explain this project', run: ctx => ctx.exec('chat', PRESETS.explain) },
  { name: 'fix-tests', group: 'Work', desc: 'Find and fix failing tests (runs them here first: no tokens when they pass)', run: async ctx => {
    // The suite runs locally first: a green suite costs nothing, and a red one hands the team the failures up front.
    const ch = require('../features/checks'), path = require('node:path'), c = ctx.c;
    const cmd = await ch.detect(ctx.cwd).catch(() => ''), args = cmd && ch.commandArgs(cmd);
    if (!args) return ctx.exec('run', PRESETS.tests);
    ctx.print([c.gray('  Running ' + cmd + ' here first…')]);
    const t0 = Date.now();
    let r;
    try { r = await ch.runCheck(args, path.join(ctx.cwd, '.dualcode', 'logs', 'fix-tests.log'), { cwd: ctx.cwd, env: process.env, timeout: 600000 }); }
    catch { return ctx.exec('run', PRESETS.tests); }
    const secs = ((Date.now() - t0) / 1000).toFixed(1) + 's';
    if (r.exit === 0) { ctx.print([c.green('  ✓ ') + cmd + ' passes' + c.gray(' (' + secs + '). Nothing to fix, no tokens spent.')]); return; }
    const tail = String(r.tail || '').split('\n').filter(l => l.trim());
    ctx.print([c.red('  ✖ ') + cmd + ' fails' + c.gray(' (' + secs + ')'), ...tail.slice(-8).map(l => c.gray('    ' + tui.truncate(l, (ctx.cols?.() || 100) - 6))), c.gray('  Sending the failures to the team…')]);
    return ctx.exec('run', PRESETS.tests + '\n\nThe suite (' + cmd + ') fails now. Its output:\n```\n' + tail.slice(-60).join('\n').slice(-6000) + '\n```');
  } },
  { name: 'init', group: 'Work', desc: 'Write .dualcode/RULES.md for this project', run: ctx => ctx.exec('run', PRESETS.init) },
  { name: 'mode', args: '[auto|team|plan|chat]', group: 'Work', desc: 'How messages are handled (shift+tab cycles)', run: async (ctx, arg) => {
    if (MODES.some(([m]) => m === arg)) return ctx.setMode(arg);
    if (!interactive(ctx)) { ctx.print(MODES.map(([m, d]) => '  ' + tui.pad(m, 6) + ctx.c.gray(d))); return; }
    const got = await ask(ctx, { title: 'Mode', verbs: { enter: 'switch' }, rows: MODES.map(([m, d]) => ({ label: m, note: d, value: m, current: ctx.state.mode === m })) });
    if (got) ctx.setMode(got.row.value);
  } },
  { name: 'chat', args: '[question]', group: 'Work', desc: 'A quick answer, or answer everything', run: (ctx, arg) => arg ? ctx.exec('chat', arg) : ctx.setMode('chat') },
  { name: 'team', args: '[task]', group: 'Work', desc: 'Run with the team, or send everything to the team', run: (ctx, arg) => arg ? ctx.exec('run', arg) : ctx.setMode('team') },
  { name: 'plan', args: '[task]', group: 'Work', desc: 'Plan first and ask before building', run: (ctx, arg) => arg ? ctx.exec('run', arg, { approvePlan: true }) : ctx.setMode('plan') },
  { name: 'auto', hidden: true, group: 'Work', desc: 'Decide per message (the default)', run: ctx => ctx.setMode('auto') },
  { name: 'todos', when: s => !!s.job, group: 'Task', desc: 'The current plan and where each package is', run: ctx => {
    const w = ctx.engine.view(ctx.cwd).job?.workflow, c = ctx.c;
    if (!w?.packages?.length) { ctx.print([c.gray('  No plan yet.')]); return; }
    ctx.print(['', ...w.packages.map((p, i) => '  ' + (p.status === 'done' ? c.green('✓') : p.running ? c.blue('◐') : c.gray('○')) + ' ' + c.gray(String(i + 1).padStart(2)) + '  ' + p.goal), '']);
  } },
  { name: 'approve', when: s => !!s.job?.awaitingApproval, args: '[1,3]', group: 'Task', desc: 'Build the plan that is waiting, or only some packages', run: async (ctx, arg) => {
    const v = ctx.engine.view(ctx.cwd), c = ctx.c;
    if (!v.job?.awaitingApproval) { ctx.print([c.gray('  No plan is waiting. /plan <task> makes one.')]); return; }
    const pk = v.job.workflow?.packages || [];
    if (String(arg || '').trim()) {
      const ctl = require('./control'), idx = ctl.pickList(arg, pk.length);
      if (!idx?.length) { ctx.print([c.yellow('  Name packages by number, like /approve 1,3 or /approve 2-4.')]); return; }
      ctx.print(['', '  ' + c.bold('Building ' + idx.length + ' of ' + pk.length), ...idx.map(i => '  ' + c.gray(String(i + 1).padStart(2)) + '  ' + pk[i].goal), '']);
      ctx.overrides.edits = ctl.keep(pk, idx);
      return ctx.exec('approve');
    }
    ctx.print(['', '  ' + c.bold('Plan') + c.gray(' · ' + pk.length + ' packages'), ...pk.map((p, i) => '  ' + c.gray(String(i + 1).padStart(2)) + '  ' + p.goal), '']);
    if (await sure(ctx, 'Build this plan?', 'Build it', pk.length + ' packages, built and reviewed', 'green')) return ctx.exec('approve');
  } },
  { name: 'queue', args: '[task|run|clear]', group: 'Task', desc: 'Line up tasks to run one after another, waiting for resets', run: async (ctx, arg) => {
    const q = require('./queue'), c = ctx.c, a = String(arg || '').trim();
    if (/^clear$/i.test(a)) { q.clear(ctx.store, ctx.cwd); ctx.print([c.gray('  Queue cleared.')]); return; }
    if (/^(run|start|go)$/i.test(a)) {
      const n = await q.runAll({ store: ctx.store, cwd: ctx.cwd, engine: ctx.engine, exec: t => ctx.exec(tui.intent(t) === 'task' ? 'run' : 'chat', t), say: l => ctx.print(l.map(x => c.gray('  ' + x))) });
      ctx.print([c.gray('  Queue done: ' + n + ' task' + (n === 1 ? '' : 's') + ' ran.')]);
      return;
    }
    if (a) { const it = q.add(ctx.store, ctx.cwd, a); ctx.print([it ? c.green('  ✔ Queued. ') + c.gray('/queue run starts it, or leave it for `dualcode queue`.') : c.yellow('  The queue holds up to ' + q.MAX + ' tasks.')]); return; }
    const list = q.load(ctx.store, ctx.cwd).slice(-15);
    if (!list.length) { ctx.print([c.gray('  The queue is empty. /queue <task> adds one.')]); return; }
    const mark = { waiting: c.gray('○'), running: c.accent('◐'), done: c.green('✔'), blocked: c.yellow('!'), failed: c.red('✖') };
    ctx.print(['', ...list.map(i => '  ' + (mark[i.status] || '·') + ' ' + tui.truncate(i.prompt.split('\n')[0], (ctx.cols?.() || 100) - 8)), '', c.gray('  /queue run · /queue clear'), '']);
  } },
  { name: 'mine', when: s => !!s.job?.awaitingApproval, args: '<N>', group: 'Task', desc: "Take a package yourself: the team builds the rest", run: async (ctx, arg) => {
    const v = ctx.engine.view(ctx.cwd), c = ctx.c, pk = v.job?.workflow?.packages || [];
    if (!v.job?.awaitingApproval) { ctx.print([c.gray('  This works on a plan that waits for approval (/plan <task>).')]); return; }
    const ctl = require('./control'), take = ctl.pickList(arg, pk.length);
    if (!take?.length) { ctx.print([c.yellow('  Say which package, like /mine 2.')]); return; }
    const rest = pk.map((_, i) => i).filter(i => !take.includes(i));
    ctx.print(['', '  ' + c.bold('Yours'), ...take.flatMap(i => ['  ' + c.accent(String(i + 1).padStart(2)) + '  ' + pk[i].goal, c.gray('      files: ' + pk[i].files), c.gray('      done when: ' + pk[i].check)]), '']);
    if (!rest.length) { ctx.print([c.gray('  That is the whole plan. /close it when you are done.')]); return; }
    ctx.overrides.edits = ctl.keep(pk, rest);
    return ctx.exec('approve');
  } },
  { name: 'edit', when: s => !!s.job?.awaitingApproval, group: 'Task', desc: 'Edit the waiting plan in your $EDITOR, then build it', run: async ctx => {
    const v = ctx.engine.view(ctx.cwd), c = ctx.c, pk = v.job?.workflow?.packages || [];
    if (!v.job?.awaitingApproval) { ctx.print([c.gray('  No plan is waiting. /plan <task> makes one.')]); return; }
    const r = await (ctx.suspend ? ctx.suspend(() => require('./control').editInEditor(pk)) : require('./control').editInEditor(pk));
    if (r.error) { ctx.print([c.red('  ✖ ' + r.error)]); return; }
    if (!r.edits) { ctx.print([c.gray('  No change. /approve builds the plan as it is.')]); return; }
    ctx.print(['', '  ' + c.bold('Edited plan') + c.gray(' · ' + r.edits.length + ' packages'), ...r.edits.map((e, i) => '  ' + c.gray(String(i + 1).padStart(2)) + '  ' + e.goal), '']);
    if (await sure(ctx, 'Build the edited plan?', 'Build it', r.edits.length + ' packages', 'green')) { ctx.overrides.edits = r.edits; return ctx.exec('approve'); }
  } },
  { name: 'why', when: s => !!s.job, group: 'Task', desc: 'Why each step went to the model it did', run: ctx => {
    const c = ctx.c, lab = id => ctx.cfg.profiles?.find(p => p.id === id)?.label || id;
    const rows = require('./control').why(ctx.engine.log(ctx.cwd), lab);
    if (!rows.length) { ctx.print([c.gray('  No team steps yet in this task.')]); return; }
    ctx.print(['', ...rows.map(r => '  ' + require('./tui').pad(r.step, 11) + c.bold(r.who) + c.gray('  ' + r.reason)), '']);
  } },
  { name: 'pause', when: s => !!s.running, group: 'Task', desc: 'Stop the running task; /resume continues from the last finished step', run: async ctx => {
    if (!ctx.engine.isRunning?.()) { ctx.print([ctx.c.gray('  Nothing is running.')]); return; }
    ctx.engine.stop();
    ctx.print([ctx.c.gray('  Pausing. /resume continues; finished steps are kept.')]);
  } },
  { name: 'tab', args: '[folder]', group: 'Session', desc: 'Open another DualCode session (tmux window or a new terminal tab)', run: (ctx, arg) => {
    const c = ctx.c, path = require('node:path'), dir = path.resolve(ctx.cwd, String(arg || '').trim() || '.');
    if (!require('node:fs').existsSync(dir)) { ctx.print([c.red('  ✖ No such folder: ' + dir)]); return; }
    const argv = [process.execPath, require.main?.filename || path.join(__dirname, '..', '..', 'bin', 'dualcode.js')];
    const sh = argv.map(x => "'" + x.replace(/'/g, "'\\''") + "'").join(' ');
    const cp = require('node:child_process');
    const tries = process.env.TMUX ? [['tmux', ['new-window', '-c', dir, sh]]]
      : process.env.KITTY_WINDOW_ID ? [['kitty', ['@', 'launch', '--type=tab', '--cwd', dir, ...argv]]]
      : process.env.WT_SESSION ? [['wt.exe', ['-w', '0', 'nt', '-d', dir, ...argv]]]
      : process.env.WEZTERM_PANE ? [['wezterm', ['cli', 'spawn', '--cwd', dir, '--', ...argv]]]
      : process.env.KONSOLE_VERSION ? [['konsole', ['--new-tab', '--workdir', dir, '-e', ...argv]]]
      : process.env.TERM_PROGRAM === 'iTerm.app' ? [['osascript', ['-e', 'tell application "iTerm" to tell current window to create tab with default profile command "cd ' + dir.replace(/"/g, '') + ' && ' + sh.replace(/"/g, '') + '"']]]
      : process.env.TERM_PROGRAM === 'Apple_Terminal' ? [['osascript', ['-e', 'tell application "Terminal" to do script "cd ' + dir.replace(/"/g, '') + ' && ' + sh.replace(/"/g, '') + '"']]]
      // VTE terminals: Ptyxis (Fedora, Bluefin, Ubuntu 25.10+) first, then GNOME Terminal.
      : process.env.VTE_VERSION || process.env.PTYXIS_VERSION ? [['ptyxis', ['--tab', '--working-directory=' + dir, '--', ...argv]], ['gnome-terminal', ['--tab', '--working-directory=' + dir, '--', ...argv]]] : [];
    for (const [bin, args] of tries) { const r = cp.spawnSync(bin, args, { stdio: 'ignore', timeout: 8000 }); if (!r.error && !r.status) { ctx.print([c.green('  ✔ A new tab opened with DualCode in ' + dir)]); return; } }
    ctx.print([c.gray('  Open a new terminal tab and run ') + c.accent('dualcode') + c.gray(' in ' + dir + '. Each folder keeps its own session.')]);
  } },
  { name: 'tmux', hidden: true, group: 'Session', desc: 'Watch this run live in a tmux pane beside you', run: ctx => {
    const c = ctx.c;
    if (!process.env.TMUX) { ctx.print([c.gray('  Run DualCode inside tmux, or run ') + c.accent('dualcode watch') + c.gray(' in another terminal.')]); return; }
    const r = require('node:child_process').spawnSync('tmux', ['split-window', '-h', '-d', '-c', ctx.cwd, process.execPath + ' ' + JSON.stringify(require.main?.filename || 'dualcode') + ' watch'], { stdio: 'ignore' });
    ctx.print([r.status ? c.red('  ✖ tmux could not open a pane.') : c.green('  ✔ Watching in the pane on the right.')]);
  } },
  { name: 'resume', args: '[search]', group: 'Task', desc: 'Pick a conversation to continue', run: async (ctx, arg) => {
    const c = ctx.c, list = conversations(ctx);
    const v = ctx.engine.view(ctx.cwd);
    if (!interactive(ctx)) {
      if (v.canResume) return ctx.exec('resume');
      ctx.print(list.length ? ['', ...list.slice(0, 12).map(x => '  ' + tui.pad(ago(x.t), 12) + x.title + c.gray('  ' + x.status)), ''] : [c.gray('  Nothing to resume yet.')]);
      return;
    }
    if (!list.length) { ctx.print([c.gray('  Nothing to resume yet. Your tasks and questions show up here.')]); return; }
    // /resume last (dualcode -c): the open task, else the newest conversation, with no picker.
    if (arg === 'last') {
      if (v.canResume) return v.job?.awaitingApproval ? find('approve').run(ctx, '') : ctx.exec('resume');
      if (!list[0]) { ctx.print([c.gray('  Nothing to continue yet.')]); return; }
    }
    const q = arg === 'last' ? '' : String(arg || '').toLowerCase();
    const picked = arg === 'last' ? { row: { value: list[0] } } : null;
    const rows = list.filter(x => !q || x.title.toLowerCase().includes(q)).map(x => ({ group: x.open ? 'Open' : day(x.t), label: x.title, current: !!x.open,
      note: [x.status, ago(x.t), x.files ? x.files + ' file' + (x.files === 1 ? '' : 's') : '', x.kind === 'chat' ? 'chat' : ''].filter(Boolean).join(' · '), value: x }));
    const got = picked || await ask(ctx, { title: 'Resume a conversation', rows, verbs: { enter: 'resume' }, labelMax: 70,
      hint: 'The open task continues where it stopped. An earlier one comes back as context: your next message picks up from it.' });
    if (!got) return;
    const x = got.row.value;
    if (x.open) {
      if (v.job?.awaitingApproval) return find('approve').run(ctx, '');
      return ctx.exec('resume');
    }
    await ctx.engine.recall(ctx.cwd, { title: x.title, text: x.handoff });
    if (ctx.recent) ctx.recent.push({ role: 'user', text: 'Context from an earlier conversation in this folder:\n' + x.handoff.slice(0, 2500) }, { role: 'assistant', text: 'Got it. I will continue from there.' });
    const W = (ctx.cols?.() || 100);
    ctx.print(['', '  ' + c.accent('↺ ') + c.bold(tui.truncate(x.title, W - 8)), c.gray('    ' + [x.status, ago(x.t)].filter(Boolean).join(' · ')),
      ...(x.recap ? tui.markdown(x.recap.length > 1200 ? x.recap.slice(0, 1200) + '…' : x.recap, c, W - 2, '    ') : []),
      '', c.gray('  Continuing from here. Your next message picks up from this conversation.'), '']);
  } },
  { name: 'undo', group: 'Task', desc: 'Restore the files the last task changed', run: async ctx => {
    const u = ctx.engine.view(ctx.cwd).undo || {};
    if (!u.available && interactive(ctx)) { ctx.print([ctx.c.gray(u.done ? '  The last task is undone already.' : '  Nothing to undo.')]); return; }
    if (await sure(ctx, 'Undo the last task?', 'Restore ' + (u.count || '') + ' file' + (u.count === 1 ? '' : 's'), 'Puts them back as they were before it ran', 'yellow')) return ctx.exec('undo');
  } },
  { name: 'rewind', hidden: true, group: 'Task', desc: 'Same as /undo', run: ctx => find('undo').run(ctx, '') },
  { name: 'close', when: s => !!s.job, group: 'Task', desc: 'Close the open task', run: async ctx => {
    const j = ctx.engine.view(ctx.cwd).job;
    if (!j || (j.finished && interactive(ctx))) { ctx.print([ctx.c.gray('  No open task.')]); return; }
    if (await sure(ctx, 'Close the open task?', 'Close it', j.goal, 'yellow')) return ctx.exec('close');
  } },
  { name: 'config', group: 'Session', desc: 'Change DualCode settings', run: async ctx => {
    const c = ctx.c, val = s => { const v = ctx.conf.get(s.key); return s.values === BOOL ? (v ? 'on' : 'off') : String(v ?? ''); };
    if (!interactive(ctx)) {
      ctx.print(['', '  ' + c.bold('Settings from'), ...(ctx.conf.sources.length ? ctx.conf.sources.map(s => '    ' + s) : ['    Defaults']), '',
        ...SETTINGS.map(s => '  ' + tui.pad(s.label, 22) + val(s)), '']);
      return;
    }
    const put = (s, v) => {
      ctx.save({ [s.key]: s.values === BOOL ? v === 'on' : /^\d+$/.test(v) ? Number(v) : v });
      if (s.key === 'eco') ctx.state.eco = '';
      ctx.reload();
    };
    for (let start = 0;;) {
      const rows = SETTINGS.map(s => ({ label: s.label, note: s.note, efforts: s.values, effort: val(s), value: s }));
      const got = await ask(ctx, { title: 'Settings', rows, start, verbs: { value: 'change', enter: 'next value' }, onValue: (r, v) => put(r.value, v),
        hint: 'Changes are saved as you make them, in ~/.dualcode/settings.json, and apply to the next message.' });
      if (!got) return;
      const s = got.row.value, at = s.values.indexOf(got.effort);
      put(s, s.values[(at + 1) % s.values.length]);
      start = SETTINGS.indexOf(s);
    }
  } },
  { name: 'vibe', args: '[scene|auto|off]', group: 'Session', desc: 'The scene above the input box: the sky, a holiday, or off', run: async (ctx, arg) => {
    const vibes = require('./vibes'), c = ctx.c, now = ctx.conf.get('vibe') || 'auto', today = vibes.pick('auto', new Date());
    const named = id => vibes.SCENES[id]?.name || id;
    if (!arg) {
      if (!interactive(ctx)) { ctx.print([c.gray('  Vibe: ' + (now === 'auto' ? 'auto (today ' + named(today.id) + ')' : named(now)) + '. /vibe <scene>, /vibe auto or /vibe off. Scenes: ' + vibes.LIST.map(s => s.id).join(', '))]); return; }
      const rows = [
        { label: 'Auto', note: 'Today: ' + named(today.id) + ' · follows the clock and the holidays', value: 'auto', current: now === 'auto' },
        { label: 'Off', note: 'No scene, just the box', value: 'off', current: now === 'off' },
        ...vibes.LIST.map(s => ({ group: s.sky ? 'The sky' : 'Holidays', label: s.name, note: vibes.greeting(vibes.pick(s.id, new Date())), value: s.id, current: now === s.id }))];
      const got = await ask(ctx, { title: 'Vibe', verbs: { enter: 'choose' }, rows, labelMax: 24 });
      if (!got) return;
      arg = got.row.value;
    }
    if (arg !== 'auto' && arg !== 'off' && !vibes.SCENES[arg]) { ctx.print([c.yellow('  No scene called ' + arg + '. /vibe lists them.')]); return; }
    ctx.save({ vibe: arg === 'auto' ? undefined : arg }); ctx.reload();
    ctx.print([c.green('  ✓ ') + 'Vibe: ' + c.bold(arg === 'auto' ? 'auto' : arg === 'off' ? 'off' : named(arg)) + c.gray(arg === 'auto' ? ' · today ' + named(today.id) : '')]);
  } },
  { name: 'add-dir', args: '<folder>', group: 'Session', desc: 'Let the team also read and edit another folder', run: (ctx, arg) => {
    const fs = require('node:fs'), path = require('node:path'), c = ctx.c;
    const now = ctx.overrides.addDirs || [];
    if (!arg) { ctx.print([c.gray(now.length ? '  Also working in: ' + now.join(', ') : '  Only this folder. /add-dir ../shared adds another (Claude Code, Codex and Gemini see it).')]); return; }
    const dir = path.resolve(ctx.cwd, String(arg).replace(/^~(?=\/|$)/, require('node:os').homedir()));
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) { ctx.print([c.yellow('  No such folder: ' + dir)]); return; }
    ctx.overrides.addDirs = [...new Set([...now, dir])];
    ctx.print([c.green('  ✓ ') + 'The team can also work in ' + c.bold(dir) + c.gray(' for this session · "addDirs" in settings keeps it')]);
  } },
  { name: 'security-review', group: 'Work', desc: 'A security review of your uncommitted changes (reads only)', run: ctx => ctx.exec('chat', PRESETS.security, { readOnly: true }) },
  { name: 'pr-comments', args: '[PR]', group: 'Work', desc: 'The review comments on this branch\'s pull request (no tokens)', run: (ctx, arg) => {
    const cp = require('node:child_process'), c = ctx.c;
    const gh = a => cp.execFileSync('gh', a, { cwd: ctx.cwd, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
    let pr;
    try { pr = JSON.parse(gh(['pr', 'view', ...(arg ? [String(arg).replace(/^#/, '')] : []), '--json', 'number,title,url,comments,reviews'])); }
    catch (e) {
      const why = String(e.stderr || e.message || '');
      const say = /ENOENT/.test(e.message) ? 'This needs the GitHub CLI: install gh, then gh auth login.'
        : /no git remotes|not a git repository/i.test(why) ? 'This folder has no GitHub remote, so there is no pull request to read.'
        : /auth login|not logged/i.test(why) ? 'The GitHub CLI is not signed in. Run gh auth login, then try again.'
        : /no pull requests? found/i.test(why) ? 'This branch has no pull request yet. /pr opens a draft one.'
        : why.split('\n')[0] || 'No pull request for this branch.';
      ctx.print([c.yellow('  ' + say)]); return;
    }
    let inline = [];
    try { inline = JSON.parse(gh(['api', 'repos/{owner}/{repo}/pulls/' + pr.number + '/comments', '--paginate'])); } catch {}
    const W = (ctx.cols?.() || 100) - 6, out = ['', '  ' + c.bold('#' + pr.number + ' ' + pr.title) + c.gray('  ' + pr.url)];
    const body = (who, where, text) => { out.push('', '  ' + c.accent(who) + (where ? c.gray('  ' + where) : '')); for (const l of tui.wrap(String(text || '').trim(), W, '    ')) out.push(l); };
    for (const r of pr.reviews || []) if (String(r.body || '').trim()) body(r.author?.login || '?', r.state?.toLowerCase().replace('_', ' '), r.body);
    for (const x of inline) body(x.user?.login || '?', x.path + (x.line ? ':' + x.line : ''), x.body);
    for (const x of pr.comments || []) body(x.author?.login || '?', 'comment', x.body);
    if (out.length === 2) out.push(c.gray('  No comments yet.'));
    ctx.print([...out, '', c.gray('  Ask the team to address them: "fix the review comments on #' + pr.number + '".'), '']);
  } },
  { name: 'style', args: '[concise|normal|explanatory|learning]', group: 'Session', desc: 'How answers are written (like output styles)', run: async (ctx, arg) => {
    const STY = [['concise', 'As short as the answer allows'], ['normal', 'Direct answers, the default'], ['explanatory', 'The answer and the why behind it'], ['learning', 'Teaches step by step, leaves small exercises']];
    const now = ctx.state.style || ctx.cfg.answerStyle || 'normal';
    if (!STY.some(([k]) => k === arg)) {
      if (!interactive(ctx)) { ctx.print([ctx.c.gray('  Style is ' + now + '. /style concise, normal, explanatory or learning.')]); return; }
      const got = await ask(ctx, { title: 'Answer style', verbs: { enter: 'choose' }, rows: STY.map(([k, d]) => ({ label: k, note: d, value: k, current: k === now })), hint: '/config saves it for every session' });
      if (!got) return;
      arg = got.row.value;
    }
    ctx.state.style = arg; ctx.print([ctx.c.green('  ✓ ') + 'Answers: ' + ctx.c.bold(arg) + ctx.c.gray(' for this session')]);
  } },
  { name: 'eco', args: '[eco|balanced|max]', group: 'Session', desc: 'How much to spend on this session', run: async (ctx, arg) => {
    const now = ctx.cfg.eco;
    if (!ECO.some(([e]) => e === arg)) {
      if (!interactive(ctx)) { ctx.print([ctx.c.gray('  Eco is ' + now + '. /eco eco, /eco balanced or /eco max.')]); return; }
      const got = await ask(ctx, { title: 'Spending for this session', verbs: { enter: 'choose' }, rows: ECO.map(([e, d]) => ({ label: e, note: d, value: e, current: e === now })), hint: '/config saves it for every session.' });
      if (!got) return;
      arg = got.row.value;
    }
    ctx.state.eco = arg; ctx.print([ctx.c.green('  ✓ ') + 'Spending: ' + ctx.c.bold(arg) + ctx.c.gray(' for this session')]);
  } },
  { name: 'memory', group: 'Session', desc: 'The project rules every agent reads', run: async ctx => {
    const file = path.join(ctx.cwd, '.dualcode', 'RULES.md'), rules = readRules(ctx.cwd), c = ctx.c;
    if (!interactive(ctx)) return openEditor(ctx, file);
    const lines = rules.split('\n').filter(l => /^\s*[-*]\s/.test(l)).length;
    const got = await ask(ctx, { title: 'Project rules', verbs: { enter: 'choose' }, rows: [
      { label: 'Show them', note: rules ? lines + ' rules in .dualcode/RULES.md' : 'None yet', value: 'show' },
      { label: 'Edit', note: 'Opens ' + path.basename(process.env.VISUAL || process.env.EDITOR || 'nano'), value: 'edit' },
      { label: 'Add one', note: 'Type # and the rule at the prompt, for example # use pnpm, not npm', value: 'add' },
      { label: 'Write them for me', note: 'The team reads the code and writes the rules (/init)', value: 'init' }] });
    const v = got?.row.value;
    if (v === 'show') ctx.print(rules ? ['', ...tui.markdown(rules, c, ctx.cols?.() || 100), ''] : [c.gray('  No rules yet. /init writes them, or type # and a rule.')]);
    else if (v === 'edit') openEditor(ctx, file);
    else if (v === 'add') ctx.print([c.gray('  Type # followed by the rule, for example: ') + '# run pnpm test before saying done']);
    else if (v === 'init') return ctx.exec('run', PRESETS.init);
  } },
  { name: 'context', group: 'Session', desc: 'What the next message starts with', run: ctx => {
    const v = ctx.engine.view(ctx.cwd), c = ctx.c, rules = readRules(ctx.cwd);
    const row = (k, val) => '  ' + c.bold(tui.pad(k, 28)) + val, nat = v.memory?.native, ctxT = nat?.contextTokens || 0;
    const meter = n => { const pct = Math.min(1, n / 200000), w = 20, f = Math.round(pct * w); return (pct > 0.75 ? c.yellow : c.accent)('█'.repeat(f)) + c.gray('░'.repeat(w - f)) + c.gray(' ' + compact(n) + ' of ~200k'); };
    ctx.print(['', row('Handoff from earlier tasks', v.memory?.hasHandoff ? 'yes' : c.gray('none')),
      row('Project rules', rules ? rules.length + ' characters in .dualcode/RULES.md' : c.gray('none · /init writes them')),
      row('Chat session', nat ? 'continues the last answer' : c.gray('starts fresh')),
      ...(ctxT ? [row('Context in that session', meter(ctxT))] : []),
      '', c.gray('  /clear starts over without the handoff. A session that grows past ~150k starts fresh with a short handoff by itself.'), '']);
  } },
  { name: 'compact', group: 'Session', desc: 'Start the chat fresh with a short handoff instead of the long session', run: async ctx => {
    const v = ctx.engine.view(ctx.cwd), c = ctx.c;
    if (!v.memory?.native) { ctx.print([c.gray('  Nothing to compact: the next message already starts fresh, with only a short handoff.')]); return; }
    // The handoff is kept already; dropping the native session makes the next answer start from it.
    if (ctx.engine.forgetSession) { await ctx.engine.forgetSession(ctx.cwd); ctx.print([c.green('  ✓ ') + 'The next message starts a fresh session from the short handoff (' + compact(v.memory.native.contextTokens || 0) + ' tokens of context dropped).']); return; }
    return ctx.run('context');
  } },
  { name: 'cost', group: 'Session', desc: 'Time and tokens this session', run: ctx => {
    const t = ctx.totals, c = ctx.c;
    ctx.print(['', '  ' + c.bold('This session'), '    Messages      ' + t.messages + c.gray(' (' + t.quick + ' quick, ' + t.chats + ' answers, ' + t.tasks + ' team tasks)'),
      '    Time working  ' + (tui.clock(t.ms) || '0:00'), '    Tokens        ' + compact(t.fresh) + ' new · ' + compact(t.cached) + ' cached · ' + compact(t.written) + ' written',
      c.gray('    Plan usage per account: /usage'), '']);
  } },
  { name: 'status', group: 'Session', desc: 'Version, folder, settings and accounts', run: ctx => ctx.exec('status') },
  { name: 'budget', args: '[100k|off]', group: 'Session', desc: 'Token budget for each task in this session', run: (ctx, arg) => {
    const { tokensOf } = require('./main'), { compact } = require('./tui');
    const a = String(arg || '').trim().toLowerCase();
    if (a === 'off' || a === '0') { ctx.overrides.budget = 0; ctx.print([ctx.c.gray('  No token budget. Tasks run until they are done.')]); return; }
    if (!a) { ctx.print([ctx.c.gray('  ' + (ctx.overrides.budget ? 'Budget: ' + compact(ctx.overrides.budget) + ' tokens per task. /budget off removes it.' : 'No budget. /budget 200k stops a task once it has used 200k tokens.'))]); return; }
    const n = tokensOf(a);
    if (!n) { ctx.print([ctx.c.yellow('  Write a token count, like /budget 150k.')]); return; }
    ctx.overrides.budget = n;
    ctx.print([ctx.c.gray('  Budget: ' + compact(n) + ' tokens per task. A task stops at its next saved step once it passes it; /resume continues.')]);
  } },
  { name: 'report', group: 'Session', desc: 'Show the whole report of the last task', run: ctx => {
    const log = ctx.engine.log?.(ctx.cwd) || [];
    const last = [...log].reverse().find(e => e.kind === 'result' || e.kind === 'blocked');
    if (!last) { ctx.print([ctx.c.gray('  No finished task yet in this folder.')]); return; }
    const { renderEntry } = require('./render');
    ctx.print(renderEntry(last, { color: ctx.c.bold('x') !== 'x', cols: ctx.cols(), live: true, full: true, label: id => (ctx.cfg.profiles || []).find(p => p.id === id)?.label || id }));
  } },
  { name: 'export', args: '[file]', group: 'Session', desc: 'Save this conversation to a Markdown file', run: (ctx, arg) => {
    const log = ctx.engine.log(ctx.cwd).filter(e => ['user', 'agent', 'plan', 'result', 'blocked', 'notice', 'error'].includes(e.kind));
    if (!log.length) { ctx.print([ctx.c.gray('  Nothing to save yet: this conversation is empty.')]); return; }
    // By default next to DualCode's other files (left out of git), not in the project root where git add . takes it.
    const file = arg ? path.resolve(ctx.cwd, arg) : path.join(ctx.cwd, '.dualcode', 'exports', 'session-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.md');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!arg) require('../continuity').excludeRunFiles(ctx.cwd).catch(() => {});
    const md = log.map(e => e.kind === 'user' ? '## ❯ ' + e.text : e.kind === 'plan' ? '**Plan**\n\n' + (e.packages || []).map((p, i) => (i + 1) + '. ' + p.goal).join('\n') : e.kind === 'notice' ? '> ' + e.text : e.text).join('\n\n');
    fs.writeFileSync(file, '# DualCode session\n\n' + md + '\n');
    ctx.print([ctx.c.green('  ✓ ') + ctx.c.gray('Saved ' + log.length + ' entries to ' + path.relative(ctx.cwd, file) + (arg ? '' : ' · /export name.md saves it elsewhere'))]);
  } },
  { name: 'clear', group: 'Session', desc: 'Clear the screen and start a fresh conversation', run: async ctx => { await ctx.engine.forget(ctx.cwd); ctx.clearScreen(); } },
  { name: 'release-notes', args: '[version]', group: 'DualCode', desc: "What's new in DualCode", run: (ctx, arg) => {
    // The section of the CHANGELOG that ships with this copy, rendered here; the web page only as a fallback.
    const c = ctx.c, url = 'https://github.com/NaderDweik/dualcode/releases';
    let text = '';
    try { text = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', 'CHANGELOG.md'), 'utf8'); } catch {}
    const parts = text.split(/^## /m).slice(1), want = String(arg || '').trim().replace(/^v/, '');
    const mine = require('../../package.json').version;
    const sec = (want ? parts.find(p => p.startsWith(want)) : parts.find(p => p.startsWith(mine + '\n') || p.startsWith(mine + ' ')) || parts[0]) || '';
    if (!sec) { ctx.print([c.gray('  ' + (want ? 'No notes for ' + want + ' here. ' : '') + 'All releases: ' + url)]); return; }
    const [head, ...body] = sec.trim().split('\n'), W = Math.min((ctx.cols?.() || 100) - 2, 110);
    const lines = tui.markdown(body.join('\n').trim(), c, W, '  ');
    const max = 60, more = lines.length > max;
    ctx.print(['', '  ' + c.bold('DualCode ' + head.trim()), ...lines.slice(0, max), ...(more ? [c.gray('  … ' + (lines.length - max) + ' more lines')] : []),
      '', c.gray('  Older: /release-notes <version> · ' + url), '']);
  } },
  { name: 'voice', args: '[on|off|lang <code>]', group: 'Session', desc: 'Talk instead of typing: hold Space in an empty box (speech to text on this machine)', run: async (ctx, arg) => {
    const v = require('./voice'), c = ctx.c, path = require('node:path'), os = require('node:os');
    const home = process.env.DUALCODE_HOME || path.join(os.homedir(), '.dualcode');
    const a = String(arg || '').trim(), on = ctx.conf.get('voice') === true;
    const st = () => v.status({ home, setting: { whisper: ctx.conf.get('whisperPath'), model: ctx.conf.get('voiceModel') } });
    if (/^off$/i.test(a)) { ctx.save({ voice: false }); ctx.reload(); ctx.print([c.gray('  Voice is off. /voice turns it on again.')]); return; }
    const lang = /^lang(?:uage)?\s+(\S+)$/i.exec(a);
    if (lang) { const code = lang[1].toLowerCase(); ctx.save({ voiceLanguage: code }); ctx.reload(); ctx.print([c.green('  ✓ ') + 'Voice language: ' + (code === 'auto' ? 'detected each time' : code)]); return; }
    let s = st();
    if (on && !s.missing.length && !/^on$/i.test(a)) {
      ctx.print(['', '  ' + c.green('● ') + c.bold('Voice is on') + c.gray(' · hold Space in an empty box and talk; let go and edit the text before Enter'),
        c.gray('    A tap records until the next Space or Enter · Esc cancels · /voice off turns it off'),
        c.gray('    Recorder ' + path.basename(s.recorder[0]) + ' · speech to text whisper.cpp' + (s.server ? ', kept loaded while you talk' : '') + (s.vad ? ' · noise filter on' : '') + ' · model ' + path.basename(s.model) + ' · language ' + (ctx.conf.get('voiceLanguage') || 'auto')), '']);
      return;
    }
    // Setup: what is missing, one step at a time, nothing installed without a yes.
    if (!s.recorder) { ctx.print([c.yellow('  ! No sound recorder found.') + c.gray(process.platform === 'darwin' ? ' Install one: brew install sox' : ' Install alsa-utils (arecord) or pipewire-utils (pw-record), then /voice again.')]); return; }
    if (!s.whisper) {
      const brew = v.which('brew');
      if (!brew) { ctx.print([c.yellow('  ! Speech to text needs whisper.cpp.') + c.gray(' Install it (github.com/ggml-org/whisper.cpp, or your package manager\'s whisper-cpp), then /voice again.')]); return; }
      if (!await sure(ctx, 'Install whisper.cpp?', 'Install with Homebrew', 'brew install whisper-cpp · turns speech into text on this machine, no audio leaves it', 'green')) return;
      ctx.print([c.gray('  Installing whisper.cpp…')]);
      const code = await new Promise(res => { const ch = require('node:child_process').spawn(brew, ['install', 'whisper-cpp'], { stdio: ['ignore', 'ignore', 'pipe'] }); let err = ''; ch.stderr.on('data', d => { err += d; }); ch.on('close', k => res(k ? err.trim().split('\n').pop() || 'exit ' + k : 0)); ch.on('error', e => res(e.message)); });
      s = st();
      if (code || !s.whisper) { ctx.print([c.red('  ✖ The install did not work: ') + String(code || 'whisper-cli not found afterwards')]); return; }
      ctx.print([c.green('  ✓ ') + 'whisper.cpp installed']);
    }
    if (!s.model) {
      if (!await sure(ctx, 'Download the speech model?', 'Download it (' + v.MODEL_MB + ' MB)', 'whisper base · English, Arabic and 97 more languages · saved in ' + s.modelPath.replace(os.homedir(), '~'), 'green')) return;
      const out = process.stderr, tty = !!out.isTTY;
      let shown = -1;
      try {
        await v.download(v.MODEL_URL, s.modelPath, { onProgress: (got, total) => {
          const pct = total ? Math.floor(got / total * 100) : 0;
          if (pct === shown) return; shown = pct;
          if (tty) out.write('\r\x1b[2K  ' + c.gray('Downloading the speech model ') + tui.progress(pct, 100, c, 24) + c.gray(' ' + pct + '% · ' + Math.round(got / 1e6) + ' of ' + Math.round(total / 1e6) + ' MB'));
        } });
        if (tty) out.write('\r\x1b[2K');
      } catch (e) { if (tty) out.write('\r\x1b[2K'); ctx.print([c.red('  ✖ ' + e.message)]); return; }
      await v.download(v.VAD_URL, s.vadPath).catch(() => {}); // the speech detector, under 1 MB
      ctx.print([c.green('  ✓ ') + 'Speech model saved']);
      s = st();
    }
    ctx.save({ voice: true }); ctx.reload();
    ctx.print([c.green('  ✓ ') + c.bold('Voice is on.') + c.gray(' Hold Space in an empty box and talk; let go, check the text, press Enter.')]);
  } },
  { name: 'pet', args: '[name …|kind …|colour …|style …|on|off]', group: 'Fun', desc: 'Your pet: pet it, feed it, rename it, change its kind and colour', run: (ctx, arg) => petCommand(ctx, arg) },
  { name: 'bit', hidden: true, desc: 'Your pet', run: (ctx, arg) => petCommand(ctx, arg) },
  { name: 'buddy', hidden: true, desc: 'Your pet', run: (ctx, arg) => petCommand(ctx, arg) },
  { name: 'feed', hidden: true, group: 'Fun', desc: 'Give your pet a treat', run: async ctx => {
    const c = ctx.c, petMod = require('./pet');
    ctx.state.pet = { mood: 'treat', at: Date.now(), say: petMod.line('feed') };
    ctx.print([c.yellow('  ◦ ') + c.bold(ctx.catName()) + c.gray(' eats the treat.')]);
  } },
  { name: 'rubberduck', hidden: true, args: '[problem]', group: 'Fun', desc: 'Explain the problem to a rubber duck', run: (ctx, arg) => require('./eggs').rubberduck(ctx, arg) },
  { name: 'coffee', hidden: true, group: 'Fun', desc: 'A coffee break for you and the team', run: ctx => require('./eggs').coffee(ctx) },
  { name: 'groupchat', hidden: true, group: 'Fun', desc: 'Replay the last run as a team group chat', run: ctx => require('./groupchat').run(ctx) },
  { name: 'boss', hidden: true, group: 'Fun', desc: 'Replay the last fix as a boss fight', run: ctx => require('./boss').run(ctx) },
  { name: 'office', hidden: true, group: 'Fun', desc: 'Watch the last run as the team passing work between desks', run: ctx => require('./office').run(ctx) },
  { name: 'replay', args: '[chat|office|boss|n|list|export]', group: 'Fun', desc: 'Replay the last run at 10×, as a group chat, in the office or as a boss fight', run: (ctx, arg) => {
    const w = String(arg || '').trim().toLowerCase();
    const as = { chat: 'groupchat', groupchat: 'groupchat', office: 'office', boss: 'boss' }[w];
    return as ? require('./' + as).run(ctx) : require('./replay').run(ctx, arg);
  } },
  { name: 'race', args: '[task|reset]', group: 'Fun', desc: 'Two models build the same task in separate worktrees; the better build lands. Keeps a leaderboard', run: (ctx, arg) => require('./race').run(ctx, arg) },
  { name: 'sound', args: '[on|off|test]', group: 'Fun', desc: 'Soft sound cues when a run finishes or gets blocked (off by default)', run: (ctx, arg) => require('./sound').run(ctx, arg) },
  { name: 'map', args: '[folder]', group: 'Fun', desc: 'Your codebase as a galaxy; files the last run touched glow', run: (ctx, arg) => require('./map').run(ctx, arg) },
  { name: 'gc', hidden: true, desc: 'Team group chat', run: ctx => require('./groupchat').run(ctx) },
  { name: 'stats', group: 'Fun', desc: 'Your level, rank, streak and badges', run: async ctx => {
    const p = require('./progress'), fx = require('./fx'), c = ctx.c, s = p.load(ctx.store), lv = p.levelOf(s.xp), into = p.into(s.xp), W = 28;
    const bar = c.fx?.color ? fx.gradient(c.fx, '█'.repeat(Math.round(into * W)), [[140, 110, 255], [250, 210, 110]]) + c.gray('░'.repeat(W - Math.round(into * W))) : '[' + '#'.repeat(Math.round(into * W)).padEnd(W) + ']';
    const out = ['', '  ' + c.bold(p.rankOf(s.xp)) + c.gray(' · level ' + lv + ' · ' + s.xp + ' XP'), '  ' + bar + c.gray(' ' + (p.levelAt(lv + 1) - s.xp) + ' XP to level ' + (lv + 1)),
      (() => { const a = s.aura || 0, r = p.auraOf(a), col = p.auraColor(a, Date.now() / 1000); return '  ' + (c.fx?.color ? fx.paint(c.fx, col, '◉ ' + a.toLocaleString('en-US') + ' aura · ' + r.name) : '◉ ' + a + ' aura · ' + r.name) + c.gray(r.next ? ' · ' + (r.next - a).toLocaleString('en-US') + ' to the next rank' : ' · the top rank'); })(),
      '  ' + c.gray((s.streak > 1 ? '🔥 ' + s.streak + '-day streak · ' : '') + 'best ' + s.best + ' · ' + s.tasks + ' tasks · ' + (s.chats + s.quick) + ' messages · ' + s.files + ' files'), '', '  ' + c.bold('Badges')];
    for (const [id, name, how] of p.BADGES) out.push('  ' + (s.badges[id] ? c.yellow('✪ ') + name + c.gray(' · ' + s.badges[id]) : c.gray('○ ' + name + ' · ' + how)));
    const saved = require('./saved').total(ctx.store);
    if (saved) out.push('', '  ' + c.green(saved));
    out.push('', c.gray('  /wrapped plays your year · /share saves a card'));
    ctx.print(out);
  } },
  { name: 'wrapped', hidden: true, group: 'Fun', desc: 'Your year with DualCode, as a story', run: async ctx => {
    const w = require('./wrapped'), s = require('./progress').load(ctx.store), c = ctx.c;
    if (!s.lastDay) { ctx.print([c.gray('  Nothing to wrap yet. Ship a task first.')]); return; }
    const name = process.env.DUALCODE_NAME || require('node:os').userInfo().username;
    if (ctx.stdout?.isTTY && ctx.stdin?.isTTY) await w.play({ stdin: ctx.stdin, stdout: ctx.stdout, cap: c.fx }, w.slides(s, { name }));
    else ctx.print(w.slides(s, { name }).map(x => '  ' + x.kicker + ': ' + x.big + ' ' + c.gray(x.sub)));
    ctx.print([c.gray('  /share saves this as a card you can post.')]);
  } },
  { name: 'share', hidden: true, group: 'Fun', desc: 'Save your stats as an image to post', run: async ctx => {
    const w = require('./wrapped'), s = require('./progress').load(ctx.store), c = ctx.c, os = require('node:os'), fs = require('node:fs');
    const name = process.env.DUALCODE_NAME || os.userInfo().username, dir = path.join(os.homedir(), '.dualcode'), year = new Date().getFullYear();
    fs.mkdirSync(dir, { recursive: true });
    const svg = path.join(dir, 'wrapped-' + year + '.svg'), png = svg.replace(/\.svg$/, '.png');
    fs.writeFileSync(svg, w.card(s, { name, year }));
    const cp = require('node:child_process');
    const made = [['rsvg-convert', ['-o', png, svg]], ['magick', ['-limit', 'memory', '1GiB', '-limit', 'map', '2GiB', svg, png]]].some(([cmd, args]) => { try { return cp.spawnSync(cmd, args, { stdio: 'ignore', timeout: 20000 }).status === 0; } catch { return false; } });
    ctx.print([c.green('  ✓ ') + 'Saved ' + c.bold(made ? png : svg) + (made ? c.gray(' (and the .svg)') : c.gray(' · open it in a browser to export a PNG'))]);
  } },
  { name: 'birthday', hidden: true, args: '[MM-DD|off]', group: 'Fun', desc: 'Tell DualCode your birthday (it bakes a cake)', run: async (ctx, arg) => {
    const c = ctx.c, now = ctx.conf.get('birthday');
    if (!arg) { ctx.print([c.gray('  ' + (now ? 'Your birthday: ' + now + '. /birthday off forgets it.' : 'No birthday set. /birthday 05-03, for example.'))]); return; }
    if (arg === 'off') { ctx.save({ birthday: undefined }); ctx.reload(); ctx.print([c.green('  ✓ ') + 'Forgotten.']); return; }
    const m = /^(\d{1,2})[-/.](\d{1,2})$/.exec(arg);
    if (!m || +m[1] < 1 || +m[1] > 12 || +m[2] < 1 || +m[2] > 31) { ctx.print([c.yellow('  Use month-day, for example /birthday 05-03.')]); return; }
    const md = String(+m[1]).padStart(2, '0') + '-' + String(+m[2]).padStart(2, '0');
    ctx.save({ birthday: md }); ctx.reload();
    ctx.print([c.green('  ✓ ') + 'Saved ' + c.bold(md) + c.gray('. The team will remember. 🎂')]);
  } },
  { name: 'bug', group: 'DualCode', desc: 'Report a problem', run: ctx => ctx.print([ctx.c.gray('  https://github.com/NaderDweik/dualcode/issues/new')]) },
  { name: 'exit', group: 'DualCode', desc: 'Leave (Ctrl+D)', run: ctx => ctx.leave() },
  { name: 'quit', desc: 'Leave', hidden: true, run: ctx => ctx.leave() }
];
const GROUPS = ['Providers', 'Work', 'Git', 'Task', 'Session', 'Fun', 'DualCode'];
// /pet: a menu with the pet live at the top. ←→ change its kind, colour and whether it shows; ⏎ pets, feeds or renames.
async function petCommand(ctx, arg = '') {
  const petMod = require('./pet'), vibes = require('./vibes'), c = ctx.c;
  const get = () => petMod.settings(ctx.store, ctx.catName());
  const put = patch => { try { ctx.store?.update?.('cli.pet', { ...get(), ...patch }); } catch {} };
  const kinds = Object.keys(petMod.KINDS), colours = Object.keys(petMod.COLORS);
  const [word, ...rest] = String(arg).trim().split(/\s+/), value = rest.join(' ').trim();
  const done = msg => ctx.print([c.green('  ✓ ') + msg]);
  if (word === 'name' && value) { put({ name: value.slice(0, 14) }); return done('Your pet is now called ' + c.bold(value.slice(0, 14))); }
  if (word === 'kind' && kinds.includes(value)) { put({ kind: value }); return done('Your pet is now a ' + c.bold(petMod.KINDS[value].name.toLowerCase())); }
  if ((word === 'colour' || word === 'color') && colours.includes(value)) { put({ color: value }); return done('Colour: ' + c.bold(value)); }
  if (word === 'style' && ['pixel', 'ascii'].includes(value)) { put({ style: value }); return done('Style: ' + c.bold(value) + c.gray(value === 'pixel' ? ' · needs a colour terminal' : '')); }
  if (word === 'on' || word === 'off') { put({ on: word === 'on' }); return done('Pet ' + (word === 'on' ? 'shown' : 'hidden') + c.gray(word === 'off' ? ' · /pet on brings it back' : '')); }
  if (word) { ctx.print([c.yellow('  /pet name <name>, /pet kind <' + kinds.join('|') + '>, /pet colour <' + colours.join('|') + '>, /pet style <pixel|ascii>, /pet on or off.')]); return; }
  const love = () => { ctx.state.pet = { mood: 'love', at: Date.now(), say: petMod.line('pet') }; ctx.print([c.magenta('  ♥ ') + c.bold(get().name) + c.gray(' loves that.')]); };
  if (!interactive(ctx)) return love();
  const t0 = Date.now();
  // The preview: the pet as it is now (with the kind or colour being chosen), saying hello.
  const preview = (row, eff, W) => {
    const p = { ...get(), on: true };
    if (row?.value === 'kind') p.kind = eff; if (row?.value === 'colour') p.color = eff; if (row?.value === 'style') p.style = eff;
    const loop = (Date.now() - t0) % 9000, mood = row?.value === 'pet' ? 'love' : row?.value === 'feed' ? 'treat' : 'hello';
    const say = row?.value === 'kind' ? "I'm a " + petMod.KINDS[p.kind].name.toLowerCase() + ' now!' : row?.value === 'colour' ? 'ooh, ' + p.color + '!' : row?.value === 'rename' ? 'call me anything' : "hi! I'm " + p.name;
    const lines = vibes.render(null, Date.now(), W - 2, c.fx, { reduced: (c.fx?.motion ?? 2) < 2, pet: { ...p, mood, at: Date.now() - loop, say } });
    return lines.length ? lines.map(l => ' ' + l) : ['  ' + p.name + ' the ' + petMod.KINDS[p.kind].name.toLowerCase()];
  };
  for (let start = 0;;) {
    const p = get();
    const rows = [
      { label: 'Pet ' + p.name, note: 'give it some love', value: 'pet' },
      { label: 'Feed', note: 'a treat', value: 'feed' },
      { label: 'Kind', note: '←→ cat, dog, bunny, fox, bear, panda, frog, robot, ghost, blob', efforts: kinds, effort: p.kind, value: 'kind' },
      { label: 'Colour', note: '←→ ten colours, rainbow included', efforts: colours, effort: p.color, value: 'colour' },
      { label: 'Style', note: '←→ pixel art or classic text', efforts: ['ascii', 'pixel'], effort: p.style, value: 'style' },
      { label: 'Rename', note: 'now ' + p.name, value: 'rename' },
      { label: 'Show', note: 'at the right of the input box', efforts: ['on', 'off'], effort: p.on ? 'on' : 'off', value: 'show' }
    ];
    const got = await ask(ctx, { title: p.name + ' the ' + petMod.KINDS[p.kind].name.toLowerCase(), rows, start, preview, verbs: { value: 'change', enter: 'choose' },
      onValue: (r, v) => put(r.value === 'kind' ? { kind: v } : r.value === 'colour' ? { color: v } : r.value === 'show' ? { on: v === 'on' } : r.value === 'style' ? { style: v } : {}),
      hint: '←→ changes the kind, colour, style and show · saved for every project · /pet name Luna, /pet kind fox, /pet colour mint also work' });
    if (!got) return;
    const v = got.row.value;
    if (v === 'pet') return love();
    if (v === 'feed') return find('feed').run(ctx, '');
    if (v === 'rename') { const name = await readName(ctx, p.name); if (name) { put({ name }); done('Your pet is now called ' + c.bold(name)); ctx.state.pet = { mood: 'cheer', at: Date.now(), say: name + '? I love it!' }; } return; }
    put(v === 'kind' ? { kind: got.effort } : v === 'colour' ? { color: got.effort } : v === 'show' ? { on: got.effort === 'on' } : v === 'style' ? { style: got.effort } : {});
    start = rows.findIndex(r => r.value === v);
  }
}
// A one-line text input: type, ⌫, ⏎ to keep, esc to cancel.
function readName(ctx, initial = '') {
  const { stdin, stdout, c } = ctx;
  return new Promise(resolve => {
    let text = '';
    const show = () => stdout.write('\r\x1b[2K  ' + c.accent('Name ') + c.gray('› ') + text + (text ? '' : c.gray(initial)) + '\x1b[' + (10 + [...text].length) + 'G');
    const end = v => { stdin.off('data', on); if (stdin.isTTY) stdin.setRawMode(false); stdin.pause(); stdout.write('\r\x1b[2K'); resolve(v); };
    const on = d => {
      for (const ch of String(d)) {
        if (ch === '\r' || ch === '\n') return end(text.trim().slice(0, 14) || null);
        if (ch === '\x1b' || ch === '\x03') return end(null);
        if (ch === '\x7f' || ch === '\b') text = [...text].slice(0, -1).join('');
        else if (ch >= ' ' && [...text].length < 14) text += ch;
      }
      show();
    };
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.setEncoding?.('utf8'); stdin.on('data', on); stdin.resume(); show();
  });
}

const sorted = () => COMMANDS.filter(k => !k.hidden).sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group));

// /resume: every conversation in this folder, newest first. Tasks come from the task history (one record per task),
// questions from the log (a question and the answers that follow it). The open task, if any, is marked open.
function conversations(ctx) {
  const v = ctx.engine.view(ctx.cwd), out = [];
  const history = ctx.engine.history?.(ctx.cwd) || [];
  const OUT = { done: 'Done', blocked: 'Blocked', stopped: 'Stopped', failed: 'Failed', closed: 'Closed' };
  const openAt = v.job && (!v.job.finished || v.canResume || v.job.awaitingApproval) ? v.job : null;
  if (openAt) out.push({ open: true, kind: 'task', title: firstLine(openAt.goal), t: Date.now(), status: v.job.awaitingApproval ? 'Plan waiting for you' : String(v.job.status || 'Stopped').replace(/\.$/, '') });
  for (const h of history) {
    if (openAt && firstLine(h.goal) === firstLine(openAt.goal) && h.outcome !== 'done') continue;
    const files = (h.files || []).map(f => f.path || f);
    out.push({ kind: 'task', title: firstLine(h.goal), t: h.endedAt || h.startedAt, status: OUT[h.outcome] || h.outcome || '', files: files.length, recap: h.result || '',
      handoff: ['Earlier task: ' + h.goal, 'Outcome: ' + (h.outcome || ''), h.result ? 'Result:\n' + String(h.result).slice(0, 3000) : '',
        files.length ? 'Files changed: ' + files.slice(0, 40).join(', ') : '', h.deferred?.length ? 'Left for later: ' + h.deferred.join('; ') : ''].filter(Boolean).join('\n') });
  }
  const log = ctx.engine.log?.(ctx.cwd) || [];
  for (let i = 0; i < log.length; i++) {
    const e = log[i];
    if (e.kind !== 'user' || e.mode !== 'direct' || e.quick) continue;
    const answers = [];
    for (let j = i + 1; j < log.length && log[j].kind !== 'user'; j++) if (log[j].kind === 'agent' && !log[j].quick) answers.push(log[j].text);
    const answer = answers.join('\n').trim();
    out.push({ kind: 'chat', title: firstLine(e.text), t: e.t || 0, status: answer ? 'Answered' : 'No answer', recap: answer,
      handoff: 'Earlier question: ' + e.text + (answer ? '\nAnswer:\n' + answer.slice(0, 3000) : '') });
  }
  return out.sort((a, b) => (b.open ? 1 : 0) - (a.open ? 1 : 0) || b.t - a.t).slice(0, 60);
}
const firstLine = t => String(t || '').split('\n').find(l => l.trim())?.trim().slice(0, 140) || '(empty)';
function ago(t) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  const d = new Date(t);
  return Math.floor(s / 86400) < 7 ? d.toLocaleDateString('en-US', { weekday: 'short' }) + ' ' + d.toTimeString().slice(0, 5) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}
function day(t) {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  return t >= start.getTime() ? 'Today' : t >= start.getTime() - 864e5 ? 'Yesterday' : t >= start.getTime() - 6 * 864e5 ? 'This week' : 'Older';
}

// Every connected account and the models its CLI offers right now: Codex, Antigravity and Ollama list their own
// (cached for a day), Claude Code's documented names, and for other CLIs the models set in your profiles.
async function modelRows(ctx) {
  const { CLI_INFO, findCli, envFor } = require('../profiles');
  const models = require('../models');
  const run = (bin, args, o = {}) => new Promise((res, rej) => cp.execFile(bin, args, { timeout: o.timeout, env: { ...process.env, ...(o.env || {}) }, maxBuffer: 32 << 20 }, (e, out) => (e ? rej(e) : res(out))));
  const cfg = ctx.cfg, pick = ctx.state.pick;
  const rows = [{ label: 'Auto', note: 'DualCode chooses: small talk on the cheapest model, questions on the lead', value: null, current: !pick }];
  const accounts = new Map();
  // Signed-out accounts can't answer: they are left out (one line at the end says so) instead of filling the list.
  const states = ctx.engine?.view?.(ctx.cwd)?.accounts || {}, out = [];
  for (const p of cfg.profiles) if (p.enabled) {
    if (states[p.account]?.connected === false && pick?.account !== p.account) { if (!out.includes(p.account)) out.push(p.account); continue; }
    if (!accounts.has(p.account)) accounts.set(p.account, []); accounts.get(p.account).push(p);
  }
  const lists = await Promise.all([...accounts].map(async ([account, list]) => {
    const base = list[0], cli = base.cli, bin = findCli(base.command || CLI_INFO[cli]?.bin || cli);
    let cat = null;
    try { cat = await models.catalog(cli, { run, store: ctx.store, bin: bin || cli, env: envFor(base), configDir: base.configDir || '' }); } catch {}
    const found = (cat?.models || []).map(m => ({ ...m }));
    // Models set in profiles that the catalog does not list (custom names, other CLIs) still appear.
    for (const p of list) if (p.model && !found.some(m => m.id === p.model)) found.push({ id: p.model, label: p.model, note: p.label, efforts: [], defaultEffort: p.effort || '' });
    if (!found.length) found.push({ id: '', label: 'Default model', note: (CLI_INFO[cli]?.label || cli) + ' decides', efforts: [], defaultEffort: '' });
    const def = cat?.fallback?.model, defEffort = cat?.fallback?.effort || '';
    return { account, base, group: ctx.accountName(base, CLI_INFO), found, def, defEffort };
  }));
  // Two accounts of one CLI offer the same models: they show once, and the chat uses whichever has the most room.
  const merged = [];
  for (const l of lists) {
    const ids = l.found.map(m => m.id).join('|'), twin = merged.find(x => x.base.cli === l.base.cli && x.ids === ids);
    if (twin) { twin.accounts.push(l.account); continue; }
    merged.push({ ...l, ids, accounts: [l.account] });
  }
  for (const x of merged) if (x.accounts.length > 1) x.group = (CLI_INFO[x.base.cli]?.label || x.group) + ' · ' + x.accounts.length + ' accounts';
  for (const { account, accounts: twins, base, group, found, def, defEffort } of merged) {
    for (const m of found) {
      const efforts = m.efforts || [];
      const inProfile = base.model === m.id ? base.effort : '';
      // Start from: the effort you picked before, the profile's, your CLI's configured one, the model's default, medium.
      const effort = pick?.account === account && pick.model === m.id ? pick.effort
        : [inProfile, efforts.includes(defEffort) ? defEffort : '', m.defaultEffort, efforts.includes('medium') ? 'medium' : efforts[0] || ''].find(Boolean) || '';
      rows.push({ group, label: m.label, note: [m.id === def ? 'default' : '', m.note].filter(Boolean).join(' · '), efforts, effort,
        current: !!pick && (twins.includes(pick.account)) && pick.model === m.id,
        value: { account, ...(twins.length > 1 ? { accounts: twins } : {}), base: base.id, cli: base.cli, model: m.id, label: m.label, group } });
    }
  }
  if (out.length) {
    const names = out.map(a => ctx.accountName(cfg.profiles.find(p => p.account === a), CLI_INFO));
    rows.push({ group: 'Signed out', label: names.join(', '), note: 'sign in to use their models · ⏎ opens /accounts', value: { kind: 'accounts' }, tone: 'gray' });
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

// A job whose plan is already known (write the changelog, resolve these conflicts): straight to one builder and a review,
// without the lead's planning step (the full team spent ~20k tokens planning a changelog entry).
async function oneBuilder(ctx, prompt) {
  ctx.overrides.message = { workflow: require('../features/fast').fastWorkflow(prompt, { cfg: ctx.cfg }) };
  try { return await ctx.exec('run', prompt); } finally { delete ctx.overrides.message; }
}

const SHORTCUTS = [
  ['/', 'commands'], ['@', 'mention a file'], ['!', 'run a shell command'], ['#', 'add a project rule'],
  ['shift+tab', 'switch mode'], ['esc', 'interrupt a running task'], ['esc esc', 'clear the input'],
  ['\\ ⏎  alt+⏎', 'new line'], ['↑ ↓', 'history'], ['tab', 'complete'], ['ctrl+k', 'command palette'], ['hold space', 'talk (after /voice)'], ['ctrl+v', 'paste (text or an image)'], ['ctrl+r', 'search what you sent'], ['drag', 'select and copy'], ['wheel  shift+pgup', 'scroll back'], ['middle / right click', 'paste'], ['click a link or path', 'open it'], ['ctrl+l', 'clear the screen'], ['ctrl+c', 'clear the input, then leave'], ['ctrl+d', 'leave']
];

// Two columns when they fit; in a narrow window each description goes under its name.
function help(c, cols = 100) {
  const keyW = cols >= 90 ? 26 : 18, twoCol = cols >= keyW + 34;
  const row = (k, d) => (twoCol ? tui.wrap(d, cols - 5 - keyW, '    ' + c.blue(tui.pad(k, keyW)), ' '.repeat(4 + keyW)) : ['    ' + c.blue(k), ...tui.wrap(d, cols - 8, '      ', '      ').map(l => c.gray(l))]);
  const out = [];
  let group = null;
  for (const k of sorted()) {
    if (k.group !== group) { group = k.group; out.push('', '  ' + c.bold(group)); }
    out.push(...row('/' + k.name + (k.args ? ' ' + k.args : ''), k.desc));
  }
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
  const r = require('./screen').around(() => cp.spawnSync(editor, [file], { stdio: 'inherit', shell: process.platform === 'win32' }));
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
// state() → { job, running }: commands with when(state) false stay out of the list (/approve only while a plan
// waits). Hidden ones (aliases, extras) show only when their full name is typed.
function suggest(cwd, state = () => ({})) {
  return (text, caret) => {
    const before = text.slice(0, caret);
    const cmd = /^\/([\w-]*)$/.exec(before);
    if (cmd) {
      const q = cmd[1].toLowerCase();
      // An exact name always comes first, so /mode ⏎ runs /mode and not /model.
      let st = {}; try { st = state() || {}; } catch {}
      const shown = k => k.hidden ? k.name === q : !k.when || k.when(st) || k.name === q;
      // A bare / lists the work first (review, plan, fix-tests…), as Claude Code does; setup commands come after.
      const RANK = { Work: 0, Task: 1, Git: 2, Session: 3, Providers: 4, DualCode: 5, Fun: 6 }, rank = k => q ? 0 : k.name === 'help' ? -1 : RANK[k.group] ?? 5;
      const list = COMMANDS.filter(k => shown(k) && k.name.startsWith(q)).sort((a, b) => (b.name === q) - (a.name === q) || rank(a) - rank(b));
      const more = q ? COMMANDS.filter(k => shown(k) && !k.name.startsWith(q) && k.name.includes(q)) : [];
      let mine = []; try { mine = require('./custom').load(cwd).filter(k => !find(k.name) && k.name.includes(q)); } catch {}
      return [...list, ...more, ...mine].sort((a, b) => (b.name === q) - (a.name === q)).map(k => ({ label: '/' + k.name, detail: k.scope ? k.desc + ' (' + k.scope + ')' : k.desc, insert: '/' + k.name + (k.args || k.scope ? ' ' : ''), from: 0, to: caret, kind: 'command' }));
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

module.exports = { ask, interactive, openTask, sure, conversations, ago, modelRows, currentLabel, COMMANDS, SHORTCUTS, PRESETS, help, suggest, find, remember, projectFiles, bar };
