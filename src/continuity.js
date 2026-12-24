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

const CONTEXT_WINDOW = { claude: 200000, codex: 272000, gemini: 1000000, antigravity: 1000000, stdio: 0 };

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

function contextLimit(profile, rolloverTokens = 0, eco = 'balanced') {
  if (rolloverTokens > 0) return rolloverTokens;
  const window = profile.contextWindow || CONTEXT_WINDOW[profile.cli] || 0;
  return window ? Math.round(window * (eco === 'eco' ? 0.55 : eco === 'max' ? 0.75 : 0.65)) : 0;
}

// Start a fresh native session (seeded with the handoff) once the old one costs more than it saves.
function shouldRollover(native, profile, rolloverTokens = 0, eco) {
  if (!native?.id || native.profile !== profile.id) return false;
  const limit = contextLimit(profile, rolloverTokens, eco);
  return !!limit && (native.contextTokens || 0) >= limit;
}

function changedFiles(cwd, timeout = 4000) {
  return new Promise(resolve => cp.execFile('git', ['status', '--porcelain', '--untracked-files=normal', '--', '.', ':(exclude).dualcode'], { cwd, timeout, maxBuffer: 1 << 18 },
    (err, out) => resolve(err ? [] : String(out).split('\n').filter(Boolean).slice(0, 60).map(l => l.trim()))));
}

// Working-tree snapshot: {head, files: {path: {s: added|modified|deleted, h: compare key, b: blob id | 'deleted' | null}}, clean: {path: blob|'deleted'}}.
// head = HEAD commit (null on an empty repo). b keeps the content in git's object store so a task can be undone; null = too big / not a plain file.
// null outside git. Never throws. git runs from the repo root; porcelain paths are repo-relative: keep only paths under cwd's prefix, strip it.
const BIG = 32 << 20;

function gitOut(args, cwd, timeout, maxBuffer) {
  return new Promise(resolve => cp.execFile('git', args, { cwd, timeout, maxBuffer }, (err, out) => resolve(err ? null : String(out))));
}
function gitBuf(args, cwd, timeout = 15000) {
  return new Promise(resolve => cp.execFile('git', args, { cwd, timeout, maxBuffer: 1 << 28, encoding: 'buffer' }, (err, out) => resolve(err ? null : out)));
}
function gitIn(args, input, cwd, timeout) {
  return new Promise(resolve => {
    try {
      const c = cp.execFile('git', args, { cwd, timeout, maxBuffer: 1 << 24 }, (err, out) => resolve(err ? null : String(out)));
      c.stdin.on('error', () => {});
      c.stdin.end(input);
    } catch { resolve(null); }
  });
}

// Blob ids for files that exist (one batched call). -w stores the bytes; path -> blob | 'deleted' | null (not restorable).
async function blobsFor(cwd, files, timeout, write) {
  const out = {}, todo = [];
  for (const f of files) {
    try {
      const st = await fs.promises.lstat(path.join(cwd, f));
      if (st.isFile() && st.size <= BIG && !/[\r\n]/.test(f)) todo.push(f); else out[f] = null;
    } catch (e) { out[f] = e.code === 'ENOENT' ? 'deleted' : null; }
  }
  if (todo.length) {
    const res = await gitIn(['hash-object', '--no-filters', ...(write ? ['-w'] : []), '--stdin-paths'], todo.join('\n') + '\n', cwd, Math.max(timeout, 15000));
    const ids = res ? res.split('\n').filter(Boolean) : [];
    todo.forEach((f, i) => { out[f] = ids.length === todo.length && /^[0-9a-f]{40,64}$/.test(ids[i]) ? ids[i] : null; });
  }
  return out;
}

async function snapshotTree(cwd, timeout = 8000, cap = 2000, extra = [], write = true) {
  // Also accept the engine's call shape snapshot(cwd, { extra }) so a direct wiring cannot silently report no changes.
  if (timeout && typeof timeout === 'object') ({ timeout = 8000, cap = 2000, extra = [], write = true } = timeout);
  try {
    const top = await gitOut(['rev-parse', '--show-prefix'], cwd, timeout, 1 << 16);
    if (top === null) return null;
    const prefix = top.replace(/\r?\n$/, '');
    const out = await gitOut(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.', ':(exclude).dualcode'], cwd, timeout, 1 << 24);
    if (out === null) return null;
    const head = (await gitOut(['rev-parse', '--verify', 'HEAD'], cwd, timeout, 1 << 16))?.trim() || null;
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
    const blobs = await blobsFor(cwd, found.map(f => f[0]), timeout, write);
    const files = {};
    for (const [file, status] of found) files[file] = { s: status, h: blobs[file] || await fileHash(path.join(cwd, file)), b: blobs[file] ?? null };
    const clean = extra.filter(f => !files[f]);
    return { head, files, clean: clean.length ? await blobsFor(cwd, clean, timeout, false) : {} };
  } catch { return null; }
}

async function fileHash(file) {
  try {
    const st = await fs.promises.stat(file);
    if (!st.isFile()) return 'dir';
    if (st.size > BIG) return 'big:' + st.size + ':' + Math.round(st.mtimeMs);
    return crypto.createHash('sha1').update(await fs.promises.readFile(file)).digest('hex').slice(0, 16);
  } catch (e) { return e.code === 'ENOENT' ? 'deleted' : 'unreadable'; }
}

// DualCode's own files, except RULES.md: /init and # write it for the project, so it counts as a change (and /undo restores it).
const internal = file => /^\.dualcode[\\/]/.test(file) && !/^\.dualcode[\\/]RULES\.md$/i.test(file);

// Files this task changed: dirty now with a different hash than at the start (or new), plus files that were dirty and became clean.
function diffSnapshots(before, after, cap = 200) {
  if (!before || !after) return [];
  const out = [];
  for (const [file, now] of Object.entries(after.files)) {
    if (internal(file) || before.files[file]?.h === now.h) continue;
    out.push({ path: file, status: now.h === 'deleted' ? 'deleted' : now.s });
  }
  for (const file of Object.keys(before.files)) if (!internal(file) && !after.files[file]) out.push({ path: file, status: 'modified' });
  return out.sort((a, b) => a.path.localeCompare(b.path)).slice(0, cap);
}

// What it takes to undo the task: per changed file the blob before and after. Files without stored bytes are left out (not restorable).
function undoRecord(before, after, files) {
  const list = [];
  for (const f of files) {
    if (internal(f.path)) continue;
    const was = before.files[f.path], now = after.files[f.path];
    const b = was ? was.b : null, a = now ? now.b : after.clean?.[f.path];
    if (was && !b || !a) continue;
    list.push({ path: f.path, status: f.status, before: b, after: a });
  }
  return list.length ? { head: before.head, files: list } : null;
}

const inside = (cwd, rel) => typeof rel === 'string' && rel && !path.isAbsolute(rel) && !rel.split(/[\\/]/).includes('..') && path.resolve(cwd, rel).startsWith(path.resolve(cwd) + path.sep);

// Put each file back as it was before the task. Skips files edited since (current blob != after). Never throws:
// returns [{path, outcome: 'restored' | 'skipped' | 'failed'}].
async function undoFiles(cwd, undo, timeout = 15000) {
  const res = [];
  const files = (undo?.files || []).filter(f => !internal(f.path));
  const paths = files.filter(f => inside(cwd, f.path));
  const now = await blobsFor(cwd, paths.map(f => f.path), timeout, false);
  for (const f of files) {
    const r = { path: f.path, outcome: 'failed' };
    res.push(r);
    try {
      if (!inside(cwd, f.path)) continue;
      if (now[f.path] !== f.after) { r.outcome = 'skipped'; continue; }
      const file = path.resolve(cwd, f.path);
      let bytes = null;
      if (f.before && f.before !== 'deleted') { bytes = await gitBuf(['cat-file', 'blob', f.before], cwd, timeout); if (!bytes) continue; }
      else if (f.before === null && undo.head && await gitOut(['cat-file', '-e', undo.head + ':' + (await repoPath(cwd, f.path))], cwd, timeout, 1 << 16) !== null) {
        bytes = await gitBuf(['show', undo.head + ':' + (await repoPath(cwd, f.path))], cwd, timeout);
        if (!bytes) continue;
      }
      if (bytes) { await fs.promises.mkdir(path.dirname(file), { recursive: true }); await fs.promises.writeFile(file, bytes); }
      else await fs.promises.rm(file, { force: true });
      r.outcome = 'restored';
    } catch { /* stays failed */ }
  }
  return res;
}

const prefixes = new Map();
async function repoPath(cwd, rel) {
  if (!prefixes.has(cwd)) prefixes.set(cwd, ((await gitOut(['rev-parse', '--show-prefix'], cwd, 8000, 1 << 16)) || '').replace(/\r?\n$/, ''));
  return prefixes.get(cwd) + rel.split(path.sep).join('/');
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

// Run notes are local: .dualcode/logs, out and PROGRESS.md go to .git/info/exclude (never .gitignore, which is shared), once
// per repo. The rest of .dualcode (team.json, recipes, memory.md) is meant to be committed, so it stays visible to git.
const RUN_FILES = ['.dualcode/logs/', '.dualcode/out/', '.dualcode/PROGRESS.md', '.dualcode/cards/', '.dualcode/exports/'];
const excluded = new Set();
async function excludeRunFiles(root) {
  if (excluded.has(root)) return false;
  excluded.add(root);
  const rel = await gitOut(['rev-parse', '--git-path', 'info/exclude'], root, 3000);
  if (!rel) return false;
  const file = path.resolve(root, rel.trim());
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch {}
  const missing = RUN_FILES.filter(f => !text.split(/\r?\n/).some(l => l.trim() === f || l.trim() === '/' + f));
  if (!missing.length) return false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, (text && !text.endsWith('\n') ? '\n' : '') + '# DualCode run notes (local only)\n' + missing.join('\n') + '\n');
    return true;
  } catch { return false; }
}

async function writeProgress(root, rel, job) {
  if (!root || !rel) return false;
  excludeRunFiles(root).catch(() => {});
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

module.exports = { excludeRunFiles, RUN_FILES, workflowPacket, directHandoff, shouldRollover, contextLimit, changedFiles, snapshotTree, diffSnapshots, undoRecord, undoFiles, blobsFor, gitOut, repoPath, renderProgress, describe, writeProgress, readProjectRules, CONTEXT_WINDOW };
