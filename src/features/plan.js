'use strict';
// Per-package model and effort chosen in the plan editor. A pinned model is used when it can take the step right now;
// otherwise normal routing applies (so a full or signed-out account never blocks the package).
module.exports = {
  hooks: {
    route(ctx) {
      const { step, job, pool = [], attempts } = ctx;
      const pkg = step.index != null ? job.workflow?.packages?.[step.index] : null;
      if (!pkg || step.phase !== 'work' || step.custom) return;
      if (pkg.profile && !attempts) { const pin = pool.find(p => p.id === pkg.profile); if (pin) ctx.profile = pin; }
      if (pkg.effort) ctx.profile = { ...ctx.profile, effort: pkg.effort };
    }
  }
};
