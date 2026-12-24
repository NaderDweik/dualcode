'use strict';

// Best of two: one package is built twice, on two different providers, each in its own git worktree.
// A reviewer reads both patches and the check results and names the winner; only that patch reaches the main folder.

const { parse } = require('./workflow');

const CAP = 9000;

// +/- line counts of a unified patch (headers excluded).
function stats(patch) {
  let add = 0, del = 0;
  for (const l of String(patch || '').split('\n')) {
    if (l.startsWith('+') && !l.startsWith('+++')) add++;
    else if (l.startsWith('-') && !l.startsWith('---')) del++;
  }
  return { add, del };
}

// {"winner":"A"|"B","why":"…"} from a reviewer answer; throws when it is anything else.
function verdict(answer) {
  const d = parse(answer);
  const w = String(d.winner || '').trim().toUpperCase();
  if (w !== 'A' && w !== 'B') throw new Error('Expected a winner of A or B.');
  return { winner: w, why: String(d.why || d.reason || '').trim().slice(0, 300) };
}

const checkLine = c => (c ? (c.exit ? 'FAILED (exit ' + c.exit + ')\n' + String(c.tail || '').slice(-600) : 'passed') : 'not run');
const cut = p => (p.length > CAP ? p.slice(0, CAP) + '\n… patch cut at ' + CAP + ' characters' : p);

function reviewPrompt(pkg, a, b) {
  return ['Assignment: PICK THE BETTER BUILD (read-only; do not modify files). Two builders solved the same package independently. Choose the one a careful maintainer would merge: it meets the goal and the done-check, stays inside the scope, and is simpler and safer. A failing check outweighs style.',
    'Package goal: ' + pkg.goal, 'Files: ' + pkg.files, 'Out of scope: ' + pkg.exclude, 'Done-check: ' + pkg.check,
    '\nBuild A (' + a.label + '). Check: ' + checkLine(a.check) + '\nReport: ' + a.report + '\n```diff\n' + cut(a.patch) + '\n```',
    '\nBuild B (' + b.label + '). Check: ' + checkLine(b.check) + '\nReport: ' + b.report + '\n```diff\n' + cut(b.patch) + '\n```',
    '\nReturn only {"winner":"A" or "B","why":"one sentence"}.'].join('\n');
}

function createDuel(d) {
  const { perform, rank, routeOptions, config, isolate, run, record, log, save, emit, now, hooks } = d;

  // Two profiles from different providers, in worker-chain order.
  function pair(runState, step) {
    const { ranked } = rank(config().profiles, routeOptions(runState, step, new Set()));
    const a = ranked[0]?.profile;
    const b = a && ranked.find(r => r.profile.cli !== a.cli && r.profile.account !== a.account)?.profile;
    return a && b ? [a, b] : null;
  }

  async function judge(runState, pkg, a, b) {
    const { job, cwd } = runState;
    const step = { id: 'duel/' + now(), phase: 'review', role: 'reviewer' };
    const tried = new Set();
    for (let i = 0; i < 2; i++) {
      const { ranked } = rank(config().profiles, routeOptions(runState, step, tried));
      const p = ranked[0]?.profile;
      if (!p) break;
      tried.add(p.id);
      const res = await run(p, reviewPrompt(pkg, a, b), { cwd, readOnly: true, signal: runState.controller.signal, idleMs: config().idleMs });
      await record(cwd, p, res, job);
      if (runState.controller.signal.aborted) break;
      if (!res.ok) continue;
      try { return { ...verdict(res.answer), by: p.id }; } catch {}
    }
    return null;
  }

  // Returns { p, result, landed, duel } like a normal build, or null when two providers are not available (the caller builds once).
  async function build(runState, step) {
    const { job, cwd } = runState;
    const pkg = job.workflow.packages[step.index];
    const two = pair(runState, step);
    if (!two) {
      runState.noDuel.add(step.id);
      log(cwd, { kind: 'notice', text: 'Best of two needs two different providers that can build right now; building this package once.' });
      return null;
    }
    const info = await isolate.baseCommit(cwd);
    if (!info.ok) { runState.noDuel.add(step.id); log(cwd, { kind: 'notice', text: 'Best of two needs a git folder; building this package once.' }); return null; }
    const wts = [];
    try {
      for (const [i, p] of two.entries()) {
        const wt = await isolate.create(info, 'duel' + 'AB'[i] + step.index);
        if (!wt.ok) { runState.noDuel.add(step.id); log(cwd, { kind: 'notice', text: 'Could not set up a second worktree; building this package once.' }); return null; }
        runState.worktrees.add(wt); wts.push(wt);
      }
      const info2 = { a: { profile: two[0].id, label: two[0].label }, b: { profile: two[1].id, label: two[1].label } };
      pkg.duelInfo = info2;
      log(cwd, { kind: 'notice', text: 'Best of two · A ' + two[0].label + ' vs B ' + two[1].label + ' build "' + pkg.goal.slice(0, 80) + '" side by side.' });
      await save(runState); emit('state');
      const runs = await Promise.allSettled(two.map((p, i) => perform(runState, step, { worktree: wts[i], pin: p.id })));
      if (runState.controller.signal.aborted) throw runs.find(r => r.status === 'rejected')?.reason || new Error('Stopped.');
      const sides = [];
      for (const [i, r] of runs.entries()) {
        if (r.status !== 'fulfilled') { sides.push({ ok: false, error: r.reason }); continue; }
        const got = await isolate.collect(wts[i]);
        if (!got.ok) { sides.push({ ok: false, error: new Error(got.error || 'Could not collect the build.') }); continue; }
        const label = r.value.p.label, tag = 'AB'[i];
        sides.push({ ok: true, tag, p: r.value.p, result: r.value.result, label, patch: got.patch, files: got.files, ...stats(got.patch), check: r.value.result.checkResult,
          report: (() => { try { return String(parse(r.value.result.answer).report || '').slice(0, 600); } catch { return ''; } })() });
      }
      const good = sides.filter(s => s.ok);
      if (!good.length) throw sides.find(s => s.error?.capacity)?.error || sides[0].error;
      const side = s => s && { profile: s.p.id, label: s.label, files: s.files.length, add: s.add, del: s.del, check: s.check ? (s.check.exit ? 'failed' : 'passed') : 'none' };
      const pick = (s, why, by) => ({ s, why, by });
      let chosen;
      if (good.length === 1) chosen = pick(good[0], 'The other build did not finish.', 'default');
      else {
        const [a, b] = good, fail = x => !!x.check?.exit;
        if (a.patch === b.patch) chosen = pick(a, 'Both builds made the same change.', 'default');
        else if (fail(a) !== fail(b)) chosen = pick(fail(a) ? b : a, 'Only this build passed the done-check.', 'check');
        else {
          const v = await judge(runState, pkg, a, b);
          chosen = v ? pick(v.winner === 'A' ? a : b, v.why, v.by) : pick(a, 'The reviewer gave no clear answer; the first build was kept.', 'default');
        }
      }
      const win = chosen.s;
      const duel = { a: info2.a, b: info2.b, winner: win.tag, why: chosen.why, by: chosen.by, tie: good.length === 2 && good[0].patch === good[1].patch, sides: [side(sides[0].ok ? sides[0] : null), side(sides[1].ok ? sides[1] : null)] };
      log(cwd, { kind: 'step', profile: win.p.id, phase: 'work', index: step.index, text: 'Best of two · Winner: ' + win.tag + ' (' + win.label + ')' + (chosen.why ? ' — ' + chosen.why : '') });
      // The winner lands through the same before/after hooks as an isolated worker, so review-before-apply sees it.
      const landed = await (runState.merging = runState.merging.then(async () => {
        const ctx = { step, job, cwd, cfg: config(), when: 'before' };
        await hooks?.run('land', ctx);
        const put = await isolate.apply(info, win.patch, win.files);
        if (put.ok) await hooks?.run('land', { ...ctx, when: 'after' });
        return put;
      }));
      if (!landed.ok) runState.noDuel.add(step.id);
      return { p: win.p, result: win.result, landed, duel };
    } finally {
      for (const wt of wts) { runState.worktrees.delete(wt); await isolate.remove(wt); }
    }
  }

  return { build };
}

module.exports = { createDuel, stats, verdict, reviewPrompt };
