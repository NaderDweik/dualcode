'use strict';
// Loop breaker: a step that runs the same command and gets the same failure three times is going round in circles.
// The step restarts once with a note that names the command and the error and asks for a different approach. If it
// loops again, the normal review and failover take over (another model rebuilds the package).
const LIMIT = 3;
const seen = new Map(); // step id → { cmds: Map(command id → text), fails: Map(key → count), broke: Set(key) }
const tail = s => String(s || '').replace(/\s+/g, ' ').replace(/\d+(\.\d+)?m?s\b/g, '').trim().slice(-300);

function event(c) {
  if (c.cfg?.loopBreak === false || !c.step?.id) return;
  const s = seen.get(c.step.id) || { cmds: new Map(), fails: new Map(), broke: new Set() };
  seen.set(c.step.id, s);
  if (seen.size > 50) seen.delete(seen.keys().next().value);
  if (c.type === 'command') { s.cmds.set(c.data?.id, String(c.data?.command || '').trim()); return; }
  if (c.type !== 'command-update') return;
  const d = c.data || {}, cmd = s.cmds.get(d.id);
  if (!cmd || d.status === 'running' || !(Number(d.exitCode) > 0)) return;
  const key = cmd + '\n' + tail(d.output);
  const n = (s.fails.get(key) || 0) + 1;
  s.fails.set(key, n);
  if (n < LIMIT || s.broke.has(key)) return;
  s.broke.add(key);
  const job = c.job, index = Number.isInteger(c.step.index) ? c.step.index : null;
  const err = tail(d.output).slice(-200);
  const text = 'You ran `' + cmd.slice(0, 200) + '` ' + n + ' times and it failed the same way each time' + (err ? ' (' + err + ')' : '') +
    '. Stop repeating it. Read the error, find the cause, and change the approach (or report it as blocked if it cannot work here).';
  if (job) job.notes = (job.notes || []).filter(x => !x.done).concat({ text, index, at: Date.now(), auto: true }).slice(-20);
  c.log?.({ kind: 'warn', text: 'Loop: `' + cmd.slice(0, 80) + '` failed the same way ' + n + ' times. Restarting the step with a note to change approach.' });
  c.halt?.(Promise.resolve('allow'));
}

module.exports = { LIMIT, hooks: { event }, _seen: seen };
