'use strict';
// Fast path for small tasks: a one-line fix or a small addition skips the lead's plan and final pass. The task becomes one
// package straight away, built by a light model and checked by a reviewer from another provider when there is one.
// A 1-character fix went from about 360k tokens (plan, build, review, final) to about 60k. Anything that sounds bigger,
// a task with a pasted block, more than two files, a plan the user wants to see, a best-of-two run or the "max" dial
// gets the full team as before.
const { createWorkflow, advance } = require('../workflow');

const BIG = /\b(refactor\w*|migrat\w*|redesign\w*|rewrit\w*|architect\w*|implement\w*|from scratch|scaffold\w*|across|every|entire|whole|all (?:the )?(?:files|pages|tests|modules)|codebase|end[- ]to[- ]end|feature|integrat\w*|set ?up|dashboard|authenticat\w*|login|database|schema|deploy\w*|release|upgrade|port (?:it|this|the)|convert (?:the|this) (?:project|app|repo)|new (?:app|project|site|service|page|screen|api|endpoint))\b/i;
const SMALL = /\b(fix\w*|typo\w*|renam\w*|bump\w*|chang\w*|updat\w*|tweak\w*|adjust\w*|replac\w*|remov\w*|delet\w*|correct\w*|wrong|bug\w*|off[- ]by[- ]one|spelling|comment\w*|log(?:ging)?|add (?:a |an |the )?(?:test|tests|comment|log|line|flag|option|check|type|types|guard|null check|default|docstring|jsdoc)|add (?:a |an |one )?(?:small |simple |tiny )?(?:[\w.]+(?:\(\))? )?(?:method|function|helper|getter|setter|alias|constant|field|param(?:eter)?|argument))\b/i;
const FILE = /(?:^|\s)@\S+|\b[\w./-]+\.[a-z0-9]{1,6}\b/gi;

// → '' when the task can take the fast path, else the reason it cannot (shown nowhere; handy in tests).
function why(goal, { cfg = {}, message = {} } = {}) {
  const t = String(goal || '').trim();
  if (cfg.fastPath === false) return 'off';
  if (message.mode === 'direct' || message.workflow || message.type !== 'run') return 'not a new task';
  // A race of a small change races the build, not the plan: it takes the fast path too, with the one package raced.
  if (message.team || cfg.approvePlan || message.approve) return 'full team asked for';
  if (cfg.eco === 'max') return 'max dial';
  if (!t || t.length > 280 || /```/.test(t) || t.split('\n').length > 3) return 'too long';
  if (BIG.test(t)) return 'sounds big';
  if (!SMALL.test(t)) return 'no small-change words';
  if (new Set((t.match(FILE) || []).map(s => s.trim())).size > 2) return 'more than two files';
  return '';
}

// A workflow that starts at the build step: the plan is the task itself, one package, reviewed like any other.
function fastWorkflow(goal, { cfg = {}, duel = false } = {}) {
  const roles = { build: (cfg.customRoles || []).filter(r => r.kind === 'build'), check: (cfg.customRoles || []).filter(r => r.kind === 'check') };
  const base = createWorkflow(goal, { roles });
  const plan = {
    summary: 'A small change: one package, no separate plan.',
    packages: [{ goal: String(goal).trim().slice(0, 400), files: 'Whatever the task names; find them with a search.', exclude: 'Nothing else. No reformatting, no new dependencies.',
      check: 'The change does exactly what the task asks and nothing more; tests that cover it pass (add one if the task asks for it).',
      kind: 'code', complexity: 'routine', difficulty: 'easy', risk: 'low', ...(duel ? { duel: true } : {}) }]
  };
  const s = advance(base, JSON.stringify(plan), { id: 'plan', phase: 'plan' });
  s.fast = true;
  return s;
}

module.exports = {
  why, fastWorkflow, BIG, SMALL,
  hooks: {
    request(ctx) {
      const m = ctx.message || {};
      if (why(m.prompt, { cfg: ctx.cfg, message: m })) return;
      m.workflow = fastWorkflow(m.prompt, { cfg: ctx.cfg, duel: !!m.duel });
      (ctx.notices = ctx.notices || []).push(m.duel ? 'Small change: the two models race the build straight away, no separate plan.' : 'Small change: straight to build and review, no separate plan. Use /team for the full plan.');
    }
  }
};
