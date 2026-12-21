'use strict';
// Token visibility and budgets: per-task token breakdown, session budget caps, usage forecast,
// team scorecard and self-tuning effort. State lives in job.ext.tokens (per task), the workspace store (caps, scorecard) and global state (usage samples).
const { liveWindows } = require('../usage');

const H = 36e5, MIN = 6e4, SESSION = 'Current session';
const PLAN_NAME = { claude: 'Claude', codex: 'Codex' };
const LADDER = ['low', 'medium', 'high', 'xhigh'];
const SAMPLE_CAP = 200, SCORE_CAP = 300, MIN_PKGS = 5;
let E = null, VS = null;
const key = { caps: cwd => 'budget:v1:' + cwd, score: cwd => 'tokens:score:v1:' + cwd, samples: 'tokens:samples:v1' };

// ——— #17 token breakdown ———
const total = s => (s.input || 0) + (s.cacheRead || 0) + (s.cacheWrite || 0) + (s.output || 0);
const PHASE = { plan: 'Plan', work: 'Build', review: 'Review', check: 'Check', final: 'Final' };
const stepName = s => (PHASE[s.phase] || 'Step') + (s.index != null && s.phase !== 'plan' && s.phase !== 'final' ? ' ' + (s.index + 1) : '');
function breakdown(steps) {
  const t = { fresh: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  for (const s of steps) { t.fresh += s.input || 0; t.cacheRead += s.cacheRead || 0; t.cacheWrite += s.cacheWrite || 0; t.output += s.output || 0; }
  const read = t.fresh + t.cacheRead + t.cacheWrite;
  const top = steps.map(s => ({ label: stepName(s) + ' · ' + s.label, tokens: total(s) })).filter(x => x.tokens > 0).sort((a, b) => b.tokens - a.tokens).slice(0, 3);
  return { ...t, hit: read ? t.cacheRead / read : 0, top, steps: steps.length };
}

// ——— #19 budget ———
const nameOf = (account, profiles) => { const p = profiles.find(p => p.account === account); return p ? PLAN_NAME[p.cli] || p.label : account; };
// Session-window use since the task began, per capped account. A reset during the task counts only what the new window shows.
function budgetStatus(job, snaps, profiles) {
  const x = job?.ext?.tokens, caps = x?.budget, cost = job?.cost;
  if (!caps || !cost) return [];
  const out = [];
  for (const [account, cap] of Object.entries(caps)) {
    const start = cost.start?.[account];
    const w = start && (snaps[account]?.windows || []).find(w => w.label === SESSION && w.id in start && Number.isFinite(w.usedPercent));
    if (!(cap > 0) || !w) continue;
    const was = cost.resets?.[account]?.[w.id];
    const reset = was && w.resetsAt && Math.abs(Date.parse(w.resetsAt) - Date.parse(was)) > MIN;
    const raw = reset ? w.usedPercent : w.usedPercent - start[w.id];
    out.push({ account, name: nameOf(account, profiles), used: Math.max(0, raw - (x.floor?.[account] || 0)), raw, cap });
  }
  return out;
}
async function bounded(promise, ms = 8000) {
  let t;
  await Promise.race([Promise.resolve(promise).catch(() => {}), new Promise(r => { t = setTimeout(r, ms); })]);
  clearTimeout(t);
}
async function budgetCheck(job, step, cwd) {
  const x = job.ext.tokens;
  if (!Object.values(x.budget || {}).some(v => v > 0) || step.phase === 'final') return;
  await bounded(E.refreshUsage(true));
  const status = budgetStatus(job, E.global.get('accounts:v2', {}), E.config().profiles);
  const hit = status.find(s => s.used >= s.cap);
  if (!hit) return;
  x.floor = Object.fromEntries(status.map(s => [s.account, s.raw])); // a resume gets a fresh allowance
  E.addLog(cwd, { kind: 'warn', text: 'Budget reached: ' + hit.name + ' used ' + Math.round(hit.used) + '% of its session. Resume to continue.' });
  E.stop();
}
const cleanCaps = (caps, profiles) => {
  const out = {};
  for (const [id, v] of Object.entries(caps || {})) { const n = Math.round(Number(v)); if (profiles.some(p => p.account === id) && n >= 1 && n <= 100) out[id] = n; }
  return out;
};

// ——— #28 forecast ———
function downsample(points, n = 48) {
  if (points.length <= n) return points;
  const out = [];
  for (let i = 0; i < n; i++) out.push(points[Math.round(i * (points.length - 1) / (n - 1))]);
  return out;
}
// samples: [[t, usedPercent, resetsAt|null]] oldest first. Only the stretch since the last reset counts.
function forecast(samples, now) {
  let from = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i];
    if (b[1] < a[1] - 1 || (a[2] && b[2] && Math.abs(a[2] - b[2]) > MIN)) from = i;
  }
  const seg = samples.slice(from), recent = seg.filter(s => s[0] >= now - 2 * H);
  const points = downsample(seg.filter(s => s[0] >= now - 6 * H).map(s => [s[0], s[1]]));
  if (recent.length < 3 || recent.at(-1)[0] - recent[0][0] < 20 * MIN) return { state: 'none', points };
  const mt = recent.reduce((a, s) => a + s[0], 0) / recent.length, mu = recent.reduce((a, s) => a + s[1], 0) / recent.length;
  let num = 0, den = 0;
  for (const s of recent) { num += (s[0] - mt) * (s[1] - mu); den += (s[0] - mt) ** 2; }
  const slope = den ? num / den : 0, last = recent.at(-1), resetsAt = last[2];
  if (last[1] >= 100) return { state: 'full', at: last[0], points };
  if (slope * H < 0.05) return { state: 'safe', points };
  const at = last[0] + (100 - last[1]) / slope;
  return resetsAt && at > resetsAt ? { state: 'safe', points } : { state: 'full', at: Math.round(at), points };
}
async function sample({ account, windows, now }) {
  const all = E.global.get(key.samples, {});
  let changed = false;
  for (const w of windows || []) {
    if (!Number.isFinite(w.usedPercent)) continue;
    const list = ((all[account] = all[account] || {})[w.id] = all[account][w.id] || []);
    if (list.length && now - list.at(-1)[0] < 45000) continue;
    list.push([now, w.usedPercent, w.resetsAt ? Date.parse(w.resetsAt) : null]);
    if (list.length > SAMPLE_CAP) list.splice(0, list.length - SAMPLE_CAP);
    changed = true;
  }
  if (changed) await E.global.update(key.samples, all);
}

// ——— #29 scorecard ———
function aggregate(recs) {
  const out = {};
  for (const r of recs) {
    const m = out[r.model] = out[r.model] || { n: 0, pass: 0, retries: 0, ms: 0, tokens: 0, kinds: {} };
    const k = m.kinds[r.kind || 'general'] = m.kinds[r.kind || 'general'] || { n: 0, pass: 0 };
    m.n++; k.n++;
    if (r.ok) { m.pass++; k.pass++; }
    m.retries += r.retries || 0; m.ms += r.ms || 0; m.tokens += r.tokens || 0;
  }
  return out;
}
// Up to two clear moves: a model that passes ≥ 85% of a kind (≥ 5 packages) and beats the current first worker by 10 points or more.
function suggest(agg, chain, labelOf) {
  const out = [], first = chain[0];
  const kinds = new Set(Object.values(agg).flatMap(m => Object.keys(m.kinds)));
  for (const kind of kinds) {
    const rate = id => { const k = agg[id]?.kinds[kind]; return k && k.n >= MIN_PKGS ? { n: k.n, rate: k.pass / k.n } : null; };
    const best = Object.keys(agg).filter(id => id !== first && chain.includes(id) && rate(id)).sort((a, b) => rate(b).rate - rate(a).rate)[0];
    if (!best) continue;
    const b = rate(best), f = rate(first);
    if (b.rate < 0.85 || (f && f.rate > b.rate - 0.1) || out.some(s => s.id === best)) continue;
    out.push({ id: best, kind, n: b.n, pct: Math.round(b.rate * 100), text: labelOf(best) + ' passes ' + Math.round(b.rate * 100) + '% of ' + kind + ' packages first try (' + b.n + '). Make it first worker?' });
    if (out.length === 2) break;
  }
  return out;
}
function scoreRows(agg, labelOf) {
  return Object.entries(agg).map(([id, m]) => ({ id, label: labelOf(id), n: m.n, pass: Math.round(m.pass / m.n * 100), retries: +(m.retries / m.n).toFixed(1), minutes: +(m.ms / m.n / MIN).toFixed(1), tokens: Math.round(m.tokens / m.n) })).sort((a, b) => b.n - a.n);
}
const records = cwd => E.store.get(key.score(cwd), []);

// ——— #18 self-tuning eco ———
function raised(profile) {
  if (profile.effort || !['claude', 'codex'].includes(profile.cli)) return null; // an explicit effort always wins
  return 'high'; // from the CLI's default (medium-class) one step up
}
function ecoMode() { try { return VS?.workspace.getConfiguration('dualcode').get('eco') || 'balanced'; } catch { return 'balanced'; } }

const hooks = {
  async route(ctx) {
    const { step, profile, job, cwd } = ctx;
    job.ext = job.ext || {};
    const x = job.ext.tokens = job.ext.tokens || { steps: [] };
    if (x.budget === undefined && job.mode === 'workflow') x.budget = E ? E.store.get(key.caps(cwd), {}) : {}; // copied onto the job once, at the first step
    if (!E || step?.phase !== 'work' || step.index == null || ecoMode() === 'max') return;
    const kind = job.workflow?.packages?.[step.index]?.kind || 'general';
    const k = aggregate(records(cwd))[profile.id]?.kinds[kind];
    if (!k || k.n < MIN_PKGS || k.pass / k.n >= 0.7) return;
    const effort = raised(profile);
    if (!effort) return;
    ctx.profile = { ...profile, effort };
    x.tuned = x.tuned || {};
    if (!x.tuned[kind]) { x.tuned[kind] = true; E.addLog(cwd, { kind: 'notice', profile: profile.id, text: 'Eco raised effort for ' + kind + ' packages (pass rate ' + Math.round(k.pass / k.n * 100) + '%)' }); }
  },
  async result({ step, profile, job, result, cwd }) {
    if (!E || job.mode === 'direct' || !step) return;
    job.ext = job.ext || {};
    const x = job.ext.tokens = job.ext.tokens || { steps: [] };
    const u = result.usage || {};
    x.steps.push({ phase: step.phase, index: step.index, profile: profile.id, label: profile.label, input: u.input || 0, cacheRead: u.cacheRead || 0, cacheWrite: u.cacheWrite || 0, output: u.output || 0, ms: result.durationMs || 0 });
    if (x.steps.length > 200) x.steps.splice(0, x.steps.length - 200);
    await budgetCheck(job, step, cwd);
  },
  async taskEnd({ job, cwd, cost }) {
    const steps = job.ext?.tokens?.steps;
    if (!E || !steps?.length) return;
    if (cost) cost.breakdown = breakdown(steps);
    const list = records(cwd);
    for (const [i, p] of (job.workflow?.packages || []).entries()) {
      if (!p.by || !(p.status === 'done' || p.failures > 0)) continue;
      const mine = steps.filter(s => s.index === i), id = job.startedAt + '/' + i;
      const at = list.findIndex(r => r.id === id);
      if (at >= 0) list.splice(at, 1);
      list.push({ id, model: p.by, kind: p.kind || 'general', ok: p.status === 'done' && !p.failures, retries: p.failures || 0, ms: mine.reduce((a, s) => a + s.ms, 0), tokens: mine.reduce((a, s) => a + total(s), 0) });
    }
    if (list.length > SCORE_CAP) list.splice(0, list.length - SCORE_CAP);
    await E.store.update(key.score(cwd), list);
  },
  usage: ctx => sample(ctx),
  view({ view, job, cwd }) {
    if (!E || !cwd) return;
    const cfg = E.config(), snaps = E.global.get('accounts:v2', {}), now = view.now;
    const labelOf = id => cfg.profiles.find(p => p.id === id)?.label || id;
    const seen = new Set(), accounts = [], fc = [];
    const samples = E.global.get(key.samples, {});
    for (const p of cfg.profiles) {
      if (!p.enabled || seen.has(p.account) || !snaps[p.account]) continue;
      seen.add(p.account);
      const ws = liveWindows(snaps[p.account], now).filter(w => Number.isFinite(w.usedPercent) && !w.expired);
      if (ws.some(w => w.label === SESSION)) accounts.push({ id: p.account, name: nameOf(p.account, cfg.profiles) });
      if (ws.length) fc.push({ id: p.account, name: nameOf(p.account, cfg.profiles), windows: ws.map(w => ({ label: w.label, pct: w.usedPercent, ...forecast(samples[p.account]?.[w.id] || [], now) })) });
    }
    const agg = aggregate(records(cwd)), chain = cfg.chains.worker || [];
    view.ext.tokens = {
      caps: E.store.get(key.caps(cwd), {}), accounts, forecast: fc,
      budget: budgetStatus(job, snaps, cfg.profiles).map(s => ({ name: s.name, used: Math.round(s.used), cap: s.cap })),
      score: { rows: scoreRows(agg, labelOf), suggestions: suggest(agg, chain, labelOf) }
    };
  }
};

const messages = {
  'budget:set': async (m, ctx) => {
    const cwd = ctx.root();
    if (!cwd) return;
    await ctx.engine.store.update(key.caps(cwd), cleanCaps(m.caps, ctx.engine.config().profiles));
    ctx.pushState();
  }
};

module.exports = { hooks, messages, activate(ctx) { E = ctx.engine; VS = ctx.vscode; }, breakdown, budgetStatus, forecast, aggregate, suggest, cleanCaps };
