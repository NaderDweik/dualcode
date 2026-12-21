'use strict';
// Applies panel edits to the raw dualcode.profiles setting without losing fields the panel does not show.

const { defaultList, ROLES, profiles, findCli, cleanEffort } = require('./profiles');
const { cleanChain, cleanCustomRoles } = require('./roles');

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

module.exports = { mergeProfiles, validateList, cleanRoles, hasRoles, cleanCustom };
