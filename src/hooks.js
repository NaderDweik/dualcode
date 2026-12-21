'use strict';
// Engine hook bus. Features add behaviour at named points without editing the engine:
//   request { message, cwd, cfg }             enrich a new launch before the checkpoint, throw to cancel
//   route   { step, profile, job, cfg }          may replace ctx.profile (model/effort) before a step runs
//   answer  { cwd, store, job, profile, now }   set ctx.answer for a cached direct reply
//   event   { step, job, cwd, type, data }      tool/command events, drained before step completion
//   forget  { cwd, store }                      clear feature memory with the chat
//   prompt  { step, profile, job, cfg, cwd, home, store, text }    may rewrite ctx.text before it is sent
//   result  { step, profile, job, result }       sees every finished step
//   taskEnd { job, cwd, files, cost, after, store, now, report }  add fields to the final log entry via report
//   view    { view, job, cwd, cfg }                   may add fields to view.ext for the panel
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
