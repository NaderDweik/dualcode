'use strict';
// /connect: bring a coding CLI into the team with your own subscription. Pick a provider (↑↓ or the mouse), install
// it if it is missing, sign in with the CLI's own login (DualCode never sees a password or a key), choose the model it
// runs, and it joins the team. Connected accounts open a menu: sign in again, change the model, or remove it.

const cp = require('node:child_process');
const path = require('node:path');
const os = require('node:os');

// Sign-in commands. CLIs not listed sign in inside their own screen on first start (INSIDE says how to finish).
const LOGIN = { claude: ['auth', 'login', '--claudeai'], codex: ['login'], antigravity: ['login'], cursor: ['login'], opencode: ['auth', 'login'] };
const INSIDE = {
  gemini: 'Gemini CLI asks how to sign in when it starts. Finish there, then leave it with /quit to come back here.',
  qwen: 'Qwen Code asks how to sign in when it starts. Finish there, then leave it with /quit to come back here.',
  copilot: 'In Copilot CLI type /login and follow the steps, then leave it with /exit to come back here.'
};
// What each provider runs on, shown next to its name.
const PLAN = {
  claude: 'your Claude Pro or Max plan', codex: 'your ChatGPT plan', antigravity: 'your Google account', gemini: 'your Google account',
  qwen: 'your Qwen account', copilot: 'your GitHub Copilot plan', cursor: 'your Cursor plan', opencode: 'any provider OpenCode supports',
  aider: 'your own API keys', ollama: 'models that run on this computer'
};
const ORDER = ['claude', 'codex', 'antigravity', 'gemini', 'qwen', 'copilot', 'cursor', 'opencode', 'aider', 'ollama'];

// After another CLI had the terminal: mouse reporting off, keyboard protocols back to normal, cursor shown, main screen.
const RESET = '\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1049l\x1b[<u\x1b[>4;0m\x1b[?25h\x1b[0m';
const handOff = (ctx, bin, args, opts) => { const r = require('./screen').around(() => deps(ctx).spawn(bin, args, opts)); try { ctx.stdout?.write?.(RESET + '\n'); } catch {} return r; };
const deps = ctx => {
  const profiles = require('../profiles');
  return { ...profiles, findCli: ctx.findCli || profiles.findCli, spawn: ctx.spawn || cp.spawnSync, pick: ctx.pick || require('./picker').pick };
};
const ask = (ctx, opts) => deps(ctx).pick({ stdin: ctx.stdin, stdout: ctx.stdout, c: ctx.c, ...opts });
const interactive = ctx => !!ctx.pick || (!!ctx.stdin?.isTTY && typeof ctx.stdin.setRawMode === 'function');
const tilde = p => (p && p.startsWith(os.homedir() + path.sep) ? '~' + p.slice(os.homedir().length) : p);

// Every account in the team, with its sign-in state from the last usage check.
function accounts(ctx) {
  const { CLI_INFO } = deps(ctx), v = ctx.engine.view(ctx.cwd), out = new Map();
  for (const p of ctx.cfg.profiles) {
    if (p.id === 'chat-model') continue;
    if (!out.has(p.account)) out.set(p.account, { account: p.account, cli: p.cli, name: ctx.accountName(p, CLI_INFO), profiles: [], state: v.accounts?.[p.account] || {} });
    out.get(p.account).profiles.push(p);
  }
  return [...out.values()];
}

// The model a profile runs: its own, else the CLI's configured default when DualCode can read it.
const modelOf = p => p.model || (p.cli === 'codex' && require('../models').codexDefault(p.configDir || '')?.model) || 'default model';
const stateText = s => (s.connected === true ? 'Signed in' + (s.detail && s.detail !== 'Signed in' ? ' · ' + s.detail : '') : s.detail || (s.connected === false ? 'Sign in required' : 'Not checked yet'));

// The first list: what is connected, then every provider you can add.
function providerRows(ctx) {
  const { CLI_INFO, findCli } = deps(ctx), { SUBSCRIPTION_CLIS } = require('../teamedit');
  const rows = [], have = accounts(ctx);
  for (const a of have) {
    const models = [...new Set(a.profiles.map(modelOf))].join(', ');
    const off = a.profiles.every(p => !p.enabled);
    rows.push({ group: 'Connected', label: a.name, tone: off ? 'gray' : a.state.connected === true ? 'green' : a.state.connected === false ? 'yellow' : undefined,
      note: (off ? 'Off' : stateText(a.state)) + ' · ' + models, value: { kind: 'account', account: a.account, cli: a.cli } });
  }
  for (const cli of ORDER) {
    const info = CLI_INFO[cli];
    if (!info) continue;
    const installed = !!findCli(info.bin || cli);
    if (have.some(a => a.cli === cli)) {
      if (SUBSCRIPTION_CLIS.includes(cli)) rows.push({ group: 'Add', label: info.label + ' +', note: 'Another account; DualCode uses both and moves on when one is full', value: { kind: 'add', cli } });
      continue;
    }
    rows.push({ group: 'Add', label: info.label, note: (installed ? 'Installed' : 'Not installed') + ' · uses ' + PLAN[cli], value: { kind: 'add', cli } });
  }
  return rows;
}

async function connect(ctx, arg) {
  const c = ctx.c, rows = providerRows(ctx);
  let row = null;
  if (arg) {
    const q = arg.toLowerCase();
    row = rows.find(r => r.value.kind === 'add' && (r.value.cli === q || r.label.toLowerCase() === q)) || rows.find(r => r.label.toLowerCase().includes(q));
    if (!row) { ctx.print([c.yellow('  No provider called ' + arg + '. /connect lists them.')]); return; }
  } else if (!interactive(ctx)) {
    ctx.print(['', ...rows.map(r => '  ' + r.group + ' · ' + r.label + '  ' + c.gray(r.note)), c.gray('  /connect <name> adds one, for example /connect codex.'), '']);
    return;
  } else {
    const got = await ask(ctx, { title: 'Connect a provider', rows, verbs: { enter: 'open' },
      hint: 'Each CLI signs in with its own login, so your subscription works as it is. DualCode never asks for API keys and never reads your credentials.' });
    if (!got) return;
    row = got.row;
  }
  return row.value.kind === 'account' ? manage(ctx, row.value.account) : add(ctx, row.value.cli);
}

// Writes the team (profiles and the role chains that name them) to ~/.dualcode/settings.json and reloads it.
function saveTeam(ctx, list, roles, customRoles) {
  const { cleanRoles, cleanCustom } = require('../teamedit');
  const { hasRoles } = require('../teamedit');
  const patch = { profiles: list };
  if (roles && hasRoles(roles)) patch.roles = cleanRoles(roles, list);
  if (customRoles) patch.customRoles = cleanCustom(customRoles, list);
  const file = ctx.save(patch);
  ctx.reload();
  return file;
}

async function add(ctx, cli) {
  const d = deps(ctx), c = ctx.c;
  if (!(await install(ctx, cli))) return;
  const { addAccount, validateList } = require('../teamedit');
  const r = addAccount({ raw: ctx.conf.get('profiles'), roles: ctx.conf.get('roles'), customRoles: ctx.conf.get('customRoles'), cli, find: d.findCli });
  if (!r) return;
  if (r.error) { ctx.print([c.yellow('  ' + r.error)]); return; }
  const problems = validateList(r.list);
  if (problems.length) { ctx.print([c.yellow('  ' + problems[0])]); return; }
  const file = saveTeam(ctx, r.list, r.roles, r.customRoles);
  const p = ctx.cfg.profiles.find(x => x.id === r.first);
  if (!p) return;
  const name = ctx.accountName(p, d.CLI_INFO);
  ctx.print(['', c.green('  ✓ ') + c.bold(name) + ' added to the team' + c.gray(' · saved in ' + tilde(file))]);
  const signed = await signIn(ctx, p);
  if (r.added !== 'account') await chooseModel(ctx, p.id);
  const now = ctx.cfg.profiles.find(x => x.id === r.first) || p;
  const roles = Object.entries(ctx.cfg.chains).filter(([, ch]) => ch.includes(now.id)).map(([role]) => role.replace(/^custom:/, ''));
  ctx.print(['', '  ' + (signed === false ? c.yellow('!') : c.green('✓')) + ' ' + c.bold(name) + (signed === false ? ' is in the team but not signed in yet.' : ' is ready.'),
    c.gray('    Model ') + (now.model || 'its default') + (now.effort ? c.gray(' · effort ') + now.effort : '') + (roles.length ? c.gray(' · roles ') + roles.join(', ') : ''),
    c.gray('    /model to chat with it · /agents to change who does what' + (signed === false ? ' · /connect to sign in again' : '')), '']);
}

// Finds the CLI, or offers to install it with its official command. Resolves the binary, or '' when it is missing.
async function install(ctx, cli) {
  const d = deps(ctx), c = ctx.c, info = d.CLI_INFO[cli];
  let bin = d.findCli(info.bin || cli);
  if (bin) return bin;
  if (!info.install) { ctx.print([c.yellow('  Install ' + info.label + ' first, then run /connect again.')]); return ''; }
  const got = interactive(ctx) && await ask(ctx, { title: info.label + ' is not installed', verbs: { enter: 'choose' }, rows: [
    { label: 'Install it now', note: info.install, value: 'install' }, { label: 'Not now', note: 'Install it yourself, then /connect again', value: 'no' }] });
  if (!got || got.row.value !== 'install') { ctx.print([c.gray('  To install it yourself: ') + info.install]); return ''; }
  ctx.print(['', '  ' + c.bold('Installing ' + info.label), c.gray('  ' + info.install), '']);
  const shell = process.platform === 'win32' ? ['cmd.exe', ['/c', info.install]] : [process.env.SHELL || 'sh', ['-c', info.install]];
  handOff(ctx, shell[0], shell[1], { stdio: 'inherit' });
  d.forgetCli?.();
  bin = d.findCli(info.bin || cli);
  if (!bin) { ctx.print([c.red('  ✖ ') + info.label + ' did not install. Run the command above yourself, then /connect again.']); return ''; }
  ctx.print([c.green('  ✓ ') + info.label + ' installed.']);
  return bin;
}

// Runs the CLI's own sign-in in this terminal, then checks it. Resolves true, false, or null when it cannot tell.
async function signIn(ctx, p) {
  const d = deps(ctx), c = ctx.c, info = d.CLI_INFO[p.cli], name = ctx.accountName(p, d.CLI_INFO);
  if (info.local || p.cli === 'stdio') return null;
  if (p.cli === 'aider') { ctx.print([c.gray('  Aider uses the API keys in your environment (for example ANTHROPIC_API_KEY or OPENAI_API_KEY).')]); return null; }
  const bin = d.findCli(p.command);
  if (!bin) { ctx.print([c.yellow('  ' + info.label + ' is not installed.')]); return false; }
  const args = LOGIN[p.cli];
  const where = info.configEnv && p.configDir ? ' The sign-in is kept in ' + tilde(p.configDir) + ', apart from your other ' + info.label + ' account.' : '';
  ctx.print(['', '  ' + c.bold('Sign in to ' + name), ...require('./tui').wrap((args ? 'Follow the steps below. A browser may open; you come back here when it is done.' : INSIDE[p.cli] || 'Sign in when it asks, then leave it to come back here.') + where, (ctx.cols?.() || 100) - 4, '  ', '  ').map(l => c.gray(l)), '']);
  handOff(ctx, bin, args || [], { stdio: 'inherit', env: d.envFor(p) });
  ctx.print(['', c.gray('  Checking the sign-in…')]);
  try { await ctx.engine.refreshUsage(true); } catch {}
  const s = ctx.engine.view(ctx.cwd).accounts?.[p.account] || {};
  if (s.connected === true) { ctx.print([c.green('  ✓ ') + 'Signed in to ' + name + (s.detail ? c.gray(' · ' + s.detail) : '')]); return true; }
  if (s.connected === false) { ctx.print([c.yellow('  ! ') + name + ': ' + (s.detail || 'not signed in') + c.gray('. /connect → ' + name + ' → Sign in again.')]); return false; }
  ctx.print([c.gray('  ' + info.label + ' does not report its sign-in, so DualCode checks it on the first task.')]);
  return null;
}

// The model a profile runs, from the models its CLI offers now. Saves it on the profile.
async function chooseModel(ctx, id) {
  const d = deps(ctx), c = ctx.c, models = require('../models');
  const p = ctx.cfg.profiles.find(x => x.id === id);
  if (!p || !interactive(ctx)) return;
  const run = (bin, args, o = {}) => new Promise((res, rej) => cp.execFile(bin, args, { timeout: o.timeout, env: { ...process.env, ...(o.env || {}) }, maxBuffer: 32 << 20 }, (e, out) => (e ? rej(e) : res(out))));
  let cat = null;
  try { cat = await models.catalog(p.cli, { run, store: ctx.store, bin: d.findCli(p.command) || p.command, env: d.envFor(p), configDir: p.configDir || '' }); } catch {}
  if (!cat?.models?.length) {
    if (p.cli === 'ollama') ctx.print([c.gray('  No local models yet. Pull one with ollama pull <model>, then /connect → Ollama → Model.')]);
    return;
  }
  const def = cat.fallback?.model;
  const rows = [{ label: 'Its default', note: def ? def + ', set in ' + d.CLI_INFO[p.cli].label + "'s config" : d.CLI_INFO[p.cli].label + ' decides', value: '', current: !p.model },
    ...cat.models.map(m => ({ label: m.label, note: [m.id === def ? 'default' : '', m.note].filter(Boolean).join(' · '), efforts: m.efforts || [],
      effort: p.model === m.id && p.effort ? p.effort : m.efforts?.includes(cat.fallback?.effort) ? cat.fallback.effort : m.defaultEffort || (m.efforts?.includes('medium') ? 'medium' : m.efforts?.[0]) || '',
      value: m.id, current: p.model === m.id }))];
  const got = await ask(ctx, { title: 'Model for ' + ctx.accountName(p, d.CLI_INFO) + ' in the team', rows,
    hint: 'This is the model it runs for its roles. /model picks a different one for chat without changing this.' });
  if (!got) return;
  const raw = (ctx.conf.get('profiles') || []).map(x => (x && x.id === id ? { ...x, model: got.row.value, ...(got.effort && got.row.value ? { effort: got.effort } : {}) } : x));
  for (const x of raw) if (x && x.id === id && (!got.row.value || !got.effort)) delete x.effort;
  saveTeam(ctx, raw);
  ctx.print([c.green('  ✓ ') + 'Model: ' + c.bold(got.row.label) + (got.effort && got.row.value ? c.gray(' · effort ') + got.effort : '')]);
}

// A connected account: sign in again, its model, turn it off or on, or remove it.
async function manage(ctx, account) {
  const d = deps(ctx), c = ctx.c, a = accounts(ctx).find(x => x.account === account);
  if (!a) return;
  const info = d.CLI_INFO[a.cli], off = a.profiles.every(p => !p.enabled);
  const rows = [];
  if (!info.local && a.cli !== 'stdio' && a.cli !== 'aider') rows.push({ label: 'Sign in again', note: LOGIN[a.cli] ? info.label + "'s own login" : 'Opens ' + info.label + ' to sign in', value: 'signin' });
  if (a.profiles.length === 1) rows.push({ label: 'Model', note: a.profiles[0].model || 'its default', value: 'model' });
  else rows.push({ label: 'Models', note: a.profiles.map(p => p.model || p.id).join(', ') + ' · /agents sets who does what', value: 'agents' });
  rows.push({ label: off ? 'Turn on' : 'Turn off', note: off ? 'Back in the team' : 'Keeps it set up but gives it no work', value: 'toggle' });
  rows.push({ label: 'Remove', note: 'Leaves every role' + (a.profiles[0].configDir ? '; the sign-in folder stays on disk' : '; your CLI sign-in is not touched'), value: 'remove', tone: 'red' });
  const got = await ask(ctx, { title: a.name + ' · ' + (off ? 'Off' : stateText(a.state)), rows, verbs: { enter: 'choose' } });
  if (!got) return;
  const v = got.row.value;
  if (v === 'signin') return signIn(ctx, a.profiles[0]);
  if (v === 'model') return chooseModel(ctx, a.profiles[0].id);
  if (v === 'agents') return require('./commands').find('agents').run(ctx, '');
  if (v === 'toggle') {
    const ids = new Set(a.profiles.map(p => p.id));
    const raw = (ctx.conf.get('profiles')?.length ? ctx.conf.get('profiles') : require('../profiles').defaultList(d.findCli)).map(x => (x && ids.has(x.id) ? { ...x, enabled: off } : x));
    for (const x of raw) if (x && ids.has(x.id) && x.enabled) delete x.enabled;
    const { validateList } = require('../teamedit'), problems = validateList(raw);
    if (problems.length) { ctx.print([c.yellow('  ' + problems[0])]); return; }
    saveTeam(ctx, raw);
    ctx.print([c.green('  ✓ ') + a.name + (off ? ' is back in the team.' : ' is off. /connect turns it on again.')]);
    return;
  }
  if (v === 'remove') {
    const sure = await ask(ctx, { title: 'Remove ' + a.name + ' from DualCode?', verbs: { enter: 'choose' }, rows: [
      { label: 'Keep it', value: false }, { label: 'Remove', note: a.profiles.map(p => p.label).join(', ') + ' leave every role', value: true, tone: 'red' }] });
    if (!sure?.row.value) return;
    const { removeSubscription, validateList } = require('../teamedit');
    const { list } = removeSubscription(ctx.conf.get('profiles'), account, d.findCli);
    const problems = validateList(list);
    if (problems.length) { ctx.print([c.yellow('  ' + problems[0])]); return; }
    saveTeam(ctx, list, ctx.conf.get('roles'), ctx.conf.get('customRoles'));
    if (ctx.state.pick?.account === account) { ctx.state.pick = null; try { ctx.store?.update('cli.chatModel', null); } catch {} }
    ctx.print([c.green('  ✓ ') + a.name + ' removed.']);
  }
}

// /accounts: every subscription in one place. Each row shows its state and how full its plan is; signed-out accounts
// get a tidy-up row at the top (remove them all, or sign them all in again); ⏎ on an account opens what you can do
// with it. The list stays open after each change, so several changes take one visit. Esc leaves.
const names = list => (list.length <= 2 ? list.join(' and ') : list.slice(0, -1).join(', ') + ' and ' + list.at(-1));
function stale(ctx) { return accounts(ctx).filter(a => a.state.connected === false && !a.profiles.every(p => !p.enabled)); }

async function removeMany(ctx, list) {
  const d = deps(ctx), c = ctx.c, { removeSubscription, validateList } = require('../teamedit');
  let raw = ctx.conf.get('profiles');
  for (const a of list) raw = removeSubscription(raw, a.account, d.findCli).list;
  const problems = validateList(raw);
  if (problems.length) { ctx.print([c.yellow('  ' + problems[0])]); return false; }
  saveTeam(ctx, raw, ctx.conf.get('roles'), ctx.conf.get('customRoles'));
  if (list.some(a => ctx.state.pick?.account === a.account)) { ctx.state.pick = null; try { ctx.store?.update('cli.chatModel', null); } catch {} }
  ctx.print([c.green('  ✓ ') + 'Removed ' + names(list.map(a => a.name)) + '.' + c.gray(' Their CLI sign-ins on disk are not touched.')]);
  return true;
}

// The busiest plan window of an account as a short meter: ▰▰▰▱▱▱ 47% · resets 3d 21h.
function meter(ctx, a) {
  const ws = (a.state.windows || []).filter(w => Number.isFinite(w.usedPercent));
  if (!ws.length) return '';
  const w = ws.reduce((x, y) => (y.usedPercent > x.usedPercent ? y : x)), pct = Math.round(w.usedPercent), n = Math.round(pct / 100 * 8);
  const left = w.resetsAt ? Math.max(0, Date.parse(w.resetsAt) - Date.now()) : 0;
  const reset = left ? ' · resets ' + (left > 864e5 ? Math.floor(left / 864e5) + 'd ' + Math.floor(left % 864e5 / 36e5) + 'h' : Math.floor(left / 36e5) + 'h ' + Math.floor(left % 36e5 / 6e4) + 'm') : '';
  return '▰'.repeat(n) + '▱'.repeat(8 - n) + ' ' + pct + '%' + reset;
}

async function manageAll(ctx) {
  const c = ctx.c;
  for (let round = 0; round < 50; round++) {
    const all = accounts(ctx), out = stale(ctx), rows = [];
    if (out.length) {
      rows.push({ group: 'Tidy up', label: 'Remove ' + (out.length === 1 ? out[0].name : 'the ' + out.length + ' signed-out accounts'), note: names(out.map(a => a.name)), value: { kind: 'remove-stale' }, tone: 'red' });
      rows.push({ group: 'Tidy up', label: 'Sign ' + (out.length === 1 ? 'it' : 'them') + ' in again', note: 'one login after another', value: { kind: 'signin-stale' } });
    }
    const rank = a => (a.profiles.every(p => !p.enabled) ? 2 : a.state.connected === false ? 1 : 0);
    for (const a of [...all].sort((x, y) => rank(x) - rank(y))) {
      const off = a.profiles.every(p => !p.enabled), bad = a.state.connected === false;
      const models = [...new Set(a.profiles.map(modelOf))].join(', ');
      rows.push({ group: off ? 'Off' : bad ? 'Signed out' : 'Working', label: a.name, tone: off ? 'gray' : bad ? 'yellow' : 'green',
        note: off ? 'Off · ' + models : bad ? 'Signed out · its steps go to the others' : [meter(ctx, a) || stateText(a.state), models].filter(Boolean).join(' · '),
        value: { kind: 'account', account: a.account } });
    }
    rows.push({ group: 'More', label: 'Add an account or provider', note: 'another subscription; DualCode moves on when one is full', value: { kind: 'add' } });
    const got = await ask(ctx, { title: 'Your accounts · ' + all.length + ' connected' + (out.length ? ' · ' + out.length + ' signed out' : ''), rows, verbs: { enter: 'open' },
      hint: 'DualCode never reads your credentials: each CLI keeps its own sign-in. Removing an account leaves that sign-in on disk.' });
    if (!got) return;
    const v = got.row.value;
    if (v.kind === 'add') return connect(ctx, '');
    if (v.kind === 'account') { await manage(ctx, v.account); continue; }
    if (v.kind === 'signin-stale') { for (const a of out) await signIn(ctx, a.profiles[0]); ctx.reload?.(); continue; }
    if (v.kind === 'remove-stale') {
      const yes = await ask(ctx, { title: 'Remove ' + names(out.map(a => a.name)) + '?', verbs: { enter: 'choose' }, rows: [
        { label: 'Keep them', value: false }, { label: 'Remove ' + (out.length === 1 ? 'it' : 'all ' + out.length), note: 'they leave every role; add them again any time with /connect', value: true, tone: 'red' }] });
      if (yes?.row.value) await removeMany(ctx, out);
    }
  }
  void c;
}

module.exports = { manageAll, removeMany, stale, meter, modelOf, install, connect, providerRows, accounts, signIn, chooseModel, manage, add, LOGIN, PLAN, ORDER };
