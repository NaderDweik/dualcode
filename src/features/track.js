'use strict';
// Track record: which model gets which kind of package right first time, kept per project (works in the terminal and
// the editor). The router leans towards the builder that has done well on this kind before and away from one that
// keeps needing repairs; it needs 4 packages of a kind before it counts, and headroom still wins when a plan is low.
const KEY = 'trackRecord', CAP = 400, MIN = 4;

function record({ job, store }) {
  if (!store || job.mode !== 'workflow') return;
  const list = store.get(KEY, []) || [];
  for (const [i, p] of (job.workflow?.packages || []).entries()) {
    if (!p.by || !(p.status === 'done' || p.failures > 0)) continue;
    const id = job.startedAt + '/' + i, at = list.findIndex(r => r.id === id);
    if (at >= 0) list.splice(at, 1);
    list.push({ id, by: p.by, kind: p.kind || 'general', ok: p.status === 'done' && !p.failures });
  }
  if (list.length > CAP) list.splice(0, list.length - CAP);
  try { store.update(KEY, list); } catch {}
}
// profile id → first-try pass rate for this kind, with at least MIN samples.
function rates(list = [], kind = 'general') {
  const by = {};
  for (const r of list) if ((r.kind || 'general') === kind) { const b = by[r.by] ||= { n: 0, ok: 0 }; b.n++; if (r.ok) b.ok++; }
  return Object.fromEntries(Object.entries(by).filter(([, b]) => b.n >= MIN).map(([id, b]) => [id, { rate: b.ok / b.n, n: b.n }]));
}
module.exports = { KEY, MIN, rates, hooks: { taskEnd: record } };
