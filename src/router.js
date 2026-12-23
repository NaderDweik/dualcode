'use strict';

// Chooses which profile runs a step. Pure and deterministic so it can be tested offline.
//
// Score (lower wins), each term explained in the returned reason:
//   role fit     0, 40, 80 … by position in the role chain; profiles outside the chain +120 (fallback only)
//   headroom     0.6 × the binding window's used percent (unknown counts as 50%)
//   reserve      +60 when a non-lead step would draw on an account above reserveAbove, keeping lead capacity
//   spread       +25 per step already running on the same account (parallel packages fan out)
//   pressure     +100 at 90% or more of any window
//   sticky       -40 for the profile that owns the current chat session (its prompt cache is warm)
// Excluded: disabled or missing CLIs, signed-out accounts, accounts cooling down, windows at 100%,
// CLIs whose adapter says readOnly: false when the step is read-only (aider), and CLIs that cannot edit files (edits: false, local models) when the step builds.

const { headroomFor } = require('./usage');
const { ADAPTERS } = require('./adapters');

const LOCAL = new Set(['ollama', 'lmstudio']);
const WEIGHTS = { rank: 40, outside: 120, headroom: 0.6, unknown: 50, reserve: 60, spread: 25, pressure: 100, sticky: 40, sameVendor: 45, track: 80, local: 70 };

function rank(list, { role, roleName = role, preference = 'auto', chains, snapshots = {}, cooldowns = {}, inUse = new Map(),
  reserveAbove = 80, strictRoles = false, readOnly = false, needsEdit = false, exclude = new Set(), sticky = '', builtWith = '', track = null, localFirst = false, now = Date.now() }) {
  const chain = chains?.[role] || [];
  const leadAccounts = new Set((chains?.lead || []).map(id => list.find(p => p.id === id)?.account).filter(Boolean));
  const ranked = [], skipped = [];
  for (const p of list) {
    if (preference !== 'auto' && preference !== p.id) continue;
    const skip = why => skipped.push({ id: p.id, why });
    if (!p.enabled) { skip('disabled'); continue; }
    if (exclude.has(p.id) || exclude.has(p.account)) { skip('already tried for this step'); continue; }
    const snap = snapshots[p.account];
    if (readOnly && ADAPTERS[p.cli]?.readOnly === false) { skip('cannot run read-only steps'); continue; }
    if (needsEdit && ADAPTERS[p.cli]?.edits === false) { skip('cannot edit files'); continue; }
    if (snap?.installed === false) { skip('CLI not installed'); continue; }
    if (snap?.compatible === false) { skip('installed binary is not the official ' + p.cli + ' CLI'); continue; }
    if (snap?.connected === false) { skip('signed out'); continue; }
    if ((cooldowns[p.account] || 0) > now) { skip('limit reached, resets ' + new Date(cooldowns[p.account]).toISOString()); continue; }
    const { used, binding } = headroomFor(snap, p.family, now);
    if (used !== null && used >= 100) { skip((binding?.label || 'a window') + ' is full'); continue; }
    const pos = chain.indexOf(p.id);
    if (strictRoles && preference === 'auto' && pos < 0) { skip('not assigned to ' + roleName); continue; }
    const parts = [];
    let score = pos >= 0 ? pos * WEIGHTS.rank : WEIGHTS.outside;
    parts.push(pos >= 0 ? (pos === 0 ? 'first choice for ' + roleName : '#' + (pos + 1) + ' for ' + roleName) : 'fallback for ' + roleName);
    const u = used === null ? WEIGHTS.unknown : used;
    score += u * WEIGHTS.headroom;
    parts.push(used === null ? 'usage unknown' : Math.round(used) + '% of ' + String(binding?.label || 'limit').replace(/ · /g, ', '));
    if (role !== 'lead' && used !== null && used >= reserveAbove && leadAccounts.has(p.account)) { score += WEIGHTS.reserve; parts.push('kept for lead work'); }
    if (used !== null && used >= 90) { score += WEIGHTS.pressure; parts.push('near its limit'); }
    // A reviewer from another vendor catches the blind spots a model shares with itself.
    // Track record on this kind of package: 90% first-try passes pulls a model up, 50% pushes it down.
    const tr = track?.[p.id];
    if (tr) { score -= (tr.rate - 0.7) * WEIGHTS.track; parts.push(Math.round(tr.rate * 100) + '% first-try passes on ' + (tr.kind || 'this kind') + ' (' + tr.n + ')'); }
    // Local first: a model on this machine (free, private) takes the read-only steps it can do.
    if (localFirst && !needsEdit && LOCAL.has(p.cli)) { score -= WEIGHTS.local; parts.push('local model first'); }
    if (builtWith && p.cli === builtWith) { score += WEIGHTS.sameVendor; parts.push('same vendor as the builder'); }
    else if (builtWith) parts.push('a different vendor checks the work');
    if (sticky === p.id) { score -= WEIGHTS.sticky; parts.push('continues its own session (cached context)'); }
    const busy = inUse.get(p.account) || 0;
    if (busy) { score += busy * WEIGHTS.spread; parts.push(busy + ' step' + (busy > 1 ? 's' : '') + ' already running here'); }
    ranked.push({ profile: p, score: Math.round(score * 10) / 10, reason: parts.join(' · ') });
  }
  ranked.sort((a, b) => a.score - b.score || list.indexOf(a.profile) - list.indexOf(b.profile));
  return { ranked, skipped };
}

// Earliest time any eligible account frees up (cooldown end or the reset of a full window).
function nextCapacity(list, { preference = 'auto', snapshots = {}, cooldowns = {}, now = Date.now() }) {
  let best = 0;
  for (const p of list) {
    if (!p.enabled || (preference !== 'auto' && preference !== p.id)) continue;
    const snap = snapshots[p.account];
    if (snap?.installed === false || snap?.compatible === false || snap?.connected === false) continue;
    const times = [cooldowns[p.account] || 0];
    for (const w of snap?.windows || []) {
      const t = w.resetsAt ? Date.parse(w.resetsAt) : 0;
      if ((w.appliesTo === 'all' || w.appliesTo === p.family) && w.usedPercent >= 100 && t > now) times.push(t);
    }
    const t = Math.max(...times);
    if (t > now && (!best || t < best)) best = t;
  }
  return best;
}

module.exports = { rank, nextCapacity, WEIGHTS };
