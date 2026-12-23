'use strict';
// Stop rules: paths no step may edit without you ("stopOn": ["migrations/", "*.lock", ".github/"] in settings).
// The first edit of a protected path stops the task with the reason; Resume allows that path for the rest of the task.
const { matches } = require('../cli/control');
const EDITS = /^(edit|write|multiedit|notebookedit|apply_patch|create|str_replace|replace|patch|file_change)/i;

function event(c) {
  const rules = c.cfg?.stopOn;
  if (c.type !== 'tool' || !Array.isArray(rules) || !rules.length || !EDITS.test(c.data?.name || '')) return;
  const rel = String(c.data.detail || '').replace(c.cwd + '/', '').replace(c.home + '/', '');
  const rule = matches(rel, rules);
  if (!rule) return;
  const job = c.job, ok = job.stopOnAllowed ||= [];
  if (ok.includes(rel)) return;
  ok.push(rel);
  c.log?.({ kind: 'warn', text: 'Stopped: a step is editing ' + rel + ', which your stop rule "' + rule + '" protects. Resume allows it for this task.' });
  c.halt?.(Promise.resolve('stop'));
}
module.exports = { hooks: { event } };
