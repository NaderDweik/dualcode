'use strict';
// Role chains with per-entry effort, and user-defined roles. Chain entries are a profile id (string) or { profile, effort }.

const { ROLES, cleanEffort } = require('./profiles');

const ID = /^[a-z][a-z0-9_-]{0,39}$/;
const KINDS = ['build', 'check'];
const MAX_CUSTOM = 12;
const NAME_MAX = 30, DOES_MAX = 160;
const oneLine = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

// → [{ id, effort }] in order, unique ids, effort '' when none. Anything else is dropped.
function entries(chain) {
  const out = [];
  for (const e of Array.isArray(chain) ? chain : []) {
    const id = typeof e === 'string' ? e : e && typeof e === 'object' && typeof e.profile === 'string' ? e.profile : '';
    if (id && !out.some(x => x.id === id)) out.push({ id, effort: typeof e === 'object' ? cleanEffort(e.effort) : '' });
  }
  return out;
}
// Back to the stored form: plain string unless an effort is set.
const store = list => list.map(e => (e.effort ? { profile: e.id, effort: e.effort } : e.id));

// Custom roles from the raw setting. Invalid ones are dropped with a note in `problems`.
function cleanCustomRoles(raw, problems = []) {
  const out = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    const where = r && r.id ? '“' + r.id + '”' : 'a custom role';
    if (!r || typeof r !== 'object') { problems.push('Ignored a custom role that is not an object.'); continue; }
    const name = oneLine(r.name, NAME_MAX), does = oneLine(r.does, DOES_MAX);
    if (!ID.test(String(r.id || '')) || ROLES.includes(r.id)) { problems.push('Ignored ' + where + ': id must be lowercase letters, digits, - or _, and not a built-in role.'); continue; }
    if (!name || !does) { problems.push('Ignored ' + where + ': it needs a name and what it does.'); continue; }
    if (!KINDS.includes(r.kind)) { problems.push('Ignored ' + where + ': type must be build or check.'); continue; }
    if (out.some(x => x.id === r.id)) { problems.push('Ignored a second custom role “' + r.id + '”.'); continue; }
    if (out.length >= MAX_CUSTOM) { problems.push('Ignored ' + where + ': at most ' + MAX_CUSTOM + ' custom roles.'); continue; }
    out.push({ id: r.id, name, does, kind: r.kind, chain: store(entries(r.chain)), ...(typeof r.brief === 'string' && r.brief.trim() ? { brief: r.brief.trim().slice(0, 1500) } : {}) });
  }
  return out;
}

// Drops profile ids that no longer exist; keeps efforts.
const cleanChain = (chain, ids) => store(entries(chain).filter(e => ids.includes(e.id)));

module.exports = { entries, store, cleanCustomRoles, cleanChain, KINDS, MAX_CUSTOM, NAME_MAX, DOES_MAX, ID };
