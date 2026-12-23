'use strict';
// Control over a plan and a running task from the terminal: build only some packages, edit the plan in $EDITOR,
// take a package yourself, see why each model was picked, and watch a run from another pane.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// "1,3" / "1 3" / "2-4" → [0, 2] (0-based, in range, unique, in order).
function pickList(arg, n) {
  const out = new Set();
  for (const part of String(arg || '').split(/[\s,]+/).filter(Boolean)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) return null;
    const a = Number(m[1]), b = Number(m[2] || m[1]);
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) if (i >= 1 && i <= n) out.add(i - 1);
  }
  return [...out].sort((x, y) => x - y);
}
const edit = (p, i) => ({ from: i, goal: p.goal, files: p.files, check: p.check, exclude: p.exclude || 'Nothing else.' });
const keep = (packages, idx) => idx.map(i => edit(packages[i], i));

// The plan as a text file to edit: one "## N. goal" section per package; delete a section to drop it, move it to reorder.
function toText(packages) {
  return ['# DualCode plan. Edit, reorder or delete packages, save and close. Empty file: no change.', '# Keep the "## N." numbers of the packages you keep; a section without one is a new package.', '',
    ...packages.flatMap((p, i) => ['## ' + (i + 1) + '. ' + p.goal, 'files: ' + p.files, 'check: ' + p.check, 'exclude: ' + (p.exclude || 'Nothing else.'), ''])].join('\n');
}
function fromText(text, packages) {
  const body = String(text || '').split('\n').filter(l => !l.startsWith('# ')).join('\n').trim();
  if (!body) return null;
  const out = [];
  for (const sec of body.split(/^## /m).map(s => s.trim()).filter(Boolean)) {
    const [head, ...rest] = sec.split('\n');
    const m = /^(\d+)\.\s*(.*)$/.exec(head.trim());
    const from = m && packages[Number(m[1]) - 1] ? Number(m[1]) - 1 : undefined;
    const e = { goal: (m ? m[2] : head).trim() };
    if (from !== undefined) e.from = from;
    let key = null;
    for (const l of rest) {
      const f = /^(files|check|exclude):\s*(.*)$/i.exec(l);
      if (f) { key = f[1].toLowerCase(); e[key] = f[2].trim(); } else if (key && l.trim()) e[key] += ' ' + l.trim();
      else if (!key && l.trim()) e.goal += ' ' + l.trim();
    }
    const old = from !== undefined ? packages[from] : {};
    for (const k of ['files', 'check', 'exclude']) if (!e[k]) e[k] = old[k] || (k === 'exclude' ? 'Nothing else.' : '');
    out.push(e);
  }
  return out;
}
function editInEditor(packages, { env = process.env, spawn = spawnSync } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-plan-')), file = path.join(dir, 'plan.md');
  try {
    fs.writeFileSync(file, toText(packages));
    const ed = env.VISUAL || env.EDITOR || (process.platform === 'win32' ? 'notepad' : 'vi');
    const r = spawn(ed, [file], { stdio: 'inherit', shell: /\s/.test(ed) });
    if (r.error || r.status) return { error: 'The editor ' + ed + ' did not finish cleanly.' };
    const text = fs.readFileSync(file, 'utf8');
    return { edits: text === toText(packages) ? null : fromText(text, packages) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// The routing decisions of the current task, newest last: who got each step and why.
function why(entries = [], label = id => id) {
  let start = 0;
  for (let i = entries.length - 1; i >= 0; i--) if (entries[i].kind === 'user' && !entries[i].quick) { start = i; break; }
  return entries.slice(start).filter(e => e.kind === 'route').map(e => ({
    step: e.phase === 'plan' ? 'Plan' : e.phase === 'final' ? 'Final pass' : (e.phase === 'review' ? 'Review ' : 'Build ') + (Number.isInteger(e.index) ? e.index + 1 : ''),
    who: label(e.profile), reason: String(e.text || '').replace(/^[^·]*?(\d+% of [^·]+· )/, '')
  }));
}

// Stop rules: paths a step may not edit without you (cfg.stopOn: ["migrations/", "*.lock", ".github/"]).
function matches(file, rules = []) {
  const f = String(file || '').replace(/\\/g, '/').replace(/^\.\//, '');
  return rules.find(r => {
    const g = String(r).replace(/\\/g, '/').replace(/^\.\//, '');
    if (!g) return false;
    if (g.endsWith('/')) return f.startsWith(g) || f.includes('/' + g);
    if (g.includes('*')) return new RegExp('(^|/)' + g.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$').test(f);
    return f === g || f.endsWith('/' + g);
  }) || null;
}

module.exports = { pickList, keep, toText, fromText, editInEditor, why, matches };
