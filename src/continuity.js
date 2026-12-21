'use strict';

// Continuity: what lets work survive limits, model switches, crashes and context resets.
//  - the checkpoint (job) is saved before and after every step;
//  - each step gets a bounded handoff packet instead of a transcript, so any model can pick up the work;
//  - native CLI sessions are reused while they are cheap and rolled over before they get expensive;
//  - a readable PROGRESS.md mirrors the checkpoint so people and other tools see the same state.

const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const CONTEXT_WINDOW = { claude: 200000, codex: 272000, gemini: 1000000, stdio: 0 };

function clip(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

// Bounded JSON for a workflow step. Shrinks in stages until it fits the character budget.
function workflowPacket(job, step, budget = 9000) {
  const w = job.workflow;
  const current = step.index != null && (step.phase === 'work' || step.phase === 'review') ? w.packages[step.index] : null;
  const relevant = w.packages.map((p, i) => ({ p, i })).filter(({ p, i }) => p.status === 'done' && (!current || current.dependencies.includes(i)));
  const base = {
    goal: clip(w.goal, 4000),
    summary: w.summary || undefined,
    revisionRequests: step.phase === 'plan' && w.revisions?.length ? w.revisions : undefined,
    decisions: w.decisions.slice(-8),
    deferred: w.deferred.length ? w.deferred.slice(-8) : undefined,
    changedFiles: (job.changes || []).slice(0, 40),
    current: current ? { index: step.index, goal: current.goal, files: current.files, exclude: current.exclude, check: current.check,
      kind: current.kind, scope: current.scope || undefined, attempt: current.failures + 1,
      lastReport: current.report || undefined, reviewerFindings: current.status === 'work' && current.review ? current.review : undefined } : undefined,
    plan: step.phase === 'final' || step.phase === 'plan' ? undefined : w.packages.map((p, i) => ({ i, goal: clip(p.goal, 120), status: p.status })),
    assumptions: step.phase === 'final' ? w.assumptions : undefined,
    completed: relevant.map(({ p, i }) => ({ index: i, goal: p.goal, report: p.report, evidence: p.review })),
    handoff: job.context ? clip(job.context, 2000) : undefined
  };
  if (step.phase === 'final') base.completed = w.packages.map((p, i) => ({ index: i, goal: p.goal, report: p.report, evidence: p.review, by: p.by }));
  const stages = [
    b => b,
    b => ({ ...b, completed: b.completed.map(c => ({ ...c, report: clip(c.report, 300), evidence: clip(c.evidence, 300) })) }),
    b => ({ ...b, plan: undefined, handoff: b.handoff ? clip(b.handoff, 600) : undefined, changedFiles: b.changedFiles.slice(0, 15) }),
    b => ({ ...b, completed: b.completed.map(c => ({ index: c.index, goal: clip(c.goal, 120), evidence: clip(c.evidence, 160) })), decisions: b.decisions.slice(-4) }),
    b => ({ ...b, goal: clip(b.goal, 1500), completed: b.completed.slice(-4) })
  ];
  let out = base, json = '';
  for (const stage of stages) {
    out = stage(out);
    json = JSON.stringify(out);
    if (json.length <= budget) return json;
  }
  return json.slice(0, budget);
}

// Plain-text handoff carried between direct chats and into the next workflow.
function directHandoff(prior, goal, outcome, budget = 6000) {
  const parts = [clip(prior, Math.floor(budget * 0.4)), 'Goal: ' + clip(goal, 1500), 'Outcome: ' + clip(outcome, Math.floor(budget * 0.45))];
  return parts.filter(s => s && s.trim() !== 'Goal:' && s.trim() !== 'Outcome:').join('\n').slice(-budget);
}

function contextLimit(profile, rolloverTokens = 0) {
  if (rolloverTokens > 0) return rolloverTokens;
  const window = profile.contextWindow || CONTEXT_WINDOW[profile.cli] || 0;
  return window ? Math.round(window * 0.6) : 0;
}

// Start a fresh native session (seeded with the handoff) once the old one costs more than it saves.
function shouldRollover(native, profile, rolloverTokens = 0) {
  if (!native?.id || native.profile !== profile.id) return false;
  const limit = contextLimit(profile, rolloverTokens);
  return !!limit && (native.contextTokens || 0) >= limit;
}

function changedFiles(cwd, timeout = 4000) {
  return new Promise(resolve => cp.execFile('git', ['status', '--porcelain', '--untracked-files=normal'], { cwd, timeout, maxBuffer: 1 << 18 },
    (err, out) => resolve(err ? [] : String(out).split('\n').filter(Boolean).slice(0, 60).map(l => l.trim()))));
}

// Working-tree snapshot: path -> {s: added|modified|deleted, h: sha1 of bytes | 'deleted'}. null outside git. Never throws.
// git runs from the repo root; porcelain paths are repo-relative. Resolve to cwd: keep only paths under cwd's prefix, strip it.
function gitOut(args, cwd, timeout, maxBuffer) {
  return new Promise(resolve => cp.execFile('git', args, { cwd, timeout, maxBuffer }, (err, out) => resolve(err ? null : String(out))));
}

async function snapshotTree(cwd, timeout = 8000, cap = 2000) {
  try {
    const top = await gitOut(['rev-parse', '--show-prefix'], cwd, timeout, 1 << 16);
    if (top === null) return null;
    const prefix = top.replace(/\r?\n$/, '');
    const out = await gitOut(['status', '--porcelain=v1', '-z', '--untracked-files=all'], cwd, timeout, 1 << 24);
    if (out === null) return null;
    const parts = out.split('\0'), found = [];
    const add = (p, status) => { if (p.startsWith(prefix)) found.push([p.slice(prefix.length), status]); };
    for (let i = 0; i < parts.length && found.length < cap; i++) {
      const l = parts[i];
      if (l.length < 4) continue;
      const xy = l.slice(0, 2), file = l.slice(3);
      // -z rename/copy: "XY new\0old\0" -- the old path is its own field and must be consumed even when it is filtered out
      if (/[RC]/.test(xy)) { add(file, 'added'); const old = parts[++i]; if (old && xy[0] === 'R') add(old, 'deleted'); continue; }
      add(file, xy === '??' || /A/.test(xy) ? 'added' : /D/.test(xy) ? 'deleted' : 'modified');
    }
    const snap = {};
    for (const [file, status] of found) snap[file] = { s: status, h: await fileHash(path.join(cwd, file)) };
    return snap;
  } catch { return null; }
}

async function fileHash(file) {
  try {
    const st = await fs.promises.stat(file);
    if (!st.isFile()) return 'dir';
    if (st.size > 32 << 20) return 'big:' + st.size + ':' + Math.round(st.mtimeMs);
    return crypto.createHash('sha1').update(await fs.promises.readFile(file)).digest('hex').slice(0, 16);
  } catch (e) { return e.code === 'ENOENT' ? 'deleted' : 'unreadable'; }
}

// Files this task changed: dirty now with a different hash than at the start (or new), plus files that were dirty and became clean.
function diffSnapshots(before, after, cap = 200) {
  if (!before || !after) return [];
  const out = [];
  for (const [file, now] of Object.entries(after)) {
    if (before[file]?.h === now.h) continue;
    out.push({ path: file, status: now.h === 'deleted' ? 'deleted' : now.s });
  }
  for (const file of Object.keys(before)) if (!after[file]) out.push({ path: file, status: 'modified' });
  return out.sort((a, b) => a.path.localeCompare(b.path)).slice(0, cap);
}

function renderProgress(job, now = new Date()) {
  const w = job.workflow;
  const lines = ['# DualCode progress', '', '_Maintained by DualCode. Any model or person can continue from this file._', '',
    '**Goal:** ' + clip(job.goal, 1200).replace(/\n+/g, ' '), '',
    '**Status:** ' + describe(job), '**Updated:** ' + now.toISOString(), ''];
  if (w) {
    if (w.summary) lines.push('## Approach', '', w.summary, '');
    if (w.packages.length) {
      lines.push('## Work packages', '', '| # | Package | Status | By |', '|---|---|---|---|');
      w.packages.forEach((p, i) => lines.push('| ' + (i + 1) + ' | ' + clip(p.goal, 140).replace(/\|/g, '/') + ' | ' + label(p) + ' | ' + (p.by || '') + ' |'));
      lines.push('');
      w.packages.forEach((p, i) => {
        lines.push('### ' + (i + 1) + '. ' + clip(p.goal, 160), '', '- Done-check: ' + p.check);
        if (p.report) lines.push('- Report: ' + p.report.replace(/\n+/g, ' '));
        if (p.review) lines.push('- Review: ' + p.review.replace(/\n+/g, ' '));
        lines.push('');
      });
    }
    for (const [title, items] of [['Decisions', w.decisions], ['Assumptions', w.assumptions], ['Risks', w.risks], ['Left for you', w.deferred]]) {
      if (items?.length) lines.push('## ' + title, '', ...items.map(i => '- ' + i), '');
    }
    if (w.result) lines.push('## ' + (w.phase === 'done' ? 'Final report' : 'Latest report'), '', w.result, '');
    if (w.firstLook) lines.push('**Look at first:** ' + w.firstLook, '');
  } else if (job.result) lines.push('## Latest answer', '', clip(job.result, 4000), '');
  if (job.next) lines.push('**Next action:** ' + job.next, '');
  return lines.join('\n');
}

function label(p) { return p.status === 'done' ? 'Verified' : p.status === 'review' ? 'In review' : p.failures ? 'Rework ' + p.failures : 'To do'; }

function describe(job) {
  if (!job) return '';
  if (job.reason) return job.reason;
  if (!job.workflow) return job.finished ? 'Answered' : 'In progress';
  const w = job.workflow;
  const names = { plan: 'Planning', work: 'Building', review: 'Reviewing', final: 'Final pass', approve: 'Plan ready for your approval', done: 'Done', blocked: 'Blocked' };
  const done = w.packages.filter(p => p.status === 'done').length;
  if (w.phase === 'approve') return names.approve + ' · ' + w.packages.length + ' package' + (w.packages.length === 1 ? '' : 's');
  return (names[w.phase] || w.phase) + (w.packages.length ? ' · ' + done + ' of ' + w.packages.length + ' packages verified' : '');
}

async function writeProgress(root, rel, job) {
  if (!root || !rel) return false;
  const target = path.resolve(root, rel);
  if (!target.startsWith(path.resolve(root) + path.sep)) return false; // stay inside the workspace
  try {
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    const tmp = target + '.tmp-' + process.pid;
    await fs.promises.writeFile(tmp, renderProgress(job));
    await fs.promises.rename(tmp, target);
    return true;
  } catch { return false; }
}

async function readProjectRules(root) {
  if (!root) return '';
  try { return (await fs.promises.readFile(path.join(root, '.dualcode', 'RULES.md'), 'utf8')).slice(0, 6000); } catch { return ''; }
}

module.exports = { workflowPacket, directHandoff, shouldRollover, contextLimit, changedFiles, snapshotTree, diffSnapshots, renderProgress, describe, writeProgress, readProjectRules, CONTEXT_WINDOW };
