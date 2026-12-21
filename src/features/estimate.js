'use strict';
// Pure estimator for a plan: steps, minutes and share of each plan's current session. Everything here is a rough
// guess from this folder's own history; the panel always labels it "estimate".

// Dial effects relative to Balanced (tokens, minutes). Heuristics from cascade and effort-routing results, not measurements.
const DIAL = { max: { tokens: 1.3, minutes: 1.15 }, balanced: { tokens: 1, minutes: 1 }, eco: { tokens: 0.8, minutes: 0.9 } };
const DEFAULTS = { lead: { tokens: 60000, minutes: 3 }, supervisor: { tokens: 40000, minutes: 2 }, worker: { tokens: 40000, minutes: 2 }, reviewer: { tokens: 25000, minutes: 1.5 } };
const TIERS = ['worker', 'supervisor', 'lead'];
const weighted = u => (u.input || 0) + (u.output || 0) + (u.cacheWrite || 0) + (u.cacheRead || 0) / 10;
const tierOf = p => TIERS[p.complexity === 'hard' ? 2 : p.complexity === 'medium' ? 1 : 0];

// stats: { profileId: {turns, input, output, cacheRead, cacheWrite, durationMs} }, chains: { role: [profileId] }
// → { role: { tokens, minutes } | null } averaged over the profiles of that role.
function roleAverages(stats = {}, chains = {}) {
  const out = {};
  for (const role of Object.keys(DEFAULTS)) {
    let turns = 0, tokens = 0, ms = 0;
    for (const id of chains[role] || []) { const s = stats[id]; if (s?.turns > 0) { turns += s.turns; tokens += weighted(s); ms += s.durationMs || 0; } }
    out[role] = turns ? { tokens: tokens / turns, minutes: ms / turns / 60000 || DEFAULTS[role].minutes } : null;
  }
  return out;
}

// history records → { accountId: percent-of-session per weighted token }, only where a record shows a session delta.
function ratios(history = []) {
  const sum = {};
  for (const h of history) {
    const t = h.cost?.tokens;
    const tokens = t ? Math.max(0, (t.read || 0) - (t.cached || 0)) + (t.cached || 0) / 10 + (t.written || 0) : 0;
    if (!tokens) continue;
    for (const a of h.cost.accounts || []) {
      const d = (a.deltas || []).find(x => /session/i.test(x.label) && !x.reset);
      if (!d || !(d.delta >= 0)) continue;
      const k = String(a.account).toLowerCase(), s = sum[k] || (sum[k] = { pct: 0, tokens: 0 });
      s.pct += d.delta; s.tokens += tokens;
    }
  }
  return Object.fromEntries(Object.entries(sum).filter(([, s]) => s.tokens > 0 && s.pct > 0).map(([k, s]) => [k, s.pct / s.tokens]));
}

// packages: [{complexity, difficulty, risk}]; roleAccounts: { role: accountId }; → { steps, minutes, tokens, accounts: [{account, pct|null}] }
function estimate({ packages = [], averages = {}, roleAccounts = {}, ratio = {}, dial = 'balanced', maxParallel = 3 }) {
  const f = DIAL[dial] || DIAL.balanced;
  const per = role => averages[role] || DEFAULTS[role];
  const byRole = { lead: 2, supervisor: 0, worker: 0, reviewer: 0 };
  for (const p of packages) { byRole[tierOf(p)]++; byRole.reviewer++; }
  const par = 1 + (Math.min(maxParallel, Math.max(1, packages.length)) - 1) * 0.5;
  let tokens = 0, minutes = 0;
  const acct = {};
  for (const [role, n] of Object.entries(byRole)) {
    if (!n) continue;
    const t = n * per(role).tokens * f.tokens;
    tokens += t;
    minutes += n * per(role).minutes * f.minutes / (role === 'lead' ? 1 : par);
    const a = roleAccounts[role];
    if (a) acct[a] = (acct[a] || 0) + t;
  }
  const accounts = Object.entries(acct).map(([account, t]) => ({ account, pct: ratio[account.toLowerCase()] ? Math.max(1, Math.round(t * ratio[account.toLowerCase()])) : null }));
  return { packages: packages.length, steps: Object.values(byRole).reduce((a, b) => a + b, 0), minutes: Math.max(1, Math.round(minutes)), tokens: Math.round(tokens), accounts };
}

// Share of tokens the dial saves against Max, 0–100.
const saving = dial => Math.round((1 - (DIAL[dial] || DIAL.balanced).tokens / DIAL.max.tokens) * 100);

module.exports = { DIAL, DEFAULTS, roleAverages, ratios, estimate, saving };
