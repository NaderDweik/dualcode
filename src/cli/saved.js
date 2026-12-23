'use strict';
// "Saved you": what a task's tokens would cost at API list prices, against the same tokens all on the top Claude model.
// Subscriptions don't bill per token, so this is the value of the work at list prices, labelled "≈" and "at API prices"
// everywhere it shows. Prices are per million tokens: [input, output, cache read, cache write]. Settings can override
// them (dualcode.prices: { "<model substring>": [in, out, read, write] }). Checked 2026-12.
const PRICES = [
  [/fable|mythos/i, [8, 40, 0.2, 10]],
  [/opus[-\s]?5[.-]?[56]|opus(?![-\s]?[0-9])/i, [4, 20, 0.2, 5]],
  [/opus/i, [5, 25, 0.5, 6.25]],
  [/sonnet[-\s]?4/i, [3, 15, 0.3, 3.75]],
  [/sonnet/i, [2, 10, 0.1, 2.5]],
  [/haiku[-\s]?4/i, [1, 5, 0.1, 1.25]],
  [/haiku/i, [0.1, 0.5, 0.01, 0.125]],
  [/gpt|codex|o[34]/i, [1.25, 10, 0.125, 1.25]],
  [/gemini|antigravity/i, [1.25, 10, 0.31, 1.25]],
  [/qwen|ollama|lmstudio|local/i, [0, 0, 0, 0]]
];
const TOP = [4, 20, 0.2, 5]; // the yardstick: every step on Opus

function rates(model, custom = {}) {
  const m = String(model || '');
  for (const [k, v] of Object.entries(custom || {})) if (k && m.toLowerCase().includes(k.toLowerCase()) && Array.isArray(v) && v.length === 4) return v;
  for (const [re, v] of PRICES) if (re.test(m)) return v;
  return null;
}
const usd = (t, r) => ((t.input || 0) * r[0] + (t.output || 0) * r[1] + (t.cacheRead || 0) * r[2] + (t.cacheWrite || 0) * r[3]) / 1e6;

// cost.tokens is { profileId: {input, output, cacheRead, cacheWrite} }; profiles map ids to models.
// → { actual, top, saved, share } in dollars, or null when nothing could be priced.
function value(tokens, profiles = [], custom) {
  let actual = 0, top = 0, priced = false;
  for (const [id, t] of Object.entries(tokens || {})) {
    const p = profiles.find(x => x.id === id) || {};
    const r = rates(p.model || p.label || id, custom) || rates(p.cli, custom);
    if (!r) continue;
    priced = true;
    actual += usd(t, r);
    top += usd(t, TOP);
  }
  if (!priced || top <= 0) return null;
  return { actual, top, saved: Math.max(0, top - actual), share: Math.max(0, 1 - actual / top) };
}

const money = n => (n >= 100 ? '$' + Math.round(n) : n >= 1 ? '$' + n.toFixed(2) : n >= 0.01 ? '$' + n.toFixed(2) : '<$0.01');

// The running total in the global store, across every task.
function record(store, v) {
  if (!store || !v) return null;
  const all = store.get('cli.saved', { actual: 0, top: 0, tasks: 0 }) || {};
  const next = { actual: (all.actual || 0) + v.actual, top: (all.top || 0) + v.top, tasks: (all.tasks || 0) + 1 };
  try { store.update('cli.saved', next); } catch {}
  return next;
}
function line(v) {
  if (!v) return '';
  return '≈ ' + money(v.actual) + ' at API prices · ' + money(v.top) + ' if every step ran on Opus' + (v.share >= 0.05 ? ' · ' + Math.round(v.share * 100) + '% less' : '');
}
function total(store) {
  const all = store?.get?.('cli.saved', null);
  if (!all?.tasks) return '';
  return 'Saved so far: ≈ ' + money(Math.max(0, all.top - all.actual)) + ' over ' + all.tasks + ' task' + (all.tasks === 1 ? '' : 's') + ' (' + money(all.actual) + ' instead of ' + money(all.top) + ' at API prices)';
}

module.exports = { PRICES, TOP, rates, value, record, line, total, money };
