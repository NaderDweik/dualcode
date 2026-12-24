'use strict';
// Before a team task: a sign-in check for every account on the team, and a pace check on each plan's windows.
// A window used faster than time passes ("78% used, 2 days of 7 left") runs out before it resets; the notice says so
// once per window per day, with the way to stretch it (/eco). Forecasts are shared with /usage.
const SPAN = { '5 hours': 5 * 3600e3, '7 days': 7 * 864e5, monthly: 30 * 864e5 };
const spanMs = w => SPAN[w?.span] || (/session/i.test(w?.label || '') ? SPAN['5 hours'] : /week/i.test(w?.label || '') ? SPAN['7 days'] : 0);

// → { used, left (ms to reset), elapsed (0–1), ahead (used share minus time share), fullIn (ms at this pace, or null) }
function forecast(w, now = Date.now()) {
  const len = spanMs(w), reset = Date.parse(w?.resetsAt || '') || Number(w?.resetsAt) || 0;
  if (!len || !reset || !Number.isFinite(w?.usedPercent)) return null;
  const left = Math.max(0, reset - now), elapsed = Math.min(1, Math.max(0, 1 - left / len)), used = w.usedPercent / 100;
  const rate = elapsed > 0.02 ? used / (elapsed * len) : 0; // share per ms so far
  const fullIn = rate > 0 && used < 1 ? (1 - used) / rate : null;
  return { used, left, elapsed, ahead: used - elapsed, fullIn: fullIn !== null && fullIn < left ? fullIn : null };
}
const human = ms => (ms >= 864e5 ? Math.round(ms / 864e5) + ' day' + (Math.round(ms / 864e5) === 1 ? '' : 's') : ms >= 3600e3 ? Math.round(ms / 3600e3) + 'h' : Math.max(1, Math.round(ms / 60e3)) + ' min');
function forecastText(w, now) {
  const f = forecast(w, now);
  if (!f) return '';
  if (f.fullIn !== null) return 'at this pace it fills up in ' + human(f.fullIn) + ' (' + human(f.left - f.fullIn) + ' before the reset)';
  return f.ahead < -0.1 ? 'on pace, with room' : 'on pace';
}

const seen = new Map();
function request(ctx) {
  const { message, cfg, global } = ctx;
  if (message?.type !== 'run' || message.mode === 'direct' || !global) return;
  const snaps = global.get('accounts:v2', {}) || {}, notes = ctx.notices ||= [];
  const team = new Set(Object.values(cfg.chains || {}).flat());
  const used = (cfg.profiles || []).filter(p => p.enabled && team.has(p.id));
  // Signed-out accounts: said once a day (not on every task), by account name ("Codex 2"), with where to fix it.
  const out = [...new Set(used.filter(p => snaps[p.account]?.connected === false).map(p => String(p.label || p.id).replace(/^(.*?)\s*·\s*(\d+)$/, (_, a, n) => a.replace(/\s+(Opus|Sonnet|Haiku|Fable)$/, '') + ' ' + n)))];
  const outKey = 'out/' + out.join(',') + '/' + new Date().toISOString().slice(0, 10);
  // Remembered across sessions too: the welcome screen already says it each time DualCode opens.
  const said = seen.has(outKey) || global.get('pacing:signedOutSaid', '') === outKey;
  if (out.length && !said) { seen.set(outKey, 1); Promise.resolve(global.update?.('pacing:signedOutSaid', outKey)).catch(() => {}); notes.push((out.length > 2 ? out.slice(0, -1).join(', ') + ' and ' + out.at(-1) : out.join(' and ')) + (out.length > 1 ? ' are' : ' is') + ' signed out; the other accounts take their steps. /accounts signs in or removes them.'); }
  if (cfg.pacing === false || cfg.eco === 'eco') return;
  const day = new Date().toISOString().slice(0, 10);
  for (const acct of new Set(used.map(p => p.account))) {
    for (const w of snaps[acct]?.windows || []) {
      const f = forecast(w);
      if (!f || f.fullIn === null || f.ahead < 0.2 || f.used < 0.5) continue;
      const k = acct + '/' + w.label + '/' + day;
      if (seen.has(k)) continue;
      seen.set(k, true);
      const name = used.find(p => p.account === acct)?.label || acct;
      notes.push(name + ' · ' + w.label + ': ' + Math.round(f.used * 100) + '% used, ' + human(f.left) + ' left, ' + forecastText(w) + '. /eco stretches it.');
    }
  }
}
module.exports = { spanMs, forecast, forecastText, hooks: { request } };
