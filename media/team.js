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
  const api = { ROLES, slug, uniqueId, move, validate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.DualTeam = api;
})(typeof window !== 'undefined' ? window : globalThis);
