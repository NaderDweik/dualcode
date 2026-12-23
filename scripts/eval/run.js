#!/usr/bin/env node
'use strict';
// DualCode eval: runs each task in scripts/eval/tasks.js in a fresh git repo with your connected CLIs, then checks the
// result with a command (or, for questions, a pattern on the answer). Prints pass/fail, time and tokens per task and
// saves a JSON report, so a change to routing or prompts can be compared run to run.
//   node scripts/eval/run.js [task-id ...] [--eco eco|balanced|max] [--keep]
// This uses your plans (it is real work), so run it on purpose. Nothing here spends money on its own.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), cp = require('node:child_process');
const BIN = path.join(__dirname, '..', '..', 'bin', 'dualcode.js');
const args = process.argv.slice(2), keep = args.includes('--keep'), eco = args[args.indexOf('--eco') + 1];
const pick = args.filter(a => !a.startsWith('--') && a !== eco);
const tasks = require('./tasks').filter(t => !pick.length || pick.includes(t.id));

function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-eval-' + t.id + '-'));
  for (const [f, body] of Object.entries(t.files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), body); }
  const g = a => cp.execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  g(['init', '-q']); g(['add', '-A']); g(['-c', 'user.email=eval@dualcode.local', '-c', 'user.name=eval', 'commit', '-qm', 'fixture']);
  return dir;
}

(async () => {
  const rows = [];
  for (const t of tasks) {
    const dir = repo(t), t0 = Date.now();
    const r = cp.spawnSync(process.execPath, [BIN, '--json', ...(eco ? ['--eco', eco] : []), t.prompt], { cwd: dir, encoding: 'utf8', maxBuffer: 64 << 20, timeout: 20 * 60000, env: { ...process.env, NO_COLOR: '1' } });
    const entries = String(r.stdout || '').split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const last = [...entries].reverse().find(e => ['result', 'blocked', 'agent', 'answer'].includes(e.kind));
    let pass = false, why = '';
    if (Array.isArray(t.verify)) { const v = cp.spawnSync(t.verify[0], t.verify.slice(1), { cwd: dir, encoding: 'utf8', timeout: 120000, env: { ...process.env, NODE_TEST_CONTEXT: '' } }); pass = v.status === 0; why = pass ? '' : (v.stderr || v.stdout).trim().split('\n').slice(-2).join(' ').slice(0, 160); }
    else { const text = entries.filter(e => e.kind === 'agent' || e.kind === 'answer' || e.kind === 'result').map(e => e.text).join('\n'); pass = t.verify.answer.test(text); why = pass ? '' : 'answer did not match'; }
    const tokens = entries.reduce((n, e) => n + (e.cost?.tokens || 0), 0) || last?.cost?.tokens || 0;
    rows.push({ id: t.id, kind: t.kind, pass, ms: Date.now() - t0, tokens, outcome: last?.kind || 'none', why });
    console.log((pass ? 'PASS ' : 'FAIL ') + t.id.padEnd(18) + String(Math.round((Date.now() - t0) / 1000) + 's').padStart(6) + String(tokens ? Math.round(tokens / 1000) + 'k' : '—').padStart(8) + (why ? '  ' + why : ''));
    if (!keep) fs.rmSync(dir, { recursive: true, force: true }); else console.log('     kept ' + dir);
  }
  const passed = rows.filter(r => r.pass).length;
  console.log('\n' + passed + '/' + rows.length + ' passed · ' + Math.round(rows.reduce((n, r) => n + r.ms, 0) / 1000) + 's · ' + Math.round(rows.reduce((n, r) => n + r.tokens, 0) / 1000) + 'k tokens');
  const out = path.join(process.env.DUALCODE_HOME || path.join(os.homedir(), '.dualcode'), 'evals');
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.json');
  fs.writeFileSync(file, JSON.stringify({ at: Date.now(), version: require('../../package.json').version, eco: eco || 'default', rows }, null, 2));
  console.log('Saved ' + file);
  process.exitCode = passed === rows.length ? 0 : 1;
})();
