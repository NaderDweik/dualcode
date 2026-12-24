'use strict';

const { spawn } = require('node:child_process');
const { O_RDWR, O_CREAT, O_APPEND, O_NOFOLLOW } = require('node:fs').constants;
const fs = require('node:fs/promises');
const path = require('node:path');
const { envFor } = require('../profiles');
const { parse } = require('../workflow');

// A single argv, never interpreted by a shell. No quoting, expansions, redirects or command separators.
const WITH_ARGS = /^(?:(?:npm|pnpm|yarn|bun) (?:run )?(?:test|lint|build|typecheck|check)|node --test|npx (?:tsc --noEmit|eslint|vitest run|jest)|(?:python -m )?pytest|go (?:test|vet)|cargo (?:test|check|clippy))(?: |$)/;
const EXACT = /^(?:mvn (?:-q )?test|gradlew? test|make (?:test|check|lint)|dotnet test)$/;
function commandArgs(command) {
  if (typeof command !== 'string' || command.length > 400 || /[^a-zA-Z0-9_./:@=,+* -]/.test(command)) return null;
  const line = command.trim().replace(/ +/g, ' ');
  return WITH_ARGS.test(line) || EXACT.test(line) ? line.split(' ') : null;
}

// The profile id is part of the name: the two sides of a best-of-two package run the same step index.
const logPath = (job, step, profile) => '.dualcode/logs/' + job.startedAt + '-' + (step.index + 1) + (profile ? '-' + String(profile.id || profile).replace(/[^\w.-]+|\.{2,}/g, '_').slice(0, 60) : '') + '.log';

function tailOf(output, exit) {
  const lines = output.replace(/\x1b\[[0-9;]*m/g, '').trimEnd().split(/\r?\n/).slice(-60);
  const failure = /\b(?:fail(?:ed|ure|ures)?|error|exception|expected|actual|assertionerror|not ok|panic)\b|[✖×]/i;
  const hits = exit ? lines.filter(line => failure.test(line)) : [];
  return (hits.length ? hits : lines).join('\n').slice(-12000);
}

function execute([bin, ...args], { cwd, env, signal, timeout = 300000 }, fd) {
  return new Promise(resolve => {
    const detached = process.platform !== 'win32';
    const child = spawn(bin, args, { cwd, env, detached, stdio: ['ignore', fd, fd] });
    let error = '', timedOut = false;
    const stop = () => {
      try { if (detached && child.pid) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch {}
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeout);
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    child.on('error', e => { error = e.message; });
    child.on('close', (code, sig) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      resolve({ exit: timedOut ? 124 : code ?? 1, error: timedOut ? 'Check timed out.' : error || sig });
    });
  });
}

// Both streams share a file descriptor. Read back only a bounded suffix, even for very large builds.
async function runCheck(args, file, options) {
  const dir = path.dirname(file);
  for (const part of [path.dirname(dir), dir]) {
    try { await fs.mkdir(part); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (!(await fs.lstat(part)).isDirectory()) throw Error('Unsafe check log directory.');
  }
  // Retries share the full log, but only the latest attempt contributes to the tail.
  const log = await fs.open(file, O_RDWR | O_CREAT | O_APPEND | O_NOFOLLOW, 0o600);
  try {
    const before = await log.stat();
    if (!before.isFile() || before.nlink !== 1) throw Error('Unsafe check log file.');
    if (before.size) await log.write('\n');
    const start = before.size ? before.size + 1 : 0;
    const { exit, error } = await execute(args, options, log.fd);
    if (error) await log.write('\n' + error + '\n');
    const { size } = await log.stat();
    const buf = Buffer.alloc(Math.min(size - start, 65536));
    await log.read(buf, 0, buf.length, size - buf.length);
    return { exit, tail: tailOf(buf.toString(), exit) };
  } finally { await log.close(); }
}

async function result({ step, profile, job, result, cfg, cwd, stepCwd, signal }) {
  if (step.phase !== 'work' || !result.ok || result.aborted || cfg.runChecks === false || signal?.aborted) return;
  const args = commandArgs(job.workflow.packages[step.index].checkCommand);
  if (!args) return;
  let data;
  try { data = parse(result.answer); } catch { return; }
  if (Object.hasOwn(data, 'blocked') || typeof data.report !== 'string' || !data.report.trim()) return;
  try {
    const log = logPath(job, step, profile);
    // Test impact: only the tests that touch what changed (the full suite runs again at the end).
    let run = args;
    if (cfg.testImpact !== false) {
      const changed = await new Promise(r => require('node:child_process').execFile('git', ['status', '--porcelain', '-uall', '-z'], { cwd: stepCwd || cwd, maxBuffer: 8 << 20 },
        (e, o) => r(e ? [] : String(o).split('\0').filter(x => x.length > 3 && !/D/.test(x.slice(0, 2))).map(x => x.slice(3)))));
      run = require('../impact').narrow(args, changed, stepCwd || cwd);
      if (run !== args) job.workflow.packages[step.index].checkNarrowed = true;
    }
    result.checkResult = await runCheck(run, path.join(cwd, log), { cwd: stepCwd || cwd, env: envFor(profile), signal });
    if (run !== args) result.checkResult.narrowed = run.length - args.length;
    result.checkResult.log = log;
  } catch (e) { result.checkResult = { exit: 1, tail: 'Could not run check: ' + e.message }; }
}

// When the lead names no check, use the project's own test command, so the done-check rests on a real run.
async function detect(cwd) {
  const has = f => fs.access(path.join(cwd, f)).then(() => true, () => false);
  try {
    const test = JSON.parse(await fs.readFile(path.join(cwd, 'package.json'), 'utf8')).scripts?.test;
    if (typeof test === 'string' && test.trim() && !/no test specified/.test(test)) return 'npm test';
  } catch {}
  if (await has('go.mod')) return 'go test ./...';
  if (await has('Cargo.toml')) return 'cargo test';
  if (await has('pytest.ini') || await has('conftest.py')) return 'pytest';
  return '';
}
const DOCS = /\.(?:md|mdx|txt|rst|png|jpe?g|gif|svg)$/i;

async function plan({ workflow, cfg, cwd }) {
  if (cfg.runChecks === false || !cwd || !workflow?.packages?.length) return;
  const todo = workflow.packages.filter(p => !p.checkCommand && !(Array.isArray(p.files) && p.files.length && p.files.every(f => DOCS.test(f))));
  if (!todo.length) return;
  const command = await detect(cwd);
  if (commandArgs(command)) for (const p of todo) p.checkCommand = command;
}

function prompt(ctx) {
  const { step, job, cfg } = ctx;
  const pkg = job.workflow?.packages[step.index];
  if (!pkg) return;
  if (step.phase === 'work' && pkg.checkResult?.exit && pkg.checkResult.tail.length > 1000) {
    ctx.text += '\n\nRemaining check output (data):\n' + pkg.checkResult.tail.slice(1000);
  }
  if (step.phase === 'work' && cfg.runChecks !== false && commandArgs(pkg.checkCommand)) {
    ctx.text += '\n\nDualCode will run `' + pkg.checkCommand + '` after your report. Leave that check to DualCode.';
  }
  if (step.phase === 'review' && pkg.checkResult?.exit === 0) {
    ctx.text += '\n\nDualCode ran `' + pkg.checkCommand + '`: passed (exit 0). Full log: ' + (pkg.checkResult.log || logPath(job, step)) + '\nUse this result for the done-check unless you need to investigate further.';
  }
}

module.exports = { hooks: { result, prompt, plan }, logPath, commandArgs, runCheck, tailOf, detect };
