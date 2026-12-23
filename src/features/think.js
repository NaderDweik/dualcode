'use strict';
// "think hard", "think harder", "ultrathink" in a message raise the reasoning effort for that message, the way
// Claude Code reads them; "think quickly" / "no need to think" lower it. Applies to every step of that task or
// answer and wins over the eco dial, snapped to what each model supports.
const { nearest } = require('./eco');

const LEVELS = [
  [/\bultra\s?think\b|\bthink (?:as hard as (?:you )?can|really really hard|super hard)\b/i, 'max'],
  [/\bthink (?:really |very )?harder\b|\bmegathink\b|\bthink (?:very |really )hard\b/i, 'xhigh'],
  [/\bthink (?:hard|deeply|carefully|it through)\b/i, 'high'],
  [/\b(?:no need to think|don'?t overthink|think quickly)\b/i, 'low']
];

function wanted(text) {
  const s = String(text || '').slice(0, 4000);
  for (const [re, level] of LEVELS) if (re.test(s)) return level;
  return '';
}

function route(ctx) {
  const want = wanted(ctx.job?.goal);
  if (!want || !ctx.profile) return;
  const effort = nearest(ctx.profile, want);
  if (!effort || effort === ctx.profile.effort) return;
  ctx.profile = { ...ctx.profile, effort };
  ctx.note = (ctx.note ? ctx.note + ' · ' : '') + effort + ' effort (you asked it to think' + (want === 'low' ? ' less' : ' harder') + ')';
}

module.exports = { hooks: { route }, wanted };
