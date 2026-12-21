'use strict';
// Best of two: the composer chip arms it for the next task; the plan hook then marks its code packages (and the dial "max" honours
// the lead's own picks for hard packages). The build itself lives in src/duel.js; this file only decides which packages duel and
// feeds the panel.
let E = null;
const flagKey = cwd => 'duel:v1:' + cwd;

async function plan(ctx) {
  const { workflow: w, job, cfg, cwd } = ctx;
  if (!w?.packages) return;
  // The chip applies to one task: the first accepted plan takes it, and it stays on the job from then on.
  if (!job.duel && E && cwd && E.store.get(flagKey(cwd), false)) { job.duel = true; await E.store.update(flagKey(cwd), false); }
  for (const p of w.packages) {
    if (job.duel) { if (p.kind === 'code' || p.kind === 'visual') p.duel = true; }
    else if (p.duel && !(cfg.eco === 'max' && p.complexity === 'hard')) delete p.duel; // a lead's pick counts only at "max", for hard packages
  }
}

function view(ctx) {
  const { view: v, job, cwd } = ctx;
  const armed = !!(E && cwd && E.store.get(flagKey(cwd), false));
  const packages = {};
  for (const [i, p] of (job?.workflow?.packages || []).entries()) if (p.duel || p.duelInfo || p.duelResult) packages[i] = { on: !!p.duel, info: p.duelInfo || null, result: p.duelResult || null };
  v.ext.duel = { armed, packages };
}

module.exports = {
  hooks: { plan, view },
  messages: {
    'duel:set': async (m, ctx) => {
      const cwd = ctx.root();
      if (cwd) await ctx.engine.store.update(flagKey(cwd), !!m.value);
      ctx.pushState();
    }
  },
  activate(ctx) { E = ctx.engine; },
  flagKey
};
