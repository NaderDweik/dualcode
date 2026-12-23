'use strict';
// Learn from rejections: when a reviewer sends a package back, the reason is kept for this project. Later build steps
// here get the most recent distinct reasons as "past reviews flagged…", so the same mistake is not made twice.
// Kept in the project store under 'lessons' (12 at most). /memory is still the place for facts you choose to keep.
const KEY = 'lessons', KEEP = 12, SHOW = 5;
const norm = t => String(t).toLowerCase().replace(/[`'"*_]/g, '').replace(/\s+/g, ' ').trim().slice(0, 70);

function gist(review) {
  const t = String(review || '').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  const first = t.split(/(?<=[.!?])\s+(?=[A-Z])/)[0];
  return (first.length > 220 ? first.slice(0, 217) + '…' : first);
}

function stepEnd(ctx) {
  const { step, job, cfg } = ctx;
  if (cfg?.learnFromReviews === false || step?.phase !== 'review') return;
  const p = job?.workflow?.packages?.[step.index];
  if (!p || p.verified !== false || !p.review) return;
  const text = gist(p.review);
  if (text) (job.lessons = job.lessons || []).push({ text, kind: p.kind || '', files: (p.files || []).slice(0, 4) });
}

function taskEnd(ctx) {
  const got = ctx.job?.lessons || [];
  if (!got.length || !ctx.store) return;
  const all = ctx.store.get(KEY, []) || [], seen = new Set(all.map(l => norm(l.text)));
  for (const l of got) if (!seen.has(norm(l.text))) { all.push({ ...l, at: ctx.now || Date.now(), job: ctx.job.id }); seen.add(norm(l.text)); }
  ctx.store.update(KEY, all.slice(-KEEP));
}

function prompt(ctx) {
  const { step, job, cfg, store } = ctx;
  if (cfg?.learnFromReviews === false || step?.phase !== 'work' || !store) return;
  const p = job?.workflow?.packages?.[step.index] || {};
  const list = (store.get(KEY, []) || []).filter(l => l.job !== job?.id);
  if (!list.length) return;
  // The ones about the same kind of work or the same files first, then the newest.
  const near = l => (l.kind && l.kind === p.kind ? 1 : 0) + ((l.files || []).some(f => (p.files || []).includes(f)) ? 2 : 0);
  const pick = list.map((l, i) => ({ l, s: near(l) * 100 + i })).sort((a, b) => b.s - a.s).slice(0, SHOW).map(x => x.l.text);
  ctx.text += '\n\nPast reviews in this project sent work back for these reasons. Avoid repeating them:\n' + pick.map(t => '- ' + t).join('\n');
}

module.exports = { gist, KEY, hooks: { stepEnd, taskEnd, prompt } };
