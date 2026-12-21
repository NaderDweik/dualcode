'use strict';
// Eco dial (dualcode.eco = max | balanced | eco): difficulty-adaptive effort, cheapest-first cascade, diff-only reviews,
// tiny-package merge and the plan estimate. Reviewers are the quality judge, so a cheap first attempt is only ever a first attempt.

const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const models = require('../models');
const est = require('./estimate');

const SCALE = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const LEVELS = ['low', 'medium', 'high'];
const DIFF_CAP = 12000;
let engine = null;

const dialOf = cfg => (['max', 'balanced', 'eco'].includes(cfg?.eco) ? cfg.eco : 'balanced');
const routeKey = step => (step.custom ? 'custom:' + step.custom : step.role);

// Cost tier of a profile: 1 light, 2 standard, 3 flagship.
function costRank(p) {
  const m = String(p.model || p.id || '').toLowerCase();
  if (p.cli === 'claude') return /haiku/.test(m) ? 1 : /opus|fable/.test(m) ? 3 : 2;
  if (p.cli === 'codex') return /luna|mini/.test(m) ? 1 : /astra/.test(m) ? 3 : 2;
  if (p.cli === 'gemini') return /flash/.test(m) ? 1 : 2;
  return 2;
}

// The wanted level snapped to the nearest effort the model supports; undefined when nothing is known about it.
function nearest(profile, want) {
  const sup = models.efforts(profile.cli, profile.model);
  if (!sup?.length) return undefined;
  const at = SCALE.indexOf(want);
  return sup.filter(e => SCALE.includes(e)).sort((a, b) => Math.abs(SCALE.indexOf(a) - at) - Math.abs(SCALE.indexOf(b) - at) || SCALE.indexOf(b) - SCALE.indexOf(a))[0];
}

function wantedEffort(dial, step, pkg) {
  const failures = pkg.failures || 0, level = pkg.difficulty || 'normal';
  if (step.phase === 'review') return pkg.risk === 'low' ? 'low' : pkg.risk === 'high' ? 'high' : undefined;
  if (step.phase !== 'work') return undefined;
  let want = dial === 'eco' ? (level === 'hard' ? 'medium' : 'low') : level === 'easy' ? 'low' : level === 'hard' ? 'high' : undefined;
  if (want && failures) want = LEVELS[Math.min(2, LEVELS.indexOf(want) + failures)];
  return want;
}

function route(ctx) {
  const { step, job, cfg } = ctx, dial = dialOf(cfg);
  const pkg = step.index != null ? job.workflow?.packages?.[step.index] : null;
  if (dial === 'max' || !pkg || job.mode === 'direct') return;
  const key = routeKey(step), explicit = p => p.effort || cfg.efforts?.[key]?.[p.id];
  const notes = [];
  let profile = ctx.profile;
  const level = pkg.difficulty || 'normal';
  if (step.phase === 'work' && step.role === 'worker' && !step.custom && job.preference === 'auto' && Array.isArray(ctx.ranked) &&
      (dial === 'eco' ? level !== 'hard' : level === 'easy')) {
    const pool = ctx.ranked.map(r => r.profile).filter(p => (cfg.chains?.worker || []).includes(p.id));
    if (pool.length) {
      const costs = pool.map(costRank), failures = pkg.failures || 0;
      const target = Math.min(3, Math.min(...costs) + failures);
      const fit = pool.filter((p, i) => costs[i] >= target);
      const pick = fit.length ? fit.reduce((a, b) => (costRank(b) < costRank(a) ? b : a)) : pool.reduce((a, b) => (costRank(b) > costRank(a) ? b : a));
      if (pick.id !== profile.id) { const e = explicit(pick); profile = e ? { ...pick, effort: e } : pick; }
      notes.push(failures ? 'moved up after review' : 'cheapest suitable first');
    }
  }
  if (!explicit(profile)) {
    const want = wantedEffort(dial, step, pkg), effort = want && nearest(profile, want);
    if (effort) { profile = { ...profile, effort }; notes.push(effort + ' effort'); }
  }
  if (!notes.length) return;
  ctx.profile = profile;
  ctx.note = dial + ': ' + notes.join(', ') + ' (' + (step.phase === 'review' ? 'risk ' + (pkg.risk || 'normal') : level) + ')';
}

// ——— diff-only reviews ———
const git = (args, cwd) => new Promise(resolve => cp.execFile('git', args, { cwd, maxBuffer: 8 << 20, timeout: 15000, windowsHide: true }, (err, out) => resolve(err ? null : String(out))));
const OK_PATH = /^[\w@+./-]+$/;

function pathsOf(pkg) {
  const raw = Array.isArray(pkg.scope) && pkg.scope.length ? pkg.scope : String(pkg.files || '').split(/[,;\n]| and /);
  return [...new Set(raw.map(s => String(s).trim().replace(/\s*\(.*$/, '')).filter(s => OK_PATH.test(s) && !s.startsWith('-') && !s.startsWith('/') && !s.includes('..') && /[./]/.test(s)))].slice(0, 20);
}

async function packageDiff(cwd, pkg) {
  const paths = pathsOf(pkg);
  if (!paths.length) return '';
  let diff = await git(['diff', 'HEAD', '--', ...paths], cwd);
  if (diff === null) diff = await git(['diff', '--', ...paths], cwd);
  let out = diff || '';
  const fresh = ((await git(['ls-files', '--others', '--exclude-standard', '--', ...paths], cwd)) || '').split('\n').filter(Boolean).slice(0, 12);
  for (const f of fresh) {
    let body;
    try { body = fs.readFileSync(path.join(cwd, f), 'utf8'); } catch { continue; }
    if (body.includes('\0')) continue;
    out += '\n--- new file: ' + f + ' ---\n' + body.slice(0, 4000);
  }
  out = out.trim();
  return out.length > DIFF_CAP ? out.slice(0, DIFF_CAP) + '\n… diff cut at ' + DIFF_CAP + ' characters; open the files for the rest.' : out;
}

async function prompt(ctx) {
  if (dialOf(ctx.cfg) === 'max' || ctx.step.phase !== 'review') return;
  const pkg = ctx.job.workflow?.packages?.[ctx.step.index];
  if (!pkg || !ctx.cwd) return;
  const diff = await packageDiff(ctx.cwd, pkg);
  if (diff) ctx.text += '\n\nPackage diff:\n```diff\n' + diff + '\n```\nReview this diff and the check result; open other files only if the diff is not enough.';
}

// ——— merge tiny packages ———
const RISKS = ['low', 'normal', 'high'];
const overlaps = (a, b) => a === b || a.startsWith(b.replace(/\/?$/, '/')) || b.startsWith(a.replace(/\/?$/, '/'));

function mergeTiny(w) {
  const pk = w.packages, files = pk.map(p => (Array.isArray(p.scope) && p.scope.length ? p.scope : pathsOf(p)).map(f => f.toLowerCase()));
  const ok = i => {
    const p = pk[i], mine = files[i];
    return p.difficulty === 'easy' && p.complexity !== 'hard' && !p.role && p.status === 'work' && mine.length >= 1 && mine.length <= 2 &&
      !pk.some((q, j) => j !== i && files[j].some(f => mine.some(m => overlaps(f, m))) );
  };
  const groups = [];
  for (let i = 0; i < pk.length;) {
    const g = [i];
    if (ok(i)) while (g.length < 3 && i + g.length < pk.length && ok(i + g.length) && pk[i + g.length].kind === pk[i].kind) g.push(i + g.length);
    groups.push(g); i += g.length;
  }
  if (groups.every(g => g.length === 1)) return w;
  const map = new Map(); groups.forEach((g, n) => g.forEach(i => map.set(i, n)));
  const packages = groups.map((g, n) => {
    const m = g.map(i => pk[i]), first = { ...m[0] };
    const deps = [...new Set(g.flatMap(i => pk[i].dependencies).filter(d => !g.includes(d)).map(d => map.get(d)))].sort((a, b) => a - b);
    if (g.length === 1) return { ...first, dependencies: deps };
    const scoped = m.every(p => Array.isArray(p.scope));
    return { ...first, goal: m.map(p => p.goal).join(' · ').slice(0, 400), files: m.map(p => p.files).join(', ').slice(0, 400),
      exclude: [...new Set(m.map(p => p.exclude))].join(' ').slice(0, 400), check: m.map(p => p.check).join(' · ').slice(0, 400),
      risk: m.reduce((r, p) => (RISKS.indexOf(p.risk) > RISKS.indexOf(r) ? p.risk : r), 'low'),
      scope: scoped ? [...new Set(m.flatMap(p => p.scope))] : null,
      dependencies: scoped ? deps : Array.from({ length: n }, (_, i) => i) };
  });
  return { ...w, packages, merged: pk.length - packages.length };
}

function plan(ctx) { if (dialOf(ctx.cfg) !== 'max' && ctx.workflow?.packages?.length > 1) ctx.workflow = mergeTiny(ctx.workflow); }

// ——— estimate + dial for the panel ———
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
function view(ctx) {
  const { view: v, job, cfg } = ctx, dial = dialOf(cfg);
  const ext = { dial, runs: engine && ctx.cwd ? engine.store.get('eco:v1:' + ctx.cwd, []) : [], savings: measured(engine && ctx.cwd ? engine.store.get('eco:v1:' + ctx.cwd, []) : []) };
  const w = job?.workflow;
  if (w?.packages?.length && w.phase !== 'done') {
    const roleAccounts = {};
    for (const role of ['lead', 'supervisor', 'worker', 'reviewer']) { const id = v.chains?.[role]?.[0], p = v.profiles?.find(x => x.id === id); if (p) roleAccounts[role] = p.account; }
    const base = { packages: w.packages, averages: est.roleAverages(v.stats, v.chains), roleAccounts, ratio: est.ratios(ctx.history), maxParallel: cfg?.maxParallel || 3 };
    const label = a => cap(a.account);
    const one = d => { const e = est.estimate({ ...base, dial: d }); return { packages: e.packages, minutes: e.minutes, accounts: e.accounts.map(a => ({ account: label(a), pct: a.pct })) }; };
    ext.estimate = { current: one(dial), max: one('max'), eco: one('eco') };
  }
  (v.ext || (v.ext = {})).eco = ext;
}

// Savings against this folder's own Max tasks (at least 3 with token data); nothing is claimed without them.
function measured(runs) {
  const avg = d => { const r = runs.filter(x => x.dial === d && x.per > 0); return r.length ? { per: r.reduce((a, x) => a + x.per, 0) / r.length, n: r.length } : null; };
  const max = avg('max');
  return { base: max && max.n >= 3 ? Math.round(max.per) : 0, baseTasks: max?.n || 0 };
}

function taskEnd(ctx) {
  if (!engine || ctx.job.mode === 'direct') return;
  const key = 'eco:v1:' + ctx.cwd, runs = engine.store.get(key, []);
  // Weighted tokens per package (cache reads are ~10x cheaper) so savings can be measured, not assumed.
  const t = ctx.cost?.tokens, n = ctx.job.workflow?.packages?.length || 1;
  const per = t ? Math.round(((t.read || 0) - (t.cached || 0) * 0.9 + (t.written || 0)) / n) : 0;
  runs.push({ at: Date.now(), dial: dialOf(engine.config()), per });
  engine.store.update(key, runs.slice(-30));
}

module.exports = {
  measured,
  hooks: { route, prompt, plan, view, taskEnd },
  messages: {
    'eco:set': async (m, ctx) => {
      if (!['max', 'balanced', 'eco'].includes(m.value)) return;
      await ctx.vscode.workspace.getConfiguration('dualcode').update('eco', m.value, ctx.vscode.ConfigurationTarget.Global);
      ctx.pushState();
    }
  },
  activate(ctx) { engine = ctx.engine; },
  costRank, nearest, mergeTiny, packageDiff, pathsOf, wantedEffort
};
