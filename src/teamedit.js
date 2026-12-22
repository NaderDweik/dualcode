'use strict';
// Applies panel edits to the raw dualcode.profiles setting without losing fields the panel does not show.

const { defaultList, ROLES, profiles, findCli, cleanEffort, DEFAULT_PROFILES, expandHome, CLI_INFO } = require('./profiles');
const { cleanChain, cleanCustomRoles, entries, store } = require('./roles');

const FIELDS = ['label', 'cli', 'model', 'effort', 'configDir', 'roles', 'enabled'];

// raw: configured profiles (may be empty -> start from the defaults). incoming: [{id, ...edited fields}] in the wanted order.
function mergeProfiles(raw, incoming, find = findCli) {
  const base = Array.isArray(raw) && raw.length ? raw : defaultList(find);
  const out = [];
  for (const item of Array.isArray(incoming) ? incoming : []) {
    if (!item || typeof item !== 'object') continue;
    const old = base.find(b => b && b.id === item.id) || {};
    const next = { ...old, id: item.id };
    for (const k of FIELDS) {
      if (item[k] === undefined) continue;
      if (k === 'configDir' && !item[k]) delete next.configDir; else if (k === 'model' && !item[k]) next.model = '';
      else if (k === 'effort') { const e = cleanEffort(item[k]); if (e) next.effort = e; else delete next.effort; } else next[k] = item[k];
    }
    if (next.enabled === true) delete next.enabled;
    out.push(next);
  }
  return out;
}

function validateList(list) {
  const problems = [];
  const ok = profiles(list, problems);
  if (!list.length) problems.push('Keep at least one model.');
  else if (ok.length === list.length && !ok.some(p => p.enabled)) problems.push('Keep at least one model on.');
  return problems;
}

// Chains hold only ids that exist (efforts kept); drops ids of removed profiles.
function cleanRoles(roles, list) {
  const ids = list.map(p => p.id), out = {};
  for (const r of ROLES) out[r] = cleanChain(roles?.[r], ids);
  return out;
}

// Custom roles from the panel: validated like the setting, chains limited to existing profiles.
function cleanCustom(raw, list) {
  const ids = list.map(p => p.id);
  return cleanCustomRoles(raw).map(r => ({ ...r, chain: cleanChain(r.chain, ids) }));
}

// True when a chains object has at least one non-empty list.
const hasRoles = c => !!c && typeof c === 'object' && ROLES.some(r => Array.isArray(c[r]) && c[r].length);

// One click "add a subscription": copies the CLI's main-account models (same model, effort and roles) onto a new
// config folder, ~/.claude-2, ~/.claude-3 …, and puts each copy right after its original in every chain, so the
// router can spread work across both plans and switch when one is full. Returns null for CLIs without a login folder.
// CLIs whose sign-in can live in its own folder (a config env var), so two accounts can run side by side.
const SUBSCRIPTION_CLIS = Object.keys(CLI_INFO).filter(c => CLI_INFO[c].configEnv);
// Roles a newly added provider starts with. Local models answer in text only, so they review.
const startRoles = cli => DEFAULT_PROFILES.find(p => p.cli === cli)?.roles || (CLI_INFO[cli]?.local ? ['reviewer'] : ['worker', 'reviewer']);
const cliOf = p => p.cli || p.adapter;
function addSubscription({ raw, roles, customRoles, cli, find = findCli }) {
  if (!SUBSCRIPTION_CLIS.includes(cli)) return null;
  const list = (Array.isArray(raw) && raw.length ? raw : defaultList(find)).filter(Boolean).map(p => ({ ...p }));
  const mine = list.filter(p => cliOf(p) === cli);
  const used = new Set(mine.map(p => expandHome(p.configDir)));
  let n = 2;
  while (used.has(expandHome('~/.' + cli + '-' + n))) n++;
  const dir = '~/.' + cli + '-' + n;
  let src = mine.filter(p => !p.configDir);
  if (!src.length) src = mine.length ? mine.filter(p => p.configDir === mine[0].configDir) : DEFAULT_PROFILES.filter(p => p.cli === cli).map(({ optional, ...p }) => p);
  const ids = new Set(list.map(p => p.id)), twin = new Map();
  const copies = src.map(p => {
    let id = (p.id + '-' + n).slice(0, 40);
    for (let k = 2; ids.has(id); k++) id = (p.id + '-' + n + '-' + k).slice(0, 40);
    ids.add(id); twin.set(p.id, id);
    const { account, enabled, ...rest } = p;
    return { ...rest, id, label: String(p.label || p.id).slice(0, 36) + ' · ' + n, configDir: dir };
  });
  // Copies sit right after the last profile of this CLI, so chains built from profile order stay grouped.
  const last = list.reduce((at, p, i) => (cliOf(p) === cli ? i : at), list.length - 1);
  list.splice(last + 1, 0, ...copies);
  const grow = chain => { const out = []; for (const e of entries(chain)) { out.push(e); if (twin.has(e.id)) out.push({ ...e, id: twin.get(e.id) }); } return store(out); };
  const nextRoles = hasRoles(roles) ? Object.fromEntries(Object.entries(roles).map(([r, c]) => [r, Array.isArray(c) ? grow(c) : c])) : null;
  const nextCustom = Array.isArray(customRoles) && customRoles.length ? customRoles.map(r => (r && Array.isArray(r.chain) ? { ...r, chain: grow(r.chain) } : r)) : null;
  return { list, roles: nextRoles, customRoles: nextCustom, first: copies[0]?.id || '', dir, n };
}

// A provider not in the team yet: one profile with its usual roles, added to the end of any explicit chain.
// cli 'stdio' is any other coding CLI: a command that reads the task on stdin and prints its answer.
function addProvider({ raw, roles, cli, label, command, args, find = findCli }) {
  if (!CLI_INFO[cli]) return null;
  const list = (Array.isArray(raw) && raw.length ? raw : defaultList(find)).filter(Boolean).map(p => ({ ...p }));
  const name = String(label || CLI_INFO[cli].label).trim().slice(0, 40);
  if (cli === 'stdio' && !String(command || '').trim()) return { error: 'Give the command that runs the CLI.' };
  const ids = new Set(list.map(p => p.id));
  const base = (cli === 'stdio' ? name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '') : cli).slice(0, 32) || 'cli';
  let id = base;
  for (let k = 2; ids.has(id); k++) id = base + '-' + k;
  const item = { id, label: name || id, cli, model: '', roles: startRoles(cli) };
  if (cli === 'stdio') { item.command = String(command).trim(); if (Array.isArray(args) && args.length) item.args = args.map(String).filter(Boolean); }
  list.push(item);
  const nextRoles = hasRoles(roles) ? Object.fromEntries(Object.entries(roles).map(([r, c]) => [r, Array.isArray(c) && item.roles.includes(r) ? c.concat(id) : c])) : null;
  return { list, roles: nextRoles, customRoles: null, first: id, added: 'provider' };
}

// The "+" in the panel: a CLI already in the team gets another account (when it can keep one per folder);
// a new one is added as a provider. { error } when neither is possible.
function addAccount(opts) {
  const list = Array.isArray(opts.raw) && opts.raw.length ? opts.raw : defaultList(opts.find || findCli);
  if (opts.cli !== 'stdio' && list.some(p => p && cliOf(p) === opts.cli)) {
    if (!SUBSCRIPTION_CLIS.includes(opts.cli)) return { error: CLI_INFO[opts.cli].label + ' is already added. It keeps one sign-in per computer, so a second account cannot run beside it.' };
    const r = addSubscription(opts);
    return r && { ...r, added: 'account' };
  }
  return addProvider(opts);
}

// Removes every profile on one account (all models that share its plan).
function removeSubscription(raw, account, find = findCli) {
  const list = (Array.isArray(raw) && raw.length ? raw : defaultList(find)).filter(Boolean);
  const accountOf = new Map(profiles(list, [], () => 'x').map(p => [p.id, p.account]));
  const gone = list.filter(p => accountOf.get(p.id) === account);
  return { list: list.filter(p => !gone.includes(p)), gone };
}

module.exports = { mergeProfiles, validateList, cleanRoles, hasRoles, cleanCustom, addSubscription, addProvider, addAccount, removeSubscription, SUBSCRIPTION_CLIS };
