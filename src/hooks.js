'use strict';
// Engine hook bus. Features add behaviour at named points without editing the engine:
//   route   { step, profile, job, cfg, attempts, ranked, pool, cwd }  may replace ctx.profile (model/effort) before a step runs; ranked = router order;
//                                                pool = every profile able to take the step now, in any role
//                                                (eligible only: [{profile, score, reason}]); set ctx.note to add text to the route line
//   plan    { workflow, job, cfg, cwd }             right after a plan is accepted; may replace ctx.workflow (e.g. merge packages)
//   answer  { cwd, store, job, profile, now }   set ctx.answer for a cached direct reply
//   event   { step, job, cwd, type, data }      tool/command events, drained before step completion
//   forget  { cwd, store }                      clear feature memory with the chat
//   prompt  { step, profile, job, cfg, cwd, home, store, text }    may rewrite ctx.text before it is sent
//   result  { step, profile, job, result, cfg, cwd, stepCwd, signal } may attach result.checkResult before worktree collection
//   taskEnd { job, cwd, files, cost, after, store, now }            once per finished task
//   settled { cwd, job, now }                   after a task run ends for any reason (finished, blocked, waiting for capacity, stopped, failed); the engine is idle again
//   usage   { account, windows, now }           after every account usage update (probe or stream)
//   view    { view, job, cwd, cfg, history }     may add fields to view.ext for the panel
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
