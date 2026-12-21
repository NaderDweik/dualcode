// Pure helpers for editing the team in the panel (also loaded by node tests).
(function (root) {
  'use strict';
  const ROLES = ['lead', 'supervisor', 'worker', 'reviewer'];
  // "My Work Claude!" -> "my-work-claude"; always starts with a letter, at most 40 characters.
  function slug(label) {
    let s = String(label || '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/-{2,}/g, '-').replace(/^[-_]+|[-_]+$/g, '');
    if (s && !/^[a-z]/.test(s)) s = 'm-' + s;
    return s.slice(0, 40).replace(/[-_]+$/, '');
  }
  function uniqueId(label, taken) {
    const base = slug(label);
    if (!base) return '';
    let id = base, n = 2;
    while (taken.includes(id)) { const suffix = '-' + n++; id = base.slice(0, 40 - suffix.length) + suffix; }
    return id;
  }
  // Moves list[from] so it lands before original index `at` (0..length). Returns a new list.
  function move(list, from, at) {
    if (from < 0 || from >= list.length) return list.slice();
    const out = list.slice(), [item] = out.splice(from, 1);
    out.splice(Math.max(0, Math.min(out.length, at > from ? at - 1 : at)), 0, item);
    return out;
  }
  function validate(form, profiles, clis, self) {
    profiles = profiles.filter(p => p.id !== self);
    if (!String(form.label || '').trim()) return 'Give the model a name.';
    if (!self && !uniqueId(form.label, profiles.map(p => p.id))) return 'Use letters or digits in the name.';
    if (!clis.some(c => c.id === form.cli)) return 'Choose a CLI.';
    if (profiles.some(p => p.label.toLowerCase() === String(form.label).trim().toLowerCase())) return 'A model named “' + String(form.label).trim() + '” already exists.';
    return '';
  }
  const connected = acct => !!acct && acct.connected === true && acct.installed !== false && acct.compatible !== false;
  // The model pool for one role's "+" menu: per connected CLI, the profiles not yet in the chain, then the catalog
  // models nobody has set up yet. cats: { [cli]: { models, fallback } | 'loading' | null } for that CLI's catalog.
  function pool({ profiles, accounts, clis, cats, chain }) {
    const out = [];
    for (const c of clis) {
      const own = profiles.filter(p => p.cli === c.id);
      if (!own.some(p => connected(accounts[p.account]))) continue;
      const cat = cats[c.id], live = cat && cat !== 'loading' && Array.isArray(cat.models) ? cat : null;
      out.push({ cli: c.id, label: c.label, loading: cat === 'loading',
        configured: own.filter(p => p.enabled && !chain.includes(p.id)),
        fresh: live ? live.models.filter(m => !own.some(p => p.model === m.id || (!p.model && live.fallback?.model === m.id))) : [] });
    }
    return out;
  }
  // The profile that picking a catalog model creates: unique id from cli + model, named like the model.
  function profileFor(cli, model, profiles, configDir) {
    const id = uniqueId(cli + '-' + model.id, profiles.map(p => p.id)) || uniqueId('m-' + cli, profiles.map(p => p.id));
    return { id, label: String(model.label || model.id).slice(0, 40), cli, model: model.id, effort: '', configDir: configDir || '', roles: [], enabled: true };
  }
  const NAME_MAX = 30, DOES_MAX = 160, MAX_CUSTOM = 12;
  const TITLE_MAX = 24, TEXT_MAX = 200, MAX_RULES = 12;
  function validateRole(f, roles, self) {
    const name = String(f.name || '').trim(), does = String(f.does || '').replace(/\s+/g, ' ').trim();
    if (!name) return 'Give the role a name.';
    if (name.length > NAME_MAX) return 'Keep the name under ' + NAME_MAX + ' characters.';
    if (ROLES.some(r => r === slug(name)) || roles.some(r => r.id !== self && r.name.toLowerCase() === name.toLowerCase())) return 'A role named “' + name + '” already exists.';
    if (!slug(name)) return 'Use letters or digits in the name.';
    if (!does) return 'Say what this role does.';
    if (does.length > DOES_MAX) return 'Keep it under ' + DOES_MAX + ' characters.';
    if (f.kind !== 'build' && f.kind !== 'check') return 'Choose a type.';
    return '';
  }
  function validateRule(f) {
    const title = String(f.title || '').trim(), text = String(f.text || '').replace(/\s+/g, ' ').trim();
    if (!title) return 'Give the rule a title.';
    if (title.length > TITLE_MAX) return 'Keep the title under ' + TITLE_MAX + ' characters.';
    if (!text) return 'Write the rule.';
    if (text.length > TEXT_MAX) return 'Keep the rule under ' + TEXT_MAX + ' characters.';
    return '';
  }
  const api = { ROLES, slug, uniqueId, move, validate, connected, pool, profileFor, validateRole, validateRule, NAME_MAX, DOES_MAX, MAX_CUSTOM, TITLE_MAX, TEXT_MAX, MAX_RULES };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.DualTeam = api;
})(typeof window !== 'undefined' ? window : globalThis);
