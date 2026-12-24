'use strict';
// Prove the tests: a test written with a change should fail without it. After a build step whose check passed and
// that added or changed test files, run the same check on a clean copy of the last commit with only the new test
// files copied in. If it still passes, the tests do not cover the change, and the reviewer is told so.
// Local only (no model calls). Off with "proveTests": false; skipped for big repos and when there is no check command.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { commandArgs } = require('./checks');

const TEST = /(^|\/)(test|tests|__tests__|spec)\/|\.(test|spec)\.[a-z]+$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$/i;
const MAX_TRACKED = 5000, TIMEOUT = 180000;
// NODE_TEST_CONTEXT would make a nested `node --test` report to its parent and always exit 0.
const env = () => { const e = { ...process.env, CI: '1' }; delete e.NODE_TEST_CONTEXT; return e; };
const run = (cwd, bin, args, timeout = 60000) => new Promise(r => execFile(bin, args, { cwd, windowsHide: true, timeout, maxBuffer: 16 << 20, env: env() },
  (e, out, err) => r({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: String(out || '') + String(err || ''), killed: !!e?.killed })));

async function changedTests(cwd) {
  const r = await run(cwd, 'git', ['status', '--porcelain', '-uall', '-z']);
  if (r.code) return [];
  return r.out.split('\0').filter(x => x.length > 3 && !/D/.test(x.slice(0, 2))).map(x => x.slice(3)).filter(f => TEST.test(f) && !f.startsWith('.dualcode/'));
}

// → { proved: bool, files } or null when it could not be tried.
async function prove(cwd, command, files) {
  const args = commandArgs(command);
  if (!args || !files.length) return null;
  const tracked = await run(cwd, 'git', ['ls-files']);
  if (tracked.code || tracked.out.split('\n').length > MAX_TRACKED) return null;
  // Only the tests differ from the last commit (a fix that put the code back as committed): nothing to prove against.
  const st = await run(cwd, 'git', ['status', '--porcelain', '-uall', '-z']);
  const code = st.out.split('\0').filter(x => x.length > 3).map(x => x.slice(3)).filter(f => !TEST.test(f) && !f.startsWith('.dualcode/'));
  if (!st.code && !code.length) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-prove-'));
  const wt = path.join(dir, 'tree');
  try {
    if ((await run(cwd, 'git', ['worktree', 'add', '--detach', '--quiet', wt, 'HEAD'])).code) return null;
    if (fs.existsSync(path.join(cwd, 'node_modules'))) fs.symlinkSync(path.join(cwd, 'node_modules'), path.join(wt, 'node_modules'), 'junction');
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(wt, f)), { recursive: true });
      fs.copyFileSync(path.join(cwd, f), path.join(wt, f));
    }
    const r = await run(wt, args[0], args.slice(1), TIMEOUT);
    if (r.killed) return null;
    return { proved: r.code !== 0, files };
  } finally {
    await run(cwd, 'git', ['worktree', 'remove', '--force', wt]);
    fs.rmSync(dir, { recursive: true, force: true });
    await run(cwd, 'git', ['worktree', 'prune']);
  }
}

async function stepEnd(ctx) {
  const { step, job, cwd, cfg, result } = ctx;
  if (cfg?.proveTests === false || step.phase !== 'work' || ctx.isolated || result?.checkResult?.exit !== 0) return;
  const pkg = job.workflow?.packages?.[step.index];
  if (!pkg?.checkCommand) return;
  const files = await changedTests(cwd);
  let r; try { r = await prove(cwd, pkg.checkCommand, files); } catch { return; }
  if (!r) return;
  pkg.proof = r;
  ctx.log?.({ kind: r.proved ? 'step' : 'warn', index: step.index, text: r.proved
    ? 'Proved: the new tests fail without the change (' + files.length + ' test file' + (files.length > 1 ? 's' : '') + ').'
    : 'The new tests also pass without the change, so they do not prove it: ' + files.slice(0, 4).join(', ') + '.' });
}
function prompt(ctx) {
  const pkg = ctx.job?.workflow?.packages?.[ctx.step?.index];
  if (ctx.step?.phase !== 'review' || !pkg?.proof) return;
  ctx.text += pkg.proof.proved
    ? '\n\nEvidence: the new tests were run on the code before this change and failed there, so they cover the change.'
    : '\n\nEvidence: the new tests (' + pkg.proof.files.join(', ') + ') also pass on the code before this change, so they do not test it. Ask for a test that fails without the change.';
}

// Regression watch: packages built side by side can break each other. With two or more packages, every distinct
// check command runs once more on the finished tree; a failure goes in the report with its last lines.
async function taskEnd({ job, cwd, report, cfg }) {
  const w = job.workflow;
  if (cfg?.regressionWatch === false || w?.phase !== 'done' || ((w.packages || []).length < 2 && !(w.packages || []).some(p => p.checkNarrowed))) return;
  const cmds = [...new Set(w.packages.map(p => p.checkCommand).filter(c => commandArgs(c)))].slice(0, 3);
  for (const c of cmds) {
    const a = commandArgs(c), r = await run(cwd, a[0], a.slice(1), TIMEOUT);
    if (r.killed) continue;
    if (r.code) {
      report.regression = { command: c, tail: r.out.trim().split('\n').slice(-8).join('\n') };
      if (report.confidence) report.confidence = { level: 'low', text: report.confidence.text.replace(/^Confidence \w+/, 'Confidence low') + ', checks fail on the finished tree' };
      return;
    }
  }
}

module.exports = { TEST, prove, changedTests, hooks: { stepEnd, prompt, taskEnd } };
