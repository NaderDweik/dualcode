'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { stablePrefix, workflowPrompt, directPrompt, SAFETY, CONTRACTS } = require('../src/playbook');
const { contextLimit, shouldRollover, changedFiles, snapshotTree, diffSnapshots, undoRecord } = require('../src/continuity');
const { hooks } = require('../src/features/tools');
const { ADAPTERS } = require('../src/adapters');
const { envFor } = require('../src/profiles');
const { commandArgs, tailOf, runCheck } = require('../src/features/checks');
const overhead = require('../src/features/overhead');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-eco-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('the same role shares every byte through project rules across packages, recovery and chat turns', () => {
  const rules = { role: 'worker', projectRules: 'Project style', extraRules: 'Team preferences' };
  const prefix = stablePrefix(rules);
  assert.ok(prefix.indexOf('Quality:') < prefix.indexOf(SAFETY.text));
  assert.ok(prefix.indexOf(SAFETY.text) < prefix.indexOf('Role: WORKER'));
  assert.ok(prefix.endsWith('Project style'));
  for (const i of [1, 2]) {
    const text = workflowPrompt({ ...rules, phase: 'work', packet: JSON.stringify({ index: i }), pkg: { kind: i === 1 ? 'visual' : 'code' }, recovery: i === 1 ? 'Retry' : '' });
    assert.equal(text.split('\n\nCheckpoint data')[0], prefix);
    const chat = directPrompt({ ...rules, request: 'Question ' + i, handoff: 'Notes ' + i, recovery: 'Retry ' + i });
    assert.equal(chat.split('\n\nHandoff')[0], stablePrefix({ ...rules, direct: true }));
  }
  assert.match(CONTRACTS.plan, /If the done-check is a command, put it in checkCommand/);
});

function routed(cli, cfg, role = 'reviewer', custom) {
  const profile = { cli, env: { KEEP: 'ok' } };
  const ctx = { profile, cfg, step: { role, custom } };
  hooks.route(ctx);
  assert.deepEqual(profile, { cli, env: { KEEP: 'ok' } });
  return { args: ADAPTERS[cli].args(ctx.profile, { session: 'resume-id', readOnly: true }), env: envFor(ctx.profile) };
}

test('output guidance and per-CLI limits follow the dial, including resumed sessions', () => {
  for (const [eco, chars, tokens] of [[undefined, '30000', 8000], ['eco', '12000', 3000], ['max', undefined, undefined]]) {
    const { env } = routed('claude', { eco });
    assert.equal(env.KEEP, 'ok');
    assert.equal(env.BASH_MAX_OUTPUT_LENGTH, chars ?? process.env.BASH_MAX_OUTPUT_LENGTH);
    const { args } = routed('codex', { eco });
    if (tokens) assert.ok(args.join(' ').includes('-c tool_output_token_limit=' + tokens));
    else assert.doesNotMatch(args.join(' '), /tool_output_token_limit/);
    for (const phase of ['plan', 'work', 'review', 'final', 'direct']) {
      const ctx = { text: 'Prompt', cfg: { eco }, step: { phase } };
      hooks.prompt(ctx);
      assert.equal(ctx.text.includes('Long command output: redirect it to .dualcode/out/<name>.log and read only what you need with grep -n / tail.'), eco !== 'max' && ['work', 'review'].includes(phase));
    }
  }
});

test('MCP flags honour role defaults, custom roles and explicit empty lists', () => {
  for (const [cfg, roles] of [[{}, ['lead', 'worker', 'supervisor']], [{ eco: 'eco' }, ['lead']], [{ eco: 'max' }, null],
    [{ eco: 'max', mcpForRoles: [] }, []], [{ mcpForRoles: ['reviewer', 'docs'] }, ['reviewer', 'docs']]]) {
    for (const role of ['lead', 'worker', 'supervisor', 'reviewer', 'docs']) {
      const args = cli => routed(cli, cfg, role === 'docs' ? 'worker' : role, role === 'docs' ? role : undefined).args.join(' ');
      const off = roles !== null && !roles.includes(role);
      assert.equal(args('claude').includes('--strict-mcp-config --mcp-config {"mcpServers":{}}'), off);
      assert.equal(args('codex').includes('-c mcp_servers={}'), off);
    }
  }
});

test('rollover follows the model window until an explicit token limit overrides it', () => {
  const p = { id: 'small', cli: 'claude', contextWindow: 1000 };
  for (const [eco, limit] of [['eco', 550], ['balanced', 650], [undefined, 650], ['max', 750]]) {
    assert.equal(contextLimit(p, 0, eco), limit);
    const native = { id: 's', profile: p.id, contextTokens: limit };
    assert.equal(shouldRollover(native, p, undefined, eco), true);
    assert.equal(shouldRollover({ ...native, contextTokens: limit - 1 }, p, 0, eco), false);
    assert.equal(shouldRollover(native, p, 900, eco), false);
  }
  assert.equal(contextLimit({ cli: 'claude' }), 130000);
});

test('only single supported commands become argv', () => {
  for (const line of ['npm test -- --grep router', 'pnpm run typecheck', 'yarn check', 'bun run build', 'node --test test/core.test.js',
    'npx tsc --noEmit', 'npx eslint .', 'npx vitest run', 'npx jest -i', 'pytest example.py', 'python -m pytest -q',
    'go test ./...', 'go vet ./...', 'cargo test', 'cargo check', 'cargo clippy --all', 'mvn test', 'mvn -q test',
    'gradle test', 'gradlew test', 'make test', 'make check', 'make lint', 'dotnet test']) assert.deepEqual(commandArgs(line), line.split(' '));
  for (const line of ['npm test:publish', 'node --test-only', 'npm install', 'npx tsc', 'npx vitest', 'make test deploy', 'mvn -q test deploy',
    'pytestx', 'node script.js', 'sudo npm test', 'npm test ' + 'a'.repeat(400), null,
    ...[';', '&', '&&', '||', '|', '>', '<', '`', '$(', '(', ')', '\n', '\r', '\0'].map(s => 'npm test ' + s + ' bad')]) assert.equal(commandArgs(line), null);
});

test('checks log both streams, bound the tail and stop on timeout', async t => {
  const dir = temp(t), file = path.join(dir, '.dualcode/logs/1-1.log');
  const opts = { cwd: dir, env: { ...process.env, CHECK_LABEL: 'fixture' } };
  const got = await runCheck([process.execPath, '-e', "console.log(process.env.CHECK_LABEL, 'x'.repeat(90000)); console.error('error: failed expectation'); process.exitCode=2"], file, opts);
  assert.deepEqual(got, { exit: 2, tail: 'error: failed expectation' });
  assert.match(fs.readFileSync(file, 'utf8'), /^fixture x{90000}\nerror: failed expectation/);
  const lines = Array.from({ length: 100 }, (_, i) => String(i));
  assert.equal(tailOf(lines.join('\n') + '\n', 0), lines.slice(-60).join('\n'));
  const timeout = await runCheck([process.execPath, '-e', 'setInterval(()=>{},1000)'], file, { ...opts, timeout: 50 });
  assert.equal(timeout.exit, 124);
  assert.match(timeout.tail, /timed out/);
});

test('recovery, snapshots, changed files and undo exclude everything under .dualcode', async t => {
  const cwd = temp(t);
  execFileSync('git', ['init', '-q'], { cwd, stdio: 'ignore' });
  const before = await snapshotTree(cwd);
  for (const f of ['.dualcode/logs/check.log', '.dualcode/out/build.log', '.dualcode/RULES.md', 'real.txt']) {
    fs.mkdirSync(path.dirname(path.join(cwd, f)), { recursive: true });
    fs.writeFileSync(path.join(cwd, f), 'data');
  }
  const after = await snapshotTree(cwd);
  assert.deepEqual(await changedFiles(cwd), ['?? real.txt']);
  assert.deepEqual(Object.keys(after.files), ['real.txt']);
  const files = diffSnapshots(before, after);
  assert.deepEqual(undoRecord(before, after, files).files.map(f => f.path), ['real.txt']);
});

test('overhead estimates only named instruction files and counts only server declarations', async t => {
  const cwd = temp(t), home = temp(t);
  fs.mkdirSync(path.join(home, '.codex'));
  fs.mkdirSync(path.join(home, '.claude'));
  const names = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', '~/.claude/CLAUDE.md', '~/.codex/AGENTS.md'];
  for (const name of names) fs.writeFileSync(name.startsWith('~') ? path.join(home, name.slice(2)) : path.join(cwd, name), '123456789');
  fs.writeFileSync(path.join(cwd, '.mcp.json'), '{"mcpServers":{"one":{},"two":{}}}');
  fs.writeFileSync(path.join(home, '.codex/config.toml'), '[mcp_servers.demo]\n[mcp_servers.demo.env]\n# [mcp_servers.skip]\n[mcp_servers."with.dot"] # active\nsecret="private"');
  assert.deepEqual(overhead.estimate(cwd, home), { files: names.map(name => ({ name, tokens: 3 })), project: 2, codex: 2 });
  const auth = path.join(home, '.codex/auth.json');
  fs.writeFileSync(auth, 'private');
  fs.unlinkSync(path.join(cwd, 'AGENTS.md'));
  fs.symlinkSync(auth, path.join(cwd, 'AGENTS.md'));
  fs.writeFileSync(path.join(cwd, '.mcp.json'), '{');
  const data = overhead.estimate(cwd, home);
  assert.equal(data.files.length, 4);
  assert.equal(data.project, 0);
  const opened = [];
  const ctx = { root: () => cwd, vscode: { Uri: { file: x => x }, window: { showTextDocument: x => opened.push(x) } }, post() {} };
  for (const name of ['../secret', 'AGENTS.md', '~/.codex/auth.json', 'CLAUDE.md']) await overhead.messages.openInstruction({ name }, ctx);
  assert.deepEqual(opened, [path.join(cwd, 'CLAUDE.md')]);
});

test('view caches estimates for five minutes and the panel opens only the chosen row', t => {
  const cwd = temp(t), view = { ext: {} };
  t.mock.method(os, 'homedir', () => cwd);
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const update = () => { overhead.hooks.view({ view, cwd }); return view.ext.overhead.files[0].tokens; };
  fs.writeFileSync(path.join(cwd, 'CLAUDE.md'), '1234');
  assert.equal(update(), 1);
  fs.writeFileSync(path.join(cwd, 'CLAUDE.md'), 'x'.repeat(8001));
  now = 299999;
  assert.equal(update(), 1);
  now++;
  assert.equal(update(), 2001);
  const sandbox = { window: {} }, sent = [];
  const load = name => vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../media', name), 'utf8'), sandbox);
  load('dc.js');
  const dc = sandbox.DC = sandbox.window.DC;
  dc.api = { esc: v => String(v).replaceAll('<', '&lt;'), post: m => sent.push({ ...m }) };
  load('features/overhead.js');
  view.ext.overhead.files.push({ name: '<unsafe>', tokens: 2000 });
  const html = dc.html('usage', view);
  assert.match(html, /Sent with every turn/);
  assert.match(html, /≈ 2,001 tokens/);
  assert.equal(html.match(/Trim it or move/g).length, 1);
  assert.doesNotMatch(html, /<unsafe>/);
  assert.equal(dc.emit('action:openInstruction', { dataset: { name: 'CLAUDE.md' } }), true);
  assert.deepEqual(sent, [{ type: 'openInstruction', name: 'CLAUDE.md' }]);
});

test('failed checks use the normal escalation ladder, then block without a review', () => {
  const { createWorkflow, nextSteps, advance } = require('../src/workflow');
  let w = createWorkflow('Build parser');
  w = advance(w, { packages: [{ goal: 'Parse', files: 'parse.js', check: 'Tests', checkCommand: 'npm test' }] }, nextSteps(w)[0]);
  for (const role of ['worker', 'worker', 'supervisor', 'lead']) {
    const [step] = nextSteps(w);
    assert.equal(step.phase, 'work');
    assert.equal(step.role, role);
    w = advance(w, { report: 'Built' }, { ...step, checkResult: { exit: 1, tail: 'Error in parse.js' } });
  }
  assert.equal(w.packages[0].failures, 4);
  assert.equal(w.phase, 'blocked');
  assert.match(w.result, /Error in parse.js/);
});
