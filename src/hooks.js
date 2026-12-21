'use strict';
// Engine hook bus. Features add behaviour at named points without editing the engine:
//   route   { step, profile, job, cfg, attempts, cwd }          may replace ctx.profile (model/effort) before a step runs
//   prompt  { step, profile, job, cfg, text }    may rewrite ctx.text before it is sent
//   result  { step, profile, job, result }       sees every finished step
//   taskEnd { job, cwd, files, cost }            once per finished task
//   usage   { account, windows, now }           after every account usage update (probe or stream)
//   view    { view, job, cwd }                   may add fields to view.ext for the panel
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
