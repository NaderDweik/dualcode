'use strict';
// Engine hook bus. Features add behaviour at named points without editing the engine:
//   request { message, cwd, cfg }             enrich a new launch before the checkpoint, throw to cancel; push to ctx.notices to show a notice in the log
//   route   { step, profile, job, cfg, attempts, ranked, pool, cwd, store }  may replace ctx.profile (model/effort) before a step runs; ranked = router order;
//                                                pool = every profile able to take the step now, in any role
//                                                (eligible only: [{profile, score, reason}]); set ctx.note to add text to the route line
//   plan    { workflow, job, cfg, cwd }             right after a plan is accepted; may replace ctx.workflow (e.g. merge packages)
//   answer  { cwd, store, job, profile, now }   set ctx.answer for a cached direct reply
//   event   { step, job, cwd, home, cfg, store, type, data, log(entry), halt(promise) }  tool/command events, drained before step completion;
//                                                halt(p) aborts the step's CLI and waits for p to resolve 'allow' (continue the step) or 'stop' (stop the task); false if already halted
//   forget  { cwd, store }                      clear feature memory with the chat
//   land    { step, job, cwd, cfg, when }       around merging an isolated package into the folder (when = 'before' | 'after')
//   stepEnd { step, profile, job, cwd, cfg, isolated, result } after a workflow step was accepted, before the next one starts
//   gate    { steps, job, cwd, cfg, hold }      before the final pass; set ctx.hold = 'reason' to pause the task (resume when ready)
//   goal    { cwd, text, message }  (message may carry onAccepted(), run once the launch is accepted, and duel)                     a new task's text; may replace ctx.text (e.g. expand @ mentions). The log keeps the original
//   prompt  { step, profile, job, cfg, cwd, home, store, text, base }    may rewrite ctx.text before it is sent (base = the engine's own text, as it was before any hook)
//   result  { step, profile, job, result, cfg, cwd, stepCwd, signal } may attach result.checkResult before worktree collection
//   taskEnd { job, cwd, files, cost, after, store, now, report }  once per finished task; add fields to the final log entry via report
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
