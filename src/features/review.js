'use strict';
// Review before it lands (dualcode.reviewBeforeApply). Each build package's changes stay in the folder but are marked pending:
// the user accepts or rejects them per hunk, and the final pass waits until every package is decided.
// Rejecting reverts exactly that hunk in the working tree (git apply -R); the user's index is never touched.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const iso = require('../isolation');

const HOLD = 'Waiting for your review';
const MAX_PATCH = 1 << 20;
let engine = null;
const key = cwd => 'review:v1:' + cwd;
const trees = new Map(); // job + step id -> tree taken before an in-place build, or both trees around a merged one
const tk = (job, step) => (job?.startedAt || '') + ':' + step.id;

// Splits a git patch into files and hunks. A file without text hunks (binary, mode change) is one block.
function parsePatch(patch) {
  const files = [];
  for (const block of String(patch || '').split(/^(?=diff --git )/m)) {
    if (!block.startsWith('diff --git ')) continue;
    const lines = block.replace(/\n$/, '').split('\n');
    const at = lines.findIndex(l => l.startsWith('@@'));
    const head = (at < 0 ? lines : lines.slice(0, at));
    const name = (l, pre) => { const m = l.startsWith(pre) ? l.slice(pre.length).split('\t')[0] : ''; return m === '/dev/null' ? '' : m.replace(/^[ab]\//, ''); };
    const to = head.map(l => name(l, '+++ ')).find(Boolean), from = head.map(l => name(l, '--- ')).find(Boolean);
    const m = /^diff --git a\/(.+) b\/(.+)$/.exec(head[0]);
    const file = { path: to || from || (m && m[2]) || '?', status: head.some(l => l === '--- /dev/null' || l.startsWith('new file mode')) ? 'added' : head.some(l => l === '+++ /dev/null' || l.startsWith('deleted file mode')) ? 'deleted' : 'modified', head: head.join('\n'), hunks: [] };
    if (at < 0) file.hunks.push({ bin: true, lines: [], state: 'pending' });
    else {
      let cur = null;
      for (const l of lines.slice(at)) {
        if (l.startsWith('@@')) { cur = { header: l, lines: [], state: 'pending' }; file.hunks.push(cur); } else if (cur) cur.lines.push(l);
      }
    }
    for (const h of file.hunks) { h.add = h.lines.filter(l => l[0] === '+').length; h.del = h.lines.filter(l => l[0] === '-').length; }
    file.add = file.hunks.reduce((n, h) => n + h.add, 0); file.del = file.hunks.reduce((n, h) => n + h.del, 0);
    files.push(file);
  }
  return files;
}
const hunkPatch = (f, h) => f.head + '\n' + (h.bin ? '' : h.header + '\n' + h.lines.join('\n')) + '\n';
const decided = h => h.state !== 'pending';
const open = it => it && it.files.some(f => f.hunks.some(h => !decided(h)));
const sum = it => ({ index: it.index, v: it.v, pending: open(it), files: it.files.map(f => ({ path: f.path, status: f.status, add: f.add, del: f.del, hunks: f.hunks.map(h => h.state) })),
  add: it.files.reduce((n, f) => n + f.add, 0), del: it.files.reduce((n, f) => n + f.del, 0), conflicts: it.files.reduce((n, f) => n + f.hunks.filter(h => h.state === 'conflict').length, 0) });

const read = cwd => { const r = engine.store.get(key(cwd), null); return r && r.task === engine.job(cwd)?.startedAt ? r : { task: engine.job(cwd)?.startedAt, items: {} }; };
const write = (cwd, r) => engine.store.update(key(cwd), r);

async function prompt({ step, job, cfg, cwd, home }) {
  if (!cfg.reviewBeforeApply || step.phase !== 'work' || cwd !== home || job.mode === 'direct') return;
  // A retry or steer restart of the same step keeps the first starting point, so edits of a killed attempt still reach the review.
  if (trees.has(tk(job, step))) return;
  const t = await iso.tree(cwd);
  if (t.ok) trees.set(tk(job, step), { info: t, before: t.tree });
}
async function land({ step, job, cwd, cfg, when }) {
  if (!cfg.reviewBeforeApply || step.phase !== 'work') return;
  const t = await iso.tree(cwd);
  if (!t.ok) return;
  if (when === 'before') trees.set(tk(job, step), { info: t, before: trees.get(tk(job, step))?.before || t.tree });
  else if (trees.get(tk(job, step))) trees.get(tk(job, step)).after = t.tree;
}

async function stepEnd({ step, job, cwd, cfg, isolated }) {
  if (!cfg.reviewBeforeApply || step.phase !== 'work') return;
  const got = trees.get(tk(job, step));
  trees.delete(tk(job, step));
  if (!got) return;
  if (!got.after) { const t = await iso.tree(cwd); if (!t.ok) return; got.after = t.tree; }
  const rec = read(cwd);
  const prev = rec.items[step.index];
  // A rework of a package still waiting keeps its first starting point, so the diff stays the whole package.
  const base = prev && open(prev) ? prev.base : got.before;
  const d = await iso.diff(got.info, base, got.after);
  if (!d.ok || !d.patch.trim() || d.patch.length > MAX_PATCH) { delete rec.items[step.index]; await write(cwd, rec); return; }
  const files = parsePatch(d.patch);
  // Hunks the user already decided on an earlier attempt of the same package stay decided only if identical.
  const old = new Map();
  for (const f of prev?.files || []) for (const h of f.hunks) if (decided(h)) old.set(f.path + '\n' + h.header + h.lines.join('\n'), h.state);
  for (const f of files) for (const h of f.hunks) { const s = old.get(f.path + '\n' + h.header + h.lines.join('\n')); if (s) h.state = s; }
  rec.items[step.index] = { index: step.index, v: (prev?.v || 0) + 1, root: got.info.root, base, tree: got.after, files, at: Date.now() };
  await write(cwd, rec);
}

function gate(ctx) {
  const rec = engine.store.get(key(ctx.cwd), null);
  if (ctx.cfg.reviewBeforeApply && rec && rec.task === ctx.job.startedAt && Object.values(rec.items).some(open)) ctx.hold = HOLD;
}

function view({ view, cwd, job }) {
  const rec = cwd && job ? engine.store.get(key(cwd), null) : null;
  if (!rec || rec.task !== job.startedAt) return;
  view.ext.review = { items: Object.values(rec.items).map(sum), holding: job.reason === HOLD };
}

// ——— decisions ———
async function settle(cwd, pushState) {
  const rec = read(cwd);
  const job = engine.job(cwd);
  pushState();
  if (job && job.reason === HOLD && !engine.isRunning() && !Object.values(rec.items).some(open)) await engine.launch(cwd, { type: 'resume', quiet: true });
}

// Reverts every hunk of `item` that matches `want` and is not already rejected. Returns the number of conflicts.
async function revertHunks(item, want) {
  let conflicts = 0;
  for (const f of item.files) for (const [i, h] of f.hunks.entries()) {
    if (!want(f, h, i) || h.state === 'rejected') continue;
    const r = await iso.revert({ root: item.root }, hunkPatch(f, h));
    h.state = r.ok ? 'rejected' : 'conflict';
    if (!r.ok) conflicts++;
  }
  return conflicts;
}

async function decide({ index, file, hunk, decision }, ctx) {
  const cwd = ctx.root();
  if (!cwd) return;
  const rec = read(cwd), item = rec.items[index];
  if (!item) return;
  if (decision === 'accept') for (const f of item.files) for (const [i, h] of f.hunks.entries()) { if ((file == null || f.path === file) && (hunk == null || i === hunk) && h.state === 'pending') h.state = 'accepted'; }
  else if (decision === 'reject') {
    if (engine.isRunning()) { ctx.notify('A step is building right now. Reject changes after it finishes.'); return; }
    const n = await revertHunks(item, (f, h, i) => (file == null || f.path === file) && (hunk == null || i === hunk));
    if (n) ctx.notify(n + ' change' + (n === 1 ? '' : 's') + ' could not be taken out: the file changed since. Edit it by hand.');
  } else return;
  item.v++;
  await write(cwd, rec);
  await settle(cwd, ctx.pushState);
}

const messages = {
  'review:decide': (m, ctx) => decide({ index: Number(m.index), file: m.file ?? null, hunk: m.hunk == null ? null : Number(m.hunk), decision: m.decision }, ctx),
  // Accept every package at once.
  'review:acceptAll': async (m, ctx) => {
    const cwd = ctx.root();
    if (!cwd) return;
    const rec = read(cwd);
    for (const item of Object.values(rec.items)) { for (const f of item.files) for (const h of f.hunks) if (h.state === 'pending') h.state = 'accepted'; item.v++; }
    await write(cwd, rec);
    await settle(cwd, ctx.pushState);
  },
  'review:load': (m, ctx) => {
    const cwd = ctx.root();
    const item = cwd && read(cwd).items[Number(m.index)];
    if (item) ctx.post('review:data', { index: item.index, v: item.v, files: item.files.map(f => ({ path: f.path, status: f.status, add: f.add, del: f.del, hunks: f.hunks.map(h => ({ header: h.header || 'Binary or mode change', lines: h.lines.slice(0, 400), more: Math.max(0, h.lines.length - 400), state: h.state })) })) });
  },
  'review:diff': async (m, ctx) => {
    const cwd = ctx.root(), item = read(cwd).items[Number(m.index)], f = item?.files.find(x => x.path === m.file);
    if (!f) return;
    const { vscode } = ctx;
    const shown = await iso.git(['show', item.base + ':' + f.path], { cwd: item.root });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-diff-'));
    const left = path.join(dir, 'before-' + path.basename(f.path));
    fs.writeFileSync(left, shown.ok ? shown.out : '');
    const right = path.join(item.root, f.path);
    const target = fs.existsSync(right) ? right : path.join(dir, 'removed-' + path.basename(f.path));
    if (target !== right) fs.writeFileSync(target, '');
    await vscode.commands.executeCommand('vscode.diff', vscode.Uri.file(left), vscode.Uri.file(target), path.basename(f.path) + ' (before ↔ now)');
  }
};

module.exports = { hooks: { prompt, land, stepEnd, gate, view }, messages, activate: ctx => { engine = ctx.engine; }, bind: e => { engine = e; }, parsePatch, hunkPatch, HOLD, decide };
