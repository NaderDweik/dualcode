'use strict';
// Applies panel edits to the raw dualcode.profiles setting without losing fields the panel does not show.

const { defaultList, ROLES, profiles, findCli, cleanEffort, DEFAULT_PROFILES, expandHome } = require('./profiles');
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
const SUBSCRIPTION_CLIS = ['claude', 'codex'];
function addSubscription({ raw, roles, customRoles, cli, find = findCli }) {
  if (!SUBSCRIPTION_CLIS.includes(cli)) return null;
  const list = (Array.isArray(raw) && raw.length ? raw : defaultList(find)).filter(Boolean).map(p => ({ ...p }));
  const mine = list.filter(p => (p.cli || p.adapter) === cli);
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
  const last = list.reduce((at, p, i) => ((p.cli || p.adapter) === cli ? i : at), list.length - 1);
  list.splice(last + 1, 0, ...copies);
  const grow = chain => { const out = []; for (const e of entries(chain)) { out.push(e); if (twin.has(e.id)) out.push({ ...e, id: twin.get(e.id) }); } return store(out); };
  const nextRoles = hasRoles(roles) ? Object.fromEntries(Object.entries(roles).map(([r, c]) => [r, Array.isArray(c) ? grow(c) : c])) : null;
  const nextCustom = Array.isArray(customRoles) && customRoles.length ? customRoles.map(r => (r && Array.isArray(r.chain) ? { ...r, chain: grow(r.chain) } : r)) : null;
  return { list, roles: nextRoles, customRoles: nextCustom, first: copies[0]?.id || '', dir, n };
}

// Removes every profile on one account (cli + config folder). The main account of a CLI is never removed here.
function removeSubscription(raw, account) {
  const list = Array.isArray(raw) ? raw.filter(Boolean) : [];
  const gone = list.filter(p => p.configDir && (p.account || ((p.cli || p.adapter) + ':' + expandHome(p.configDir))) === account);
  return { list: list.filter(p => !gone.includes(p)), gone };
}

module.exports = { mergeProfiles, validateList, cleanRoles, hasRoles, cleanCustom, addSubscription, removeSubscription, SUBSCRIPTION_CLIS };
