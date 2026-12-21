'use strict';

// Plan → build → review → final, as a validated state machine. Only validated model output changes
// the checkpoint; raw transcripts never enter it. Pure functions: every transition returns a new state.

const { tierFor } = require('./playbook');

const MAX_FAILURES = 4;
const KINDS = ['code', 'visual', 'docs', 'research'];
const COMPLEXITY = ['routine', 'medium', 'hard'];
const DIFFICULTY = ['easy', 'normal', 'hard'];
const RISK = ['low', 'normal', 'high'];

function text(value, name, max) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Expected ' + name + ' to be text.');
  return value.trim().slice(0, max);
}
function list(value, max = 8, len = 200) {
  return Array.isArray(value) ? value.filter(v => typeof v === 'string' && v.trim()).slice(0, max).map(v => v.trim().slice(0, len)) : [];
}

// roles: { build: [{id,name,does}], check: [...] } custom roles at launch. The snapshot stays with the checkpoint, so a resume
// keeps working even if the settings change meanwhile.
function createWorkflow(goal, { approve, roles } = {}) {
  const pick = k => (Array.isArray(roles?.[k]) ? roles[k].filter(r => r && typeof r.id === 'string' && r.name && r.does).map(({ id, name, does }) => ({ id, name, does })) : []);
  return { version: 2, goal: text(goal, 'goal', 24000), approve: !!approve, roles: { build: pick('build'), check: pick('check') }, phase: 'plan', index: 0, packages: [], result: '',
    summary: '', assumptions: [], risks: [], decisions: [], deferred: [], firstLook: '' };
}

function parallelSpec(item, index) {
  const serial = { scope: null, dependencies: Array.from({ length: index }, (_, i) => i) };
  if (!item || !Array.isArray(item.scope) || !item.scope.length || item.scope.length > 20 ||
      !Array.isArray(item.dependsOn) || !item.dependsOn.every(i => Number.isInteger(i) && i >= 0 && i < index)) return serial;
  if (!item.scope.every(p => typeof p === 'string' && p.length <= 240 &&
      p.split('/').every(part => /^[a-zA-Z0-9_. @+-]+$/.test(part) && part !== '.' && part !== '..'))) return serial;
  return { scope: item.scope, dependencies: [...new Set(item.dependsOn)] };
}

// The check role that should review this package next: only after the built-in reviewer verified it.
function nextCheck(state, pkg) {
  if (!pkg.verified) return null;
  return (state.roles?.check || []).find(r => !(pkg.checked || []).includes(r.id)) || null;
}

function stepId(state, index, phase, pkg) {
  if (!pkg) return phase + (state.finalRepair ? '/repair' : '');
  const check = phase === 'review' ? nextCheck(state, pkg) : null;
  return [index, phase, pkg.failures, state.finalRepair ? 1 : 0].join('/') + (check ? '/c:' + check.id : '');
}

function nextSteps(state, maxParallel = 3) {
  if (state.phase === 'done' || state.phase === 'blocked' || state.phase === 'approve') return [];
  if (state.phase === 'plan' || state.phase === 'final') return [{ id: stepId(state, 0, state.phase), phase: state.phase, role: 'lead' }];
  const ready = [];
  const reserved = new Set();
  for (const [index, pkg] of state.packages.entries()) {
    if (pkg.status === 'done') continue;
    if (!pkg.scope && ready.length) break;
    if (pkg.dependencies.some(i => state.packages[i].status !== 'done')) { if (!pkg.scope) break; continue; }
    if (pkg.scope?.some(p => reserved.has(p.toLowerCase()))) continue;
    const phase = pkg.status === 'review' ? 'review' : 'work';
    const check = phase === 'review' ? nextCheck(state, pkg) : null;
    // A custom builder serves a package until the escalation ladder moves it up (two failures); then normal routing takes over.
    const custom = check ? check.id : phase === 'work' && pkg.role && (pkg.failures || 0) < 2 ? pkg.role : undefined;
    ready.push({ id: stepId(state, index, phase, pkg), phase, index, role: phase === 'review' ? 'reviewer' : tierFor(pkg), ...(custom ? { custom } : {}), ...(check ? { check: true } : {}) });
    if (!pkg.scope || ready.length >= maxParallel) break;
    for (const p of pkg.scope) reserved.add(p.toLowerCase());
  }
  return ready;
}

function parseObject(response) {
  if (response && typeof response === 'object') return response;
  const raw = String(response || '').trim();
  const fenced = raw.match(/```(?:json)?\s*\n([\s\S]*?)\n```/i);
  const candidates = [fenced?.[1], raw];
  // Models sometimes add a sentence around the object; take the outermost braces as a last resort.
  const a = raw.indexOf('{'), b = raw.lastIndexOf('}');
  if (a >= 0 && b > a) candidates.push(raw.slice(a, b + 1));
  for (const c of candidates) {
    if (!c) continue;
    try { const v = JSON.parse(c); if (v && typeof v === 'object' && !Array.isArray(v)) return v; } catch {}
  }
  throw new Error('The model did not return the JSON the step asked for.');
}

function parse(response) {
  const data = parseObject(response);
  if (!Array.isArray(data.packages)) return data;
  return { ...data, packages: data.packages.map(item => {
    if (item?.edits === undefined) return item;
    if (!Array.isArray(item.edits) || item.edits.length > 8) throw new Error('Expected up to 8 edits.');
    const edits = item.edits.map(e => ({ file: text(e?.file, 'edit file', 240), change: text(e?.change, 'edit change', 400) }));
    return { ...item, edits };
  }) };
}

function addUnique(target, items, max) {
  for (const i of items) if (!target.includes(i)) target.push(i);
  if (target.length > max) target.splice(0, target.length - max);
}

function advance(state, response, step) {
  if (!step || state.phase === 'done' || state.phase === 'blocked') throw new Error('Workflow has stopped.');
  const index = step.index ?? 0;
  const current = step.phase === 'work' || step.phase === 'review' ? state.packages[index] : null;
  const phase = current ? (current.status === 'review' ? 'review' : 'work') : state.phase;
  if (current?.status === 'done' || stepId(state, index, phase, current) !== step.id) throw new Error('Stale workflow response.');
  const data = parse(response);
  const s = JSON.parse(JSON.stringify(state));
  if (Object.hasOwn(data, 'blocked')) {
    s.blockedAt = { index, phase };
    s.result = text(data.blocked, 'blocked', 1000);
    s.phase = 'blocked';
    return s;
  }
  addUnique(s.decisions, list(data.decisions), 24);
  addUnique(s.deferred, list(data.deferred), 24);
  const p = s.packages[index];
  function reject(evidence) {
    p.review = evidence;
    p.verified = false; p.checked = []; p.notes = [];
    if (++p.failures >= MAX_FAILURES) { s.blockedAt = { index, phase: 'work' }; s.phase = 'blocked'; s.result = p.review; }
    else p.status = 'work';
  }
  switch (phase) {
    case 'plan': {
      if (!Array.isArray(data.packages) || !data.packages.length || data.packages.length > 8) throw new Error('Expected 1–8 packages.');
      s.summary = typeof data.summary === 'string' ? data.summary.trim().slice(0, 1200) : '';
      s.assumptions = list(data.assumptions);
      s.risks = list(data.risks);
      s.packages = data.packages.map((item, i) => {
        const brief = { ...parallelSpec(item, i), kind: KINDS.includes(item?.kind) ? item.kind : 'code',
          complexity: COMPLEXITY.includes(item?.complexity) ? item.complexity : 'routine',
          difficulty: DIFFICULTY.includes(item?.difficulty) ? item.difficulty : 'normal', risk: RISK.includes(item?.risk) ? item.risk : 'normal', status: 'work', failures: 0, report: '', review: '', by: '', verified: false, checked: [], notes: [] };
        // Only a custom builder role that exists is kept; anything else routes normally.
        if (typeof item?.role === 'string' && (s.roles?.build || []).some(r => r.id === item.role)) brief.role = item.role;
        for (const key of ['goal', 'files', 'exclude', 'check']) brief[key] = text(item?.[key] ?? (key === 'exclude' ? 'Nothing else.' : undefined), key, 400);
        if (item.edits?.length) brief.edits = item.edits;
        if (typeof item.checkCommand === 'string' && item.checkCommand.length <= 400) brief.checkCommand = item.checkCommand;
        return brief;
      });
      s.phase = s.approve && !s.approved ? 'approve' : 'work';
      break;
    }
    case 'work':
      p.report = text(data.report, 'report', 1000);
      p.status = 'review';
      p.by = step.profile || p.by;
      p.checkResult = step.checkResult;
      if (p.checkResult?.exit) reject('Done-check failed (exit ' + p.checkResult.exit + ').\n' + p.checkResult.tail.slice(0, 1000));
      break;
    case 'review': {
      if (typeof data.pass !== 'boolean') throw new Error('Expected a boolean pass verdict.');
      const evidence = text(data.evidence, 'evidence', 1000);
      const check = step.check ? (state.roles?.check || []).find(r => r.id === step.custom) : null;
      if (data.pass) {
        if (check) { p.checked = [...(p.checked || []), check.id]; p.notes = [...(p.notes || []), { id: check.id, name: check.name, evidence }]; }
        else { p.review = evidence; p.verified = true; p.checked = []; p.notes = []; }
        if (!nextCheck(s, p)) p.status = 'done';
        break;
      }
      reject(check ? check.name + ': ' + evidence : evidence);
      break;
    }
    case 'final':
      if (typeof data.pass !== 'boolean') throw new Error('Expected a boolean final verdict.');
      s.result = text(data.report, 'report', 5000);
      if (Array.isArray(data.memory)) s.memory = data.memory.filter(x => typeof x === 'string').map(x => x.replace(/\s+/g, ' ').trim().slice(0, 200)).filter(Boolean).slice(0, 5);
      if (typeof data.firstLook === 'string') s.firstLook = data.firstLook.trim().slice(0, 600);
      if (!data.pass && Number.isInteger(data.repair) && s.packages[data.repair] && !s.finalRepair) {
        const repair = s.packages[data.repair];
        repair.review = s.result.slice(0, 1000);
        repair.status = 'work'; repair.verified = false; repair.checked = []; repair.notes = [];
        repair.failures = Math.max(repair.failures, 2);
        s.finalRepair = true;
        s.phase = 'work';
      } else {
        s.phase = data.pass ? 'done' : 'blocked';
        if (!data.pass) s.blockedAt = { index, phase };
      }
      break;
  }
  if (s.packages.length && s.phase !== 'blocked' && s.phase !== 'done' && s.phase !== 'approve') {
    const pending = s.packages.findIndex(pkg => pkg.status !== 'done');
    s.index = pending < 0 ? s.packages.length : pending;
    s.phase = pending < 0 ? 'final' : s.packages[pending].status;
  }
  return s;
}

// After an explicit resume, a blocked workflow continues at the step that blocked, keeping all evidence.
function resumeWorkflow(state) {
  if (state.phase !== 'blocked' || !state.blockedAt) return state;
  const s = JSON.parse(JSON.stringify(state));
  s.phase = s.blockedAt.phase;
  s.index = s.blockedAt.index;
  if (s.phase === 'work' || s.phase === 'review') {
    const pkg = s.packages[s.index];
    if (pkg) { pkg.status = s.phase; if (pkg.failures >= MAX_FAILURES) pkg.failures = MAX_FAILURES - 1; }
    else s.phase = 'plan';
  }
  delete s.blockedAt;
  return s;
}

// The plan waits for the user: approve starts building, revise sends their notes back to the lead.
function approvePlan(state) {
  if (state.phase !== 'approve') return state;
  return { ...JSON.parse(JSON.stringify(state)), phase: 'work', approved: true, index: 0 };
}

function revisePlan(state, notes) {
  if (state.phase !== 'approve') return state;
  const s = JSON.parse(JSON.stringify(state));
  s.revisions = [...(s.revisions || []), text(notes, 'notes', 2000)].slice(-3);
  s.phase = 'plan'; s.index = 0; s.packages = []; s.summary = '';
  return s;
}

function progress(state) {
  const total = state.packages.length;
  const done = state.packages.filter(p => p.status === 'done').length;
  return { total, done, phase: state.phase };
}

module.exports = { createWorkflow, nextSteps, advance, resumeWorkflow, approvePlan, revisePlan, parse, progress, MAX_FAILURES };
