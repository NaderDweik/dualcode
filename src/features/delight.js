'use strict';
// Visibility and delight: live team map data, per-model edit colors in the editor, task replay and HTML export, and a quick read-only ask.
const cp = require('child_process'), fs = require('fs'), path = require('path');
const { fileTokens } = require('../workflow');
const TONES = ['claude', 'codex', 'gemini', 'other'];
// Google's two CLIs (Gemini, Antigravity) share one color.
const toneOf = cli => (cli === 'antigravity' ? 'gemini' : TONES.includes(cli) ? cli : 'other');
const ctxs = { c: null };
const runs = new Map();   // cwd → { lead, pk: { index: { work, review, run } } } for the team map
const edits = new Map();  // cwd → [{ file, ranges: [[a, b]], profile, label, tone, index, goal, at }] (1-based, inclusive)
const bases = new Map();  // cwd → { ref, untracked: Set } git state when the plan started
const enabled = () => { try { return ctxs.c?.vscode?.workspace.getConfiguration('dualcode').get('editColors') !== false; } catch { return true; } };

// ——— line ranges ———
function norm(ranges) {
  const out = [];
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) { const l = out.at(-1); if (l && a <= l[1] + 1) l[1] = Math.max(l[1], b); else out.push([a, b]); }
  return out;
}
function subtract(ranges, cut) {
  let out = ranges.map(r => [...r]);
  for (const [a, b] of cut) out = out.flatMap(([x, y]) => (b < x || a > y ? [[x, y]] : [...(x < a ? [[x, a - 1]] : []), ...(y > b ? [[b + 1, y]] : [])]));
  return out;
}
// New-side line ranges per file from `git diff -U0` output.
function parseDiff(text) {
  const out = {};
  let file = null;
  for (const line of String(text || '').split('\n')) {
    let m;
    if ((m = /^\+\+\+ (?:b\/)?(.+?)\t?$/.exec(line))) file = m[1] === '/dev/null' ? null : m[1].replace(/^"|"$/g, '');
    else if (file && (m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line))) {
      const a = Number(m[1]), n = m[2] === undefined ? 1 : Number(m[2]);
      if (n > 0) (out[file] = out[file] || []).push([a, a + n - 1]);
    }
  }
  for (const f of Object.keys(out)) out[f] = norm(out[f]);
  return out;
}
const inScope = (file, tokens) => !tokens.length || tokens.some(t => {
  const f = file.toLowerCase();
  if (t.includes('*')) return new RegExp('^' + t.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\0').replace(/\*/g, '[^/]*').replace(/\0/g, '.*') + '$').test(f);
  return f === t || f.startsWith(t.endsWith('/') ? t : t + '/');
});
// The latest writer owns a line: new ranges are cut out of every earlier entry for the same file.
function record(list, entry) {
  const next = list.map(e => (e.file === entry.file ? { ...e, ranges: subtract(e.ranges, entry.ranges) } : e)).filter(e => e.ranges.length);
  return entry.ranges.length ? next.concat(entry) : next;
}
// The user changed lines [start, end] (0-based) into `added` lines: drop those lines and shift what follows.
function adjust(ranges, { start, end, added }) {
  const delta = added - (end - start + 1), s = start + 1, e = end + 1;
  return ranges.flatMap(([a, b]) => (b < s ? [[a, b]] : a > e ? [[a + delta, b + delta]]
    : [...(a < s ? [[a, s - 1]] : []), ...(b > e ? [[e + 1 + delta, b + delta]] : [])]));
}

// ——— git ———
const IDENT = { GIT_AUTHOR_NAME: 'dualcode', GIT_AUTHOR_EMAIL: 'dualcode@localhost', GIT_COMMITTER_NAME: 'dualcode', GIT_COMMITTER_EMAIL: 'dualcode@localhost' };
const git = (args, cwd) => new Promise(res => cp.execFile('git', args, { cwd, maxBuffer: 4 << 20, timeout: 15000, env: { ...process.env, ...IDENT } }, (err, out) => res(err ? '' : String(out))));
async function baseline(cwd) {
  const stash = (await git(['stash', 'create'], cwd)).trim();
  const un = (await git(['ls-files', '--others', '--exclude-standard'], cwd)).split('\n').filter(Boolean);
  bases.set(cwd, { ref: stash || 'HEAD', untracked: new Set(un) });
}
async function collect(cwd, stepCwd, tokens) {
  const own = stepCwd && stepCwd !== cwd, ref = own ? 'HEAD' : bases.get(cwd)?.ref || 'HEAD';
  const found = parseDiff(await git(['diff', '-U0', '--relative', '--no-color', '--no-ext-diff', ref], stepCwd || cwd));
  const old = own ? new Set() : bases.get(cwd)?.untracked || new Set();
  for (const f of (await git(['ls-files', '--others', '--exclude-standard'], stepCwd || cwd)).split('\n').filter(f => f && !old.has(f))) {
    try { const full = path.join(stepCwd || cwd, f), st = fs.statSync(full); if (st.size < 1 << 20) found[f] = [[1, Math.max(1, fs.readFileSync(full, 'utf8').split('\n').length)]]; } catch {}
  }
  return Object.fromEntries(Object.entries(found).filter(([f]) => inScope(f, tokens)));
}

// ——— replay and export ———
// Entries of one task: the history record's time window, oldest first. `key` is a history id or a time near its end.
function taskWindow(history, log, key) {
  const rec = history.find(h => h.id === key.id) || (key.at ? history.reduce((b, h) => (Math.abs(h.endedAt - key.at) < (b ? Math.abs(b.endedAt - key.at) : 6e4) ? h : b), null) : null) || history[0];
  if (!rec) return { rec: null, entries: [] };
  const entries = log.filter(e => e.t >= rec.startedAt - 5000 && e.t <= rec.endedAt + 6e4);
  return { rec, entries };
}
// Playback offsets in virtual ms: real gaps, but never shorter than 1.2 s or longer than 90 s so quiet stretches pass quickly.
function replayPlan(entries) {
  const sorted = entries.map((e, i) => ({ e, i })).sort((x, y) => (x.e.t || 0) - (y.e.t || 0) || x.i - y.i).map(x => x.e);
  let at = 0, prev = null;
  const steps = sorted.map(e => { if (prev != null) at += Math.min(90000, Math.max(1200, (e.t || 0) - prev)); prev = e.t || 0; return { at, entry: compact(e) }; });
  return { steps, total: at + 1500 };
}
function compact(e) {
  const o = { ...e };
  if (o.output) o.output = String(o.output).slice(-1500);
  if (typeof o.text === 'string') o.text = o.text.slice(0, 4000);
  if (o.cost) delete o.cost;
  return o;
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dur = ms => { const s = Math.round(ms / 1000); return s < 60 ? s + ' s' : s < 3600 ? Math.round(s / 60) + ' min' : Math.floor(s / 3600) + ' h ' + Math.round(s % 3600 / 60) + ' min'; };
const mmss = ms => { const s = Math.max(0, Math.round(ms / 1000)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
const OUT = { done: 'Done', blocked: 'Blocked', stopped: 'Stopped', closed: 'Closed', answered: 'Answered', error: 'Stopped by an error' };
// One self-contained HTML file in a light theme. Every string from the task goes through esc().
function reportHtml(rec, entries, labels = {}) {
  const who = id => labels[id] || id || '';
  const plan = entries.find(e => e.kind === 'plan');
  const t0 = rec.startedAt, c = rec.cost, tk = c?.tokens;
  const pk = (rec.packages || []).map((p, i) => '<tr><td>' + (i + 1) + '</td><td>' + esc(p.goal) + (plan?.packages?.[i]?.files ? '<div class="m">' + esc(plan.packages[i].files) + '</div>' : '') + '</td><td>' + esc(who(p.by)) + '</td><td>' + esc(p.status === 'done' ? 'Done' : p.status === 'review' ? 'In review' : 'Open') + '</td></tr>').join('');
  const rv = entries.filter(e => e.phase === 'review' && (e.kind === 'step' || e.kind === 'warn')).map(e => '<li class="' + (e.kind === 'warn' ? 'w' : 'ok') + '"><b>' + esc(who(e.profile)) + '</b> ' + esc(e.text) + '</li>').join('');
  const tl = entries.filter(e => ['user', 'route', 'step', 'warn', 'error', 'notice', 'wait', 'result', 'blocked'].includes(e.kind)).map(e => '<tr class="' + esc(e.kind) + '"><td class="t">' + mmss((e.t || t0) - t0) + '</td><td>' + esc(e.profile ? who(e.profile) : e.kind === 'user' ? 'You' : '') + '</td><td>' + esc(String(e.text || '').slice(0, 600)) + '</td></tr>').join('');
  const files = (rec.files || []).map(f => '<li><code>' + esc(f.path) + '</code> <span class="m">' + esc(f.status) + '</span></li>').join('');
  const used = (c?.accounts || []).map(a => '<li><b>' + esc(a.account) + '</b> ' + esc(a.deltas.map(d => d.label + (d.reset ? ' reset' : ' ≈ +' + d.delta + '%')).join(' · ')) + '</li>').join('');
  const sec = (h, body) => (body ? '<h2>' + h + '</h2>' + body : '');
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(rec.goal).slice(0, 120) + ' · DualCode report</title><style>' +
    'body{font:15px/1.55 system-ui,-apple-system,Segoe UI,sans-serif;color:#1f2328;background:#fff;max-width:820px;margin:0 auto;padding:40px 24px}h1{font-size:22px;line-height:1.3;margin:0 0 4px}h2{font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:#59636e;margin:32px 0 8px;border-bottom:1px solid #d1d9e0;padding-bottom:6px}' +
    '.m{color:#59636e;font-size:13px}pre{white-space:pre-wrap;word-wrap:break-word;font:inherit;margin:0}table{border-collapse:collapse;width:100%;font-size:13.5px}td,th{text-align:left;vertical-align:top;padding:6px 8px;border-bottom:1px solid #eaeef2}td.t{color:#59636e;font-variant-numeric:tabular-nums;white-space:nowrap}' +
    'ul{padding-left:20px;margin:0}li{margin:3px 0}li.w{color:#9a6700}li.ok{color:#1a7f37}tr.warn td,tr.error td{color:#9a6700}code{font:12.5px ui-monospace,Menlo,monospace;background:#f6f8fa;padding:1px 5px;border-radius:4px}.pill{display:inline-block;padding:1px 9px;border-radius:99px;background:#eaeef2;font-size:12.5px}' +
    '</style></head><body><h1>' + esc(rec.goal) + '</h1><div class="m"><span class="pill">' + esc(OUT[rec.outcome] || 'Closed') + '</span> · ' + esc(new Date(rec.endedAt).toISOString().replace('T', ' ').slice(0, 16)) + ' UTC' + (rec.endedAt > rec.startedAt ? ' · ' + dur(c?.durationMs || rec.endedAt - rec.startedAt) : '') + ' · ' + (rec.files?.length || 0) + ' files changed</div>' +
    sec('Result', rec.result ? '<pre>' + esc(rec.result) + '</pre>' : '') + sec('Look at first', rec.firstLook ? '<p>' + esc(rec.firstLook) + '</p>' : '') +
    sec('Left for you', rec.deferred?.length ? '<ul>' + rec.deferred.map(d => '<li>' + esc(d) + '</li>').join('') + '</ul>' : '') +
    sec('Packages', pk ? '<table><tr><th>#</th><th>Package</th><th>Built by</th><th>Status</th></tr>' + pk + '</table>' : '') + sec('Reviews', rv ? '<ul>' + rv + '</ul>' : '') +
    sec('Timeline', tl ? '<table>' + tl + '</table>' : '') + sec('Changed files', files ? '<ul>' + files + '</ul>' : '') +
    sec('Cost and tokens', (used ? '<ul>' + used + '</ul>' : '') + (tk ? '<p class="m">' + [tk.read + ' read', tk.read ? Math.round(tk.cached / tk.read * 100) + '% cached' : '', tk.written + ' written'].filter(Boolean).map(esc).join(' · ') + '</p>' : '')) +
    '<p class="m" style="margin-top:40px">Made by DualCode.</p></body></html>';
}

// ——— quick ask ———
function askPrompt({ question, rel, a, b, lang, code }) {
  return 'Answer the question below. This is read-only: do not change any file and do not run commands that modify anything. Be concise and specific; use markdown.\n\nQuestion: ' + String(question).trim() +
    (code ? '\n\nSelected code in `' + rel + (a === b ? ':' + a : ':' + a + '-' + b) + '`:\n```' + (lang || '') + '\n' + code.slice(0, 8000) + (code.length > 8000 ? '\n…' : '') + '\n```' : '');
}

// ——— team map and edit-color bookkeeping ———
function track(cwd, step, profile) {
  if (step.phase === 'plan') { runs.set(cwd, { lead: null, pk: {} }); edits.delete(cwd); bases.delete(cwd); }
  const r = runs.get(cwd) || (runs.set(cwd, { lead: null, pk: {} }), runs.get(cwd));
  const at = Date.now(), v = { profile: profile.id, at };
  if (step.index == null) { r.lead = { ...v, phase: step.phase }; return; }
  const p = r.pk[step.index] = r.pk[step.index] || {};
  if (step.phase === 'review') p.review = { ...v, check: !!step.check }; else p.work = v;
  p.run = step.phase === 'review' ? 'review' : 'work';
}

let refresh = () => {};
async function afterWork({ step, profile, job, result, cwd, stepCwd }) {
  if (step.phase !== 'work' || step.index == null || !result.ok || !enabled()) return;
  const pkg = job.workflow?.packages?.[step.index];
  const found = await collect(cwd, stepCwd, fileTokens(pkg?.files));
  let list = edits.get(cwd) || [];
  for (const [file, ranges] of Object.entries(found)) list = record(list, { file, ranges, profile: profile.id, label: profile.label || profile.id, tone: toneOf(profile.cli), index: step.index, goal: pkg?.goal || '', at: Date.now() });
  edits.set(cwd, list);
  refresh();
}

function activate(c) {
  ctxs.c = c;
  const vs = c.vscode;
  if (!vs?.commands?.registerCommand) return;
  c.context.subscriptions.push(vs.commands.registerCommand('dualcode.ask', () => ask(c)));
  if (!vs.window.createTextEditorDecorationType) return;
  const HEX = { dark: ['#e8946a', '#5aa9f0', '#b48ef0', '#5fbf8f'], light: ['#c2571f', '#1f6fc2', '#7a4fc4', '#2e8b5f'] };
  const CHART = ['charts.orange', 'charts.blue', 'charts.purple', 'charts.green'];
  const bar = hex => vs.Uri.parse('data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect x="1" y="0" width="2" height="16" fill="' + hex + '"/></svg>'));
  const types = TONES.map((t, i) => vs.window.createTextEditorDecorationType({ isWholeLine: true, gutterIconSize: 'contain', gutterIconPath: bar(HEX.dark[i]), light: { gutterIconPath: bar(HEX.light[i]) },
    overviewRulerColor: new vs.ThemeColor(CHART[i]), overviewRulerLane: vs.OverviewRulerLane.Left }));
  refresh = () => {
    const cwd = c.root(), list = enabled() && cwd ? edits.get(cwd) || [] : [];
    for (const ed of vs.window.visibleTextEditors) {
      const rel = vs.workspace.asRelativePath(ed.document.uri, false).split(path.sep).join('/');
      TONES.forEach((tone, i) => ed.setDecorations(types[i], list.filter(e => e.file === rel && e.tone === tone).flatMap(e => e.ranges.map(([a, b]) => {
        const hover = new vs.MarkdownString('Edited by **' + e.label.replace(/[\\`*_{}\[\]()#+\-.!|<>]/g, '\\$&') + '** · package ' + (e.index + 1) + (e.goal ? ' · ' + e.goal.replace(/[\\`*_{}\[\]()#+\-.!|<>]/g, '\\$&') : ''));
        return { range: new vs.Range(a - 1, 0, b - 1, 0), hoverMessage: hover };
      }))));
    }
  };
  const clear = () => { const cwd = c.root(); if (cwd) edits.delete(cwd); refresh(); };
  c.context.subscriptions.push(
    vs.commands.registerCommand('dualcode.clearEditColors', clear),
    vs.window.onDidChangeVisibleTextEditors(refresh),
    vs.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('dualcode.editColors')) refresh(); }),
    vs.workspace.onDidChangeTextDocument(e => {
      const cwd = c.root(), list = cwd && edits.get(cwd);
      if (!list?.length || !e.document.isDirty || !e.contentChanges.length) return; // saves and disk reloads are not user edits
      const rel = vs.workspace.asRelativePath(e.document.uri, false).split(path.sep).join('/');
      if (!list.some(x => x.file === rel)) return;
      const changes = [...e.contentChanges].sort((a, b) => b.range.start.line - a.range.start.line);
      edits.set(cwd, list.map(x => (x.file !== rel ? x : { ...x, ranges: changes.reduce((r, ch) => adjust(r, { start: ch.range.start.line, end: ch.range.end.line, added: ch.text.split('\n').length }), x.ranges) })).filter(x => x.ranges.length));
      refresh();
    }),
    { dispose() { types.forEach(t => t.dispose()); refresh = () => {}; } });
}

async function ask(c) {
  const vs = c.vscode, cwd = c.root();
  if (!cwd) return vs.window.showWarningMessage('Open a folder to ask DualCode.');
  if (!vs.workspace.isTrusted) return vs.window.showWarningMessage('Trust this folder to ask DualCode.');
  const cfg = c.engine.config();
  const pool = cfg.profiles.filter(p => p.enabled !== false && p.cli !== 'stdio' && p.cli !== 'aider');
  if (!pool.length || !c.run) return vs.window.showWarningMessage('No model is available to ask.');
  const lead = (cfg.chains?.[cfg.chatRole || 'supervisor'] || []).map(id => pool.find(p => p.id === id)).find(Boolean);
  let model = lead || pool[0];
  const ed = vs.window.activeTextEditor, sel = ed && !ed.selection.isEmpty ? ed.selection : null;
  const input = vs.window.createInputBox();
  const refreshInput = () => { input.title = 'Ask DualCode'; input.prompt = model.label + ' · read-only' + (sel ? ' · selection from ' + vs.workspace.asRelativePath(ed.document.uri, false) : ''); };
  input.placeholder = 'Ask a question about this code or project'; input.ignoreFocusOut = true;
  input.buttons = [{ iconPath: new vs.ThemeIcon('hubot'), tooltip: 'Change model' }];
  refreshInput();
  input.onDidTriggerButton(async () => {
    const pick = await vs.window.showQuickPick(pool.map(p => ({ label: p.label || p.id, description: p.cli + (p.effort ? ' · ' + p.effort : ''), p })), { title: 'Model for this question', placeHolder: model.label });
    if (pick) model = pick.p;
    refreshInput(); input.show();
  });
  input.onDidAccept(() => {
    const question = input.value.trim();
    if (!question) return;
    input.hide();
    const doc = sel && ed.document, a = sel ? sel.start.line + 1 : 0, b = sel ? Math.max(a, sel.end.line + (sel.end.character === 0 ? 0 : 1)) : 0;
    const prompt = askPrompt({ question, rel: doc ? vs.workspace.asRelativePath(doc.uri, false) : '', a, b, lang: doc?.languageId, code: doc ? doc.getText(sel) : '' });
    const work = c.run(model, prompt, { cwd, readOnly: true, idleMs: 5 * 60000 }).then(async r => {
      if (!r.ok) return vs.window.showWarningMessage(r.limit ? model.label + ' is at its plan limit. Pick another model.' : 'DualCode could not answer: ' + (r.error || 'no answer').slice(0, 200));
      const md = '# ' + question.split('\n')[0].slice(0, 100) + '\n\n' + r.answer + '\n\n---\n*' + model.label + ' · read-only*\n';
      const d = await vs.workspace.openTextDocument({ language: 'markdown', content: md });
      await vs.commands.executeCommand('markdown.showPreviewToSide', d.uri).then(undefined, () => vs.window.showTextDocument(d, { viewColumn: vs.ViewColumn.Beside, preview: true }));
      const go = await vs.window.showInformationMessage('Answer from ' + model.label + ' is open.', 'Continue in panel');
      if (go) c.prefill?.('Earlier question: ' + question + '\n\nAnswer so far:\n' + r.answer.slice(0, 3000) + '\n\nFollow-up: ');
    }, e => vs.window.showWarningMessage('DualCode could not answer: ' + String(e.message || e)));
    vs.window.setStatusBarMessage('$(sync~spin) DualCode · Asking ' + model.label + '…', work);
  });
  input.onDidHide(() => input.dispose());
  input.show();
}

async function exportReport(m, c) {
  const cwd = c.root(), vs = c.vscode;
  if (!cwd) return;
  const { rec, entries } = taskWindow(c.engine.history(cwd), c.engine.log(cwd), { id: m.id, at: m.at });
  if (!rec) return c.post('toast', { text: 'Nothing to export yet.' });
  const labels = Object.fromEntries(c.engine.config().profiles.map(p => [p.id, p.label || p.id]));
  const slug = rec.goal.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'task';
  const html = reportHtml(rec, entries, labels);
  const target = await vs.window.showSaveDialog({ defaultUri: vs.Uri.file(path.join(cwd, 'dualcode-report-' + slug + '.html')), filters: { HTML: ['html'] }, saveLabel: 'Export report' });
  if (!target) return;
  fs.writeFileSync(target.fsPath, html);
  c.post('toast', { text: 'Report saved to ' + path.basename(target.fsPath) });
}

module.exports = {
  toneOf, parseDiff, subtract, norm, record, adjust, inScope, taskWindow, replayPlan, reportHtml, askPrompt, esc, track, collect, baseline, mmss, ctxs, runs, edits, bases,
  activate,
  hooks: {
    async route({ step, profile, cwd }) {
      if (step.phase === 'plan' && cwd) { track(cwd, step, profile); await baseline(cwd); return; }
      if (cwd) track(cwd, step, profile);
    },
    result: afterWork,
    taskEnd({ cwd }) { const r = runs.get(cwd); if (r) for (const p of Object.values(r.pk)) p.run = null; },
    view({ view, cwd }) {
      const r = (cwd && runs.get(cwd)) || { lead: null, pk: {} };
      view.ext.delight = { lead: r.lead, pk: r.pk, editColors: enabled(), hasEdits: !!(cwd && edits.get(cwd)?.length) };
    }
  },
  messages: {
    exportReport,
    clearEditColors: (m, c) => c.vscode?.commands.executeCommand('dualcode.clearEditColors'),
    async replay(m, c) {
      const cwd = c.root();
      if (!cwd) return;
      const { rec, entries } = taskWindow(c.engine.history(cwd), c.engine.log(cwd), { id: m.id, at: m.at });
      if (!rec || !entries.length) return c.post('toast', { text: 'No log is kept for this task.' });
      c.post('replayData', { id: rec.id, goal: rec.goal, ...replayPlan(entries) });
    }
  }
};
