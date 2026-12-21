'use strict';
// Best of two: the composer chip arms it for the next task; the plan hook then marks its code packages (and the dial "max" honours
// the lead's own picks for hard packages). The build itself lives in src/duel.js; this file only decides which packages duel and
// feeds the panel.
let E = null;
const flagKey = cwd => 'duel:v1:' + cwd;

// The chip applies to the next task the user launches from the composer: it moves onto the launch message (and from there onto the job),
// so direct mode, a blocked plan or a queued item never leaves it armed for, or takes it from, another task.
async function goal({ cwd, message }) {
  if (!message || message.type !== 'run' || message.queued || !E || !cwd || !E.store.get(flagKey(cwd), false)) return;
  await E.store.update(flagKey(cwd), false);
  if (message.mode !== 'direct') message.duel = true;
}

async function plan(ctx) {
  const { workflow: w, job, cfg } = ctx;
  if (!w?.packages) return;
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
  hooks: { goal, plan, view },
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
