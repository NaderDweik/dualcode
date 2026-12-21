'use strict';
// Engine hook bus. Features add behaviour at named points without editing the engine:
//   route   { step, profile, job, cfg, attempts, ranked }  may replace ctx.profile (model/effort) before a step runs; ranked = router order
//                                                (eligible only: [{profile, score, reason}]); set ctx.note to add text to the route line
//   plan    { workflow, job, cfg }               right after a plan is accepted; may replace ctx.workflow (e.g. merge packages)
//   prompt  { step, profile, job, cfg, text }    may rewrite ctx.text before it is sent
//   result  { step, profile, job, result }       sees every finished step
//   taskEnd { job, cwd, files, cost }            once per finished task
//   view    { view, job, cwd, cfg, history }                   may add fields to view.ext for the panel
function createHooks() {
  const map = {};
  return {
    on(point, fn) { (map[point] = map[point] || []).push(fn); },
    has: point => !!map[point]?.length,
    async run(point, ctx) {
      for (const fn of map[point] || []) { try { await fn(ctx); } catch (e) { ctx.errors = (ctx.errors || []).concat(String(e.message || e)); } }
      return ctx;
    },
    runSync(point, ctx) {
      for (const fn of map[point] || []) { try { fn(ctx); } catch (e) { ctx.errors = (ctx.errors || []).concat(String(e.message || e)); } }
      return ctx;
    }
  };
}
module.exports = { createHooks };
