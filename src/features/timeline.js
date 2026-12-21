'use strict';
// Timeline: every finished workflow step stores a restore point (which files differ from HEAD, and their content as git blobs; no commits).
// "Restore to here" puts tracked files back to that point. Files edited after the task are skipped and listed, like undo.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { snapshotTree, undoFiles, blobsFor, gitOut, repoPath } = require('../continuity');

const KEEP = 6; // tasks kept per folder
let engine = null;
const key = cwd => 'timeline:v1:' + cwd;
const NAMES = { plan: 'Plan', work: 'Build', review: 'Review', check: 'Check', final: 'Final pass' };

const blobOf = e => (e ? e.b : undefined);
// What a file looked like at a point: a blob id, 'deleted', null (not restorable) or undefined (same as HEAD).
const changedBetween = (a, b) => [...new Set([...Object.keys(a?.files || {}), ...Object.keys(b.files)])].filter(f => blobOf(a?.files[f]) !== blobOf(b.files[f])).sort();

async function record({ step, profile, job, cwd, result }) {
  if (job.mode === 'direct') return;
  const snap = await snapshotTree(cwd, 8000, 2000, [], true);
  if (!snap) return;
  const all = engine.store.get(key(cwd), []);
  let task = all.find(t => t.id === 'h' + job.startedAt);
  if (!task) { task = { id: 'h' + job.startedAt, goal: job.goal, points: [] }; all.unshift(task); all.length = Math.min(all.length, KEEP); }
  const prev = task.points.at(-1);
  const w = job.workflow, pkg = step.index != null ? w?.packages[step.index] : null;
  const label = step.phase === 'plan' || step.phase === 'final' ? NAMES[step.phase] : NAMES[step.phase] + ' · ' + (pkg?.goal || 'package ' + (step.index + 1));
  const files = {};
  for (const [f, v] of Object.entries(snap.files)) files[f] = { s: v.s, b: v.b };
  task.points.push({ id: 'p' + Date.now().toString(36) + task.points.length, at: Date.now(), phase: step.phase, index: step.index ?? null, profile: profile.id, label: String(label).slice(0, 120), head: snap.head,
    files, changed: changedBetween(prev ? { files: prev.files } : null, snap).filter(f => !/^\.dualcode[\\/]/.test(f)) });
  await engine.store.update(key(cwd), all);
}

const strip = p => ({ id: p.id, at: p.at, phase: p.phase, index: p.index, profile: p.profile, label: p.label, changed: p.changed.slice(0, 50), n: p.changed.length });
function view({ view, cwd, job }) {
  if (!cwd) return;
  const all = engine.store.get(key(cwd), []);
  if (!all.length) return;
  view.ext.timeline = { task: job ? 'h' + job.startedAt : '', current: job ? (all.find(t => t.id === 'h' + job.startedAt)?.points || []).map(strip) : [], tasks: Object.fromEntries(all.map(t => [t.id, t.points.map(strip)])) };
}

// What restoring to point `id` would do: files that change, files the user edited since (skipped), and the undo record that does it.
async function plan(cwd, taskId, id) {
  const task = engine.store.get(key(cwd), []).find(t => t.id === taskId);
  const P = task?.points.find(p => p.id === id), L = task?.points.at(-1);
  if (!P || !L) return null;
  const paths = [...new Set(task.points.flatMap(p => Object.keys(p.files)))].filter(f => !/^\.dualcode[\\/]/.test(f));
  const now = await blobsFor(cwd, paths, 15000, false);
  const files = [], skipped = [];
  for (const f of paths) {
    const t = P.files[f], e = L.files[f];
    if (t && t.b === null || e && e.b === null) continue; // content was never stored
    // Expected content on disk right now: the last point's blob, or HEAD's version when that point had the file unchanged.
    let after = e ? e.b : (await gitOut(['rev-parse', '--verify', '-q', 'HEAD:' + await repoPath(cwd, f)], cwd, 8000, 1 << 16))?.trim() || 'deleted';
    const before = t ? t.b : null;
    const same = t ? t.b === after : (await headBlob(cwd, f)) === after;
    if (same) continue;
    if (now[f] !== after) { skipped.push(f); continue; }
    files.push({ path: f, status: t?.s || 'modified', before, after });
  }
  return { files: files.map(f => f.path), skipped, record: { head: L.head, files }, label: P.label };
}
async function headBlob(cwd, f) { return (await gitOut(['rev-parse', '--verify', '-q', 'HEAD:' + await repoPath(cwd, f)], cwd, 8000, 1 << 16))?.trim() || 'deleted'; }

async function restore(cwd, taskId, id) {
  const p = await plan(cwd, taskId, id);
  if (!p) return null;
  const res = await undoFiles(cwd, p.record);
  return { restored: res.filter(r => r.outcome === 'restored').map(r => r.path), skipped: [...p.skipped, ...res.filter(r => r.outcome === 'skipped').map(r => r.path)], failed: res.filter(r => r.outcome === 'failed').map(r => r.path) };
}

const list = (a, n = 8) => a.slice(0, n).join('\n') + (a.length > n ? '\n… and ' + (a.length - n) + ' more' : '');

async function openDiff(m, { root, vscode }) {
  const cwd = root(), task = engine.store.get(key(cwd), []).find(t => t.id === m.task), i = task?.points.findIndex(p => p.id === m.id);
  if (!task || i < 0) return;
  const P = task.points[i], prev = task.points[i - 1];
  let f = m.file;
  if (!f) {
    if (!P.changed.length) return;
    f = P.changed.length === 1 ? P.changed[0] : await vscode.window.showQuickPick(P.changed, { placeHolder: 'Which file?' });
  }
  if (!f) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-tl-'));
  const bytes = async (pt, e) => {
    const b = e ? e.b : undefined, out = path.join(dir, (pt === P ? 'after-' : 'before-') + path.basename(f));
    const spec = b && b !== 'deleted' ? b : b === undefined ? 'HEAD:' + await repoPath(cwd, f) : null;
    const got = spec ? await gitOut(['show', spec], cwd, 15000, 1 << 26) : '';
    fs.writeFileSync(out, got || '');
    return vscode.Uri.file(out);
  };
  await vscode.commands.executeCommand('vscode.diff', await bytes(prev, prev?.files[f]), await bytes(P, P.files[f]), path.basename(f) + ' (' + (prev ? prev.label : 'start') + ' ↔ ' + P.label + ')');
}

const messages = {
  'timeline:diff': (m, ctx) => openDiff(m, ctx),
  'timeline:restore': async (m, ctx) => {
    const cwd = ctx.root();
    if (!cwd || engine.isRunning()) return ctx.notify('A task is running. Stop it before restoring.');
    const p = await plan(cwd, m.task, m.id);
    if (!p) return;
    if (!p.files.length) return ctx.notify(p.skipped.length ? 'Nothing can be restored: ' + p.skipped.length + ' file' + (p.skipped.length === 1 ? ' was' : 's were') + ' edited after the task.' : 'Already at this point: no files differ.');
    const pick = await ctx.vscode.window.showWarningMessage('Restore to "' + p.label + '"? These ' + p.files.length + ' file' + (p.files.length === 1 ? '' : 's') + ' will change:\n' + list(p.files) +
      (p.skipped.length ? '\n\nSkipped, edited since the task:\n' + list(p.skipped) : ''), { modal: true }, 'Restore');
    if (pick !== 'Restore') return;
    const r = await restore(cwd, m.task, m.id);
    ctx.notify(r ? 'Restored ' + r.restored.length + ' file' + (r.restored.length === 1 ? '' : 's') + (r.skipped.length ? '; skipped ' + r.skipped.length + ' edited since the task' : '') + (r.failed.length ? '; ' + r.failed.length + ' failed' : '') + '.' : 'That point is gone.');
    ctx.pushState();
  }
};

module.exports = { hooks: { stepEnd: record, view }, messages, activate: ctx => { engine = ctx.engine; }, bind: e => { engine = e; }, plan, restore, changedBetween };
