'use strict';
// Team presets (composer chip) and shareable team settings (export, import, .dualcode/team.json).

const fs = require('node:fs');
const path = require('node:path');
const { ROLES } = require('../profiles');
const { entries } = require('../roles');
const { cleanRoles, cleanCustom } = require('../teamedit');
const { cleanCustomRoles } = require('../roles');
const { cleanPlaybook } = require('../playbook');
const { costRank, nearest } = require('./eco');

const PROJECT = path.join('.dualcode', 'team.json');
const KEY_USER = 'dualcode.teamPresets', KEY_RESTORE = 'dualcode.teamRestore';
const MAX_USER = 12, CHAIN = 3;
const SECRET = /^(configdir|env|command|.*token.*|.*secret.*|.*password.*|api_?key)$/i;
let host = null;

// ——— presets ———
const JSONS = v => JSON.stringify(v);
// Chains and efforts as the roles payload the panel sends with setRoles: role → [id | { profile, effort }].
function currentRoles(cfg) {
  const out = {};
  for (const r of ROLES) out[r] = (cfg.chains?.[r] || []).map(id => (cfg.efforts?.[r]?.[id] ? { profile: id, effort: cfg.efforts[r][id] } : id));
  return out;
}
const normal = roles => JSONS(ROLES.map(r => entries(roles?.[r]).map(e => [e.id, e.effort])));
const sameRoles = (a, b) => normal(a) === normal(b);

// Built-in presets from the profiles that exist right now. Each is { id, name, note, roles }.
function computePresets(cfg) {
  const pool = (cfg.profiles || []).filter(p => p.enabled !== false);
  if (!pool.length) return [];
  const byCost = dir => pool.slice().sort((a, b) => dir * (costRank(a) - costRank(b)));
  const withEffort = (p, want) => {
    const e = ['claude', 'codex'].includes(p.cli) && want ? nearest(p, want) : '';
    return e ? { profile: p.id, effort: e } : p.id;
  };
  const build = (order, want) => {
    const out = {};
    for (const r of ROLES) out[r] = order(r).slice(0, CHAIN).map(p => withEffort(p, want?.[r]));
    return out;
  };
  const out = [
    { id: 'fast', name: 'Fast and cheap', note: 'Lightest models first, low effort.', roles: build(() => byCost(1), { lead: 'medium', supervisor: 'low', worker: 'low', reviewer: 'low' }) },
    { id: 'best', name: 'Best quality', note: 'Strongest models first, high effort.', roles: build(() => byCost(-1), { lead: 'high', supervisor: 'high', worker: 'high', reviewer: 'high' }) }
  ];
  const now = r => (cfg.chains?.[r] || []).map(id => pool.find(p => p.id === id)).filter(Boolean);
  const first = (cli, r) => { const list = now(r).concat(byCost(-1)); return [...list.filter(p => p.cli === cli), ...list.filter(p => p.cli !== cli)].filter((p, i, a) => a.indexOf(p) === i); };
  if (pool.some(p => p.cli === 'codex')) out.push({ id: 'codex-leads', name: 'Codex leads', note: 'Codex plans and decides; the rest keep their roles.', roles: build(r => first('codex', r)) });
  if (pool.some(p => p.cli === 'claude')) {
    const only = r => { const c = now(r).filter(p => p.cli === 'claude'); return c.length ? c : byCost(-1).filter(p => p.cli === 'claude'); };
    out.push({ id: 'claude-only', name: 'Claude only', note: 'Every role uses Claude models.', roles: build(only) });
  }
  return out;
}

const userPresets = () => (host?.context?.globalState.get(KEY_USER) || []).filter(p => p && p.id && p.name && p.roles);
const allPresets = cfg => computePresets(cfg).concat(userPresets().map(p => ({ ...p, user: true })));
const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'team';

async function setRoles(roles, ctx) {
  await ctx.vscode.workspace.getConfiguration('dualcode').update('roles', cleanRoles(roles, ctx.settings().profiles), ctx.vscode.ConfigurationTarget.Global);
}
// Puts the old chains back. Unless forced, only when the roles are still what we applied: a change the user made meanwhile stays.
async function restore(ctx, force = false) {
  const r = ctx.context.globalState.get(KEY_RESTORE);
  if (!r) return;
  await ctx.context.globalState.update(KEY_RESTORE, undefined);
  const c = ctx.vscode.workspace.getConfiguration('dualcode');
  if (!force && r.applied !== undefined && JSON.stringify(c.inspect('roles')?.globalValue ?? null) !== r.applied) return;
  await c.update('roles', r.prev ?? undefined, ctx.vscode.ConfigurationTarget.Global);
}
// mode "next": until the task ends, then the old chains return. mode "default": written for good.
async function apply(preset, mode, ctx) {
  const c = ctx.vscode.workspace.getConfiguration('dualcode'), gs = ctx.context.globalState;
  const applied = JSON.stringify(cleanRoles(preset.roles, ctx.settings().profiles) ?? null);
  if (mode === 'next') {
    if (!gs.get(KEY_RESTORE)) await gs.update(KEY_RESTORE, { prev: c.inspect('roles')?.globalValue ?? null, name: preset.name, applied });
    else await gs.update(KEY_RESTORE, { ...gs.get(KEY_RESTORE), name: preset.name, applied });
  } else await gs.update(KEY_RESTORE, undefined);
  await setRoles(preset.roles, ctx);
  ctx.pushState();
}
async function applyByName(name, ctx) {
  const p = allPresets(ctx.settings()).find(x => x.name.toLowerCase() === String(name).trim().toLowerCase());
  if (p) await apply(p, 'next', ctx);
  return !!p;
}

// ——— share ———
function scrub(v) {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => !SECRET.test(k)).map(([k, x]) => [k, scrub(x)]));
  return v;
}
function readRecipes(cwd) {
  const dir = path.join(cwd, '.dualcode', 'recipes');
  try { return fs.readdirSync(dir).filter(f => /^[\w.-]+\.md$/.test(f)).slice(0, 20).map(f => ({ file: f, content: fs.readFileSync(path.join(dir, f), 'utf8').slice(0, 20000) })); } catch { return []; }
}
function exportTeam(cfg, cwd) {
  return scrub({ dualcode: 'team', version: 1, roles: currentRoles(cfg),
    customRoles: (cfg.customRoles || []).map(r => ({ id: r.id, name: r.name, does: r.does, kind: r.kind, chain: (cfg.chains?.['custom:' + r.id] || []).map(id => (cfg.efforts?.['custom:' + r.id]?.[id] ? { profile: id, effort: cfg.efforts['custom:' + r.id][id] } : id)) })),
    playbook: cfg.playbook, presets: userPresets().map(p => ({ name: p.name, roles: p.roles })), recipes: cwd ? readRecipes(cwd) : [] });
}

// Validates a team file against the profiles that exist here. → { ok, data, problems, dropped } or { ok:false, error }.
function parseTeam(text, cfg) {
  let raw;
  try { raw = JSON.parse(String(text).slice(0, 2e6)); } catch { return { ok: false, error: 'That file is not valid JSON.' }; }
  if (!raw || typeof raw !== 'object' || raw.dualcode !== 'team') return { ok: false, error: 'That file is not a DualCode team file.' };
  if (raw.version !== 1) return { ok: false, error: 'This team file needs a newer DualCode (version ' + String(raw.version).slice(0, 8) + ').' };
  const problems = [], list = cfg.profiles || [], data = scrub(raw);
  const count = r => ROLES.reduce((n, k) => n + entries(r?.[k]).length, 0);
  const roles = data.roles && typeof data.roles === 'object' ? cleanRoles(data.roles, list) : null;
  const customRoles = cleanCustom(cleanCustomRoles(data.customRoles, problems), list);
  const playbook = Array.isArray(data.playbook) ? cleanPlaybook(data.playbook, problems) : null;
  const presets = (Array.isArray(data.presets) ? data.presets : []).slice(0, MAX_USER).map(p => ({ name: String(p?.name || '').replace(/\s+/g, ' ').trim().slice(0, 30), roles: p?.roles && typeof p.roles === 'object' ? cleanRoles(p.roles, list) : null })).filter(p => p.name && p.roles);
  const recs = (Array.isArray(data.recipes) ? data.recipes : []).slice(0, 20).filter(r => r && /^[\w.-]+\.md$/.test(r.file) && typeof r.content === 'string').map(r => ({ file: r.file, content: r.content.slice(0, 20000) }));
  const dropped = roles && data.roles ? Math.max(0, count(data.roles) - count(roles)) : 0;
  return { ok: true, data: { roles, customRoles, playbook, presets, recipes: recs }, problems, dropped };
}
// Plain lines for the confirmation: what applying would change.
function summarize(team, cfg, cwd) {
  const { roles, customRoles, playbook, presets, recipes: recs } = team.data, now = currentRoles(cfg), lines = [];
  if (roles) { const changed = ROLES.filter(r => !sameRoles({ [r]: roles[r] }, { [r]: now[r] })); lines.push(changed.length ? 'Role chains change for: ' + changed.join(', ') + '.' : 'Role chains: no change.'); }
  const have = new Set((cfg.customRoles || []).map(r => r.id));
  if (customRoles.length) lines.push('Custom roles: ' + customRoles.length + ' (' + customRoles.filter(r => !have.has(r.id)).length + ' new).');
  if (playbook) lines.push('Playbook: ' + playbook.length + ' rules' + (JSONS(playbook) === JSONS(cfg.playbook) ? ' (no change).' : ' (replaces yours).'));
  if (presets.length) lines.push('Team presets: ' + presets.length + ' added or updated.');
  if (recs.length) { const fresh = recs.filter(r => !cwd || !fs.existsSync(path.join(cwd, '.dualcode', 'recipes', r.file))); lines.push('Recipes: ' + fresh.length + ' new' + (recs.length > fresh.length ? ', ' + (recs.length - fresh.length) + ' already here (kept)' : '') + '.'); }
  if (team.dropped) lines.push(team.dropped + ' model' + (team.dropped === 1 ? '' : 's') + ' in the file are not set up here and are left out.');
  return lines.concat(team.problems.slice(0, 3));
}
async function applyTeam(team, ctx) {
  const c = ctx.vscode.workspace.getConfiguration('dualcode'), G = ctx.vscode.ConfigurationTarget.Global, { data } = team, cwd = ctx.root();
  await ctx.context.globalState.update(KEY_RESTORE, undefined);
  if (data.roles) await c.update('roles', data.roles, G);
  if (data.customRoles.length) await c.update('customRoles', data.customRoles, G);
  if (data.playbook) await c.update('playbook', data.playbook, G);
  if (data.presets.length) {
    const mine = userPresets().filter(p => !data.presets.some(x => x.name.toLowerCase() === p.name.toLowerCase()));
    await ctx.context.globalState.update(KEY_USER, mine.concat(data.presets.map(p => ({ id: 'u-' + slug(p.name), name: p.name, roles: p.roles }))).slice(-MAX_USER));
  }
  if (cwd && data.recipes.length) {
    const dir = path.join(cwd, '.dualcode', 'recipes');
    fs.mkdirSync(dir, { recursive: true });
    for (const r of data.recipes) if (!fs.existsSync(path.join(dir, r.file))) fs.writeFileSync(path.join(dir, r.file), r.content);
  }
  ctx.pushState();
}
async function confirmAndApply(text, ctx, source) {
  const cfg = ctx.settings(), team = parseTeam(text, cfg);
  if (!team.ok) return ctx.vscode.window.showWarningMessage('DualCode: ' + team.error);
  const lines = summarize(team, cfg, ctx.root());
  const pick = await ctx.vscode.window.showInformationMessage('Apply ' + source + '?', { modal: true, detail: lines.join('\n') || 'Nothing in it differs from your setup.' }, 'Apply');
  if (pick !== 'Apply') return;
  await applyTeam(team, ctx);
  ctx.post('toast', { text: 'Team settings applied.' });
}

const projectFile = cwd => path.join(cwd, PROJECT);
const pcache = new Map();
function projectTeam(cwd, cfg) {
  let mt;
  try { mt = fs.statSync(projectFile(cwd)).mtimeMs; } catch { return { exists: false }; }
  const key = cwd + '|' + mt + '|' + JSONS(currentRoles(cfg)) + (cfg.customRoles || []).length + JSONS(cfg.playbook);
  if (pcache.has(key)) return pcache.get(key);
  const team = parseTeam(fs.readFileSync(projectFile(cwd), 'utf8'), cfg);
  const mine = exportTeam(cfg), his = team.ok ? team.data : null;
  const same = !!his && sameRoles(his.roles, mine.roles) && JSONS(his.customRoles) === JSONS(cleanCustom(mine.customRoles, cfg.profiles)) && (!his.playbook || JSONS(his.playbook) === JSONS(cfg.playbook));
  const out = { exists: team.ok, same };
  pcache.clear(); pcache.set(key, out);
  return out;
}

// ——— view ———
function view({ view, cwd, cfg }) {
  if (!cfg.profiles) return;
  const presets = allPresets(cfg), now = currentRoles(cfg), restoreInfo = host?.context?.globalState.get(KEY_RESTORE);
  (view.ext ||= {}).team = {
    presets: presets.map(p => ({ id: p.id, name: p.name, note: p.note || '', user: !!p.user })),
    current: presets.find(p => sameRoles(p.roles, now))?.id || '',
    next: restoreInfo?.name || '',
    project: cwd ? projectTeam(cwd, cfg) : { exists: false }
  };
}

async function taskEnd() { if (host) await restore(host); }

const ok = ctx => !!ctx.root() && ctx.vscode.workspace.isTrusted;
const messages = {
  'team:apply': async (m, ctx) => { const p = allPresets(ctx.settings()).find(x => x.id === m.id); if (p) await apply(p, m.mode === 'default' ? 'default' : 'next', ctx); },
  'team:clear': async (m, ctx) => { await restore(ctx, true); ctx.pushState(); },
  'team:save': async (m, ctx) => {
    const name = String(m.name || '').replace(/\s+/g, ' ').trim().slice(0, 30);
    if (!name) return;
    const cfg = ctx.settings(), list = userPresets().filter(p => p.name.toLowerCase() !== name.toLowerCase());
    if (list.length >= MAX_USER) return ctx.post('toast', { text: 'Keep at most ' + MAX_USER + ' saved teams. Delete one first.' });
    await ctx.context.globalState.update(KEY_USER, list.concat({ id: 'u-' + slug(name), name, roles: currentRoles(cfg) }));
    ctx.pushState(); ctx.post('toast', { text: 'Saved team “' + name + '”.' });
  },
  'team:delete': async (m, ctx) => { await ctx.context.globalState.update(KEY_USER, userPresets().filter(p => p.id !== m.id)); ctx.pushState(); },
  'team:export': async (m, ctx) => {
    const vs = ctx.vscode, uri = await vs.window.showSaveDialog({ defaultUri: vs.Uri.file(path.join(ctx.root() || require('node:os').homedir(), 'dualcode-team.json')), filters: { 'DualCode team': ['json'] } });
    if (!uri) return;
    await vs.workspace.fs.writeFile(uri, Buffer.from(JSON.stringify(exportTeam(ctx.settings(), ctx.root()), null, 2) + '\n'));
    ctx.post('toast', { text: 'Team exported. It holds no sign-in details.' });
  },
  'team:import': async (m, ctx) => {
    const vs = ctx.vscode, got = await vs.window.showOpenDialog({ canSelectMany: false, filters: { 'DualCode team': ['json'] } });
    if (!got?.[0]) return;
    await confirmAndApply(Buffer.from(await vs.workspace.fs.readFile(got[0])).toString('utf8'), ctx, 'this team file');
  },
  'team:toProject': async (m, ctx) => {
    if (!ok(ctx)) return;
    const cwd = ctx.root();
    fs.mkdirSync(path.dirname(projectFile(cwd)), { recursive: true });
    fs.writeFileSync(projectFile(cwd), JSON.stringify(exportTeam(ctx.settings(), cwd), null, 2) + '\n');
    ctx.pushState(); ctx.post('toast', { text: 'Saved to .dualcode/team.json. Commit it to share the team.' });
  },
  'team:useProject': async (m, ctx) => { if (ok(ctx) && fs.existsSync(projectFile(ctx.root()))) await confirmAndApply(fs.readFileSync(projectFile(ctx.root()), 'utf8'), ctx, "this project's team"); }
};

module.exports = { computePresets, currentRoles, sameRoles, exportTeam, parseTeam, summarize, scrub, applyByName, hooks: { view, taskEnd }, messages,
  activate: ctx => {
    host = ctx;
    if (!ctx.context?.globalState || !ctx.root) return; // headless (tests, background runner)
    const job = ctx.root() && ctx.engine.job(ctx.root());
    if ((!job || job.finished) && ctx.context.globalState.get(KEY_RESTORE)) restore(ctx).catch(() => {});
  } };
