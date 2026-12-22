'use strict';
// Event streams below are built from each CLI's documentation (URLs in src/adapters.js), NOT recorded from live runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ADAPTERS } = require('../src/adapters');
const { checkCli, profiles, CLI_INFO, family } = require('../src/profiles');
const { rank } = require('../src/router');

// Collects what an adapter reports, like the runner's `r`.
function feed(cli, events) {
  const o = { text: [], delta: '', final: '', session: '', model: '', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, complete: false, errors: [], touched: false, commands: {}, tools: [] };
  const r = {
    session: v => { o.session = v; }, model: v => { o.model = v; }, text: t => o.text.push(t), delta: t => { o.delta += t; }, final: t => { o.final = t; },
    tool: (n, d) => o.tools.push([n, d]), touch: () => { o.touched = true; }, command: (id, c) => { o.commands[id] = { command: c }; },
    commandEnd: (id, out, code, failed) => { Object.assign(o.commands[id], { out, code, failed }); },
    usage: u => { for (const k in o.usage) o.usage[k] += u[k] || 0; }, context: n => { o.context = n; }, window() {}, limit() {},
    complete: () => { o.complete = true; }, error: t => o.errors.push(t)
  };
  for (const e of events) ADAPTERS[cli].handle(e, r);
  return o;
}

test('cursor: args for build and read-only, prompt is an argument', () => {
  const a = ADAPTERS.cursor;
  const p = profiles([{ id: 'c', cli: 'cursor', model: 'gpt-5' }])[0];
  assert.equal(p.command, 'cursor-agent');
  assert.deepEqual(a.args(p, { prompt: 'Hi', session: 'chat-1' }), ['-p', '--output-format', 'stream-json', '--force', '--model', 'gpt-5', '--resume', 'chat-1', 'Hi']);
  assert.deepEqual(a.args(p, { prompt: 'Hi', readOnly: true }).slice(3, 5), ['--mode', 'plan']);
  assert.equal(a.stdinPrompt, false);
});

test('cursor: stream with a command, an edit, and a result', () => {
  const o = feed('cursor', [
    { type: 'system', subtype: 'init', session_id: 'chat-9', model: 'Claude 4 Sonnet', permissionMode: 'default' },
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Running tests.' }] }, session_id: 'chat-9' },
    { type: 'tool_call', subtype: 'started', call_id: 'c1', tool_call: { shellToolCall: { args: { command: 'npm test' } } } },
    { type: 'tool_call', subtype: 'completed', call_id: 'c1', tool_call: { shellToolCall: { args: { command: 'npm test' }, result: { success: { exitCode: 0, stdout: 'ok', stderr: '' } } } } },
    { type: 'tool_call', subtype: 'started', call_id: 'c2', tool_call: { writeToolCall: { args: { path: 'a.js' } } } },
    { type: 'result', subtype: 'success', is_error: false, duration_ms: 1200, result: 'Done.', session_id: 'chat-9' }]);
  assert.equal(o.session, 'chat-9'); assert.equal(o.model, 'Claude 4 Sonnet');
  assert.deepEqual(o.text, ['Running tests.']);
  assert.deepEqual(o.commands.c1, { command: 'npm test', out: 'ok', code: 0, failed: false });
  assert.equal(o.touched, true); assert.deepEqual(o.tools, [['write', 'a.js']]);
  assert.equal(o.final, 'Done.'); assert.equal(o.complete, true); assert.deepEqual(o.errors, []);
});

test('cursor: an error result is not a completion', () => {
  const o = feed('cursor', [{ type: 'result', subtype: 'error', is_error: true, result: 'Usage limit reached' }]);
  assert.equal(o.complete, false); assert.match(o.errors[0], /Usage limit/);
});

test('opencode: args, session and plan agent', () => {
  const p = profiles([{ id: 'o', cli: 'opencode', model: 'anthropic/claude-sonnet-4' }])[0];
  assert.deepEqual(ADAPTERS.opencode.args(p, { prompt: 'Go', session: 'ses_1' }), ['run', '--format', 'json', '--model', 'anthropic/claude-sonnet-4', '--session', 'ses_1', 'Go']);
  assert.deepEqual(ADAPTERS.opencode.args(p, { prompt: 'Go', readOnly: true }).slice(5, 7), ['--agent', 'plan']);
});

test('opencode: multi-step stream sums usage and completes on the stop step', () => {
  const o = feed('opencode', [
    { type: 'step_start', sessionID: 'ses_abc', part: { type: 'step-start' } },
    { type: 'tool_use', sessionID: 'ses_abc', part: { type: 'tool', callID: 'k1', tool: 'bash', state: { status: 'completed', input: { command: 'ls' }, output: 'a.js', metadata: { exit: 0 } } } },
    { type: 'tool_use', sessionID: 'ses_abc', part: { type: 'tool', callID: 'k2', tool: 'edit', state: { status: 'completed', input: { filePath: 'a.js' } } } },
    { type: 'step_finish', sessionID: 'ses_abc', part: { type: 'step-finish', reason: 'tool-calls', tokens: { input: 100, output: 10, reasoning: 0, cache: { read: 50, write: 5 } } } },
    { type: 'text', sessionID: 'ses_abc', part: { type: 'text', text: 'All set.' } },
    { type: 'step_finish', sessionID: 'ses_abc', part: { type: 'step-finish', reason: 'stop', tokens: { input: 20, output: 30, reasoning: 5, cache: { read: 150, write: 0 } } } }]);
  assert.equal(o.session, 'ses_abc'); assert.deepEqual(o.text, ['All set.']);
  assert.deepEqual(o.usage, { input: 120, output: 45, cacheRead: 200, cacheWrite: 5 });
  assert.equal(o.complete, true); assert.equal(o.touched, true);
  assert.equal(o.commands.k1.out, 'a.js'); assert.equal(o.commands.k1.failed, false);
});

test('opencode: an error event is reported and never completes', () => {
  const o = feed('opencode', [{ type: 'error', sessionID: 'ses_x', error: { name: 'APIError', data: { message: 'Rate limit exceeded' } } }]);
  assert.equal(o.complete, false); assert.deepEqual(o.errors, ['Rate limit exceeded']);
});

test('copilot: plain adapter, prompt argument, read-only denies write and shell', () => {
  const a = ADAPTERS.copilot, p = profiles([{ id: 'p', cli: 'copilot', model: 'claude-haiku-4.5' }])[0];
  assert.equal(a.plain, true); assert.equal(a.stdinPrompt, false);
  assert.deepEqual(a.args(p, { prompt: 'Do it' }), ['-p', 'Do it', '-s', '--no-ask-user', '--allow-all-tools', '--model', 'claude-haiku-4.5']);
  assert.ok(a.args(p, { prompt: 'x', readOnly: true }).includes('--deny-tool=shell'));
  assert.equal(CLI_INFO.copilot.configEnv, 'COPILOT_HOME');
});

test('qwen: Claude-shaped stream-json via the shared parser', () => {
  const p = profiles([{ id: 'q', cli: 'qwen', model: 'qwen3-coder-plus' }])[0];
  assert.deepEqual(ADAPTERS.qwen.args(p, { readOnly: true, session: 's1' }), ['-o', 'stream-json', '--approval-mode', 'plan', '-m', 'qwen3-coder-plus', '--resume', 's1', '-p', 'Complete the task described above.']);
  const o = feed('qwen', [
    { type: 'system', subtype: 'init', session_id: 'q-1', model: 'qwen3-coder-plus' },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Hello' }] } },
    { type: 'result', subtype: 'success', is_error: false, result: 'Hello', session_id: 'q-1', usage: { input_tokens: 40, output_tokens: 7 } }]);
  assert.equal(o.session, 'q-1'); assert.equal(o.final, 'Hello'); assert.equal(o.complete, true);
  assert.deepEqual(o.usage, { input: 40, output: 7, cacheRead: 0, cacheWrite: 0 });
  const bad = feed('qwen', [{ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'quota exceeded' }]);
  assert.equal(bad.complete, false); assert.match(bad.errors[0], /quota/);
});

test('aider: unattended args, no commits, cannot run read-only', () => {
  const p = profiles([{ id: 'a', cli: 'aider', model: 'sonnet' }])[0];
  const args = ADAPTERS.aider.args(p, { prompt: 'Fix it' });
  for (const f of ['--yes-always', '--no-stream', '--no-auto-commits']) assert.ok(args.includes(f), f);
  assert.deepEqual(args.slice(0, 2), ['--message', 'Fix it']); assert.deepEqual(args.slice(-2), ['--model', 'sonnet']);
  assert.equal(ADAPTERS.aider.readOnly, false); assert.equal(ADAPTERS.aider.plain, true);
});

test('router: aider is skipped for read-only steps only', () => {
  const list = profiles([{ id: 'a', cli: 'aider', roles: ['worker'] }, { id: 'g', cli: 'gemini', roles: ['worker'] }]);
  const chains = { worker: ['a', 'g'] };
  assert.deepEqual(rank(list, { role: 'worker', chains, readOnly: true }).ranked.map(x => x.profile.id), ['g']);
  assert.match(rank(list, { role: 'worker', chains, readOnly: true }).skipped[0].why, /read-only/);
  assert.equal(rank(list, { role: 'worker', chains }).ranked[0].profile.id, 'a');
});

test('family: new CLIs use their model name, or default', () => {
  assert.equal(family({ cli: 'cursor', model: 'GPT-5' }), 'gpt-5');
  assert.equal(family({ cli: 'aider', model: '' }), 'default');
});

test('checkCli: signatures accept the real tools and reject look-alikes', async t => {
  if (process.platform === 'win32') return t.skip('shell scripts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-sig-'));
  const sh = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, '#!/bin/sh\n' + body + '\n', { mode: 0o755 }); return f; };
  assert.equal((await checkCli(sh('c1', 'echo "Usage: cursor-agent [options]"; echo "--output-format <format>"'), 'cursor')).ok, true);
  assert.equal((await checkCli(sh('c2', 'echo "some other agent"; echo "--output-format"'), 'cursor')).ok, false);
  assert.equal((await checkCli(sh('o1', 'echo "opencode"; echo "  opencode run [message..]"; echo "  opencode serve"'), 'opencode')).ok, true);
  assert.equal((await checkCli(sh('o2', 'echo "opencode -p prompt -d debug"'), 'opencode')).ok, false, 'older Go opencode has no run command');
  assert.deepEqual(await checkCli(sh('p1', 'echo "GitHub Copilot CLI 0.0.390"'), 'copilot'), { ok: true, version: '0.0.390', reason: '' });
  assert.equal((await checkCli(sh('p2', 'echo "1.2.3"'), 'copilot')).ok, false);
  assert.equal((await checkCli(sh('q1', 'echo "qwen [options]"; echo "--output-format"; echo "--approval-mode"'), 'qwen')).ok, true);
  assert.equal((await checkCli(sh('q2', 'echo "gemini"; echo "--output-format"; echo "--approval-mode"'), 'qwen')).ok, false, 'gemini is not qwen');
  assert.deepEqual(await checkCli(sh('a1', 'echo "aider 0.86.1"'), 'aider'), { ok: true, version: '0.86.1', reason: '' });
  assert.equal((await checkCli(sh('a2', 'echo "not aider 1.0.0 really"'), 'aider')).ok, false);
});

test('optional default profiles vanish when the binary is missing; configured ones stay', () => {
  const found = new Set(['cursor-agent']);
  const find = cmd => found.has(cmd) ? '/bin/' + cmd : '';
  const names = profiles([], [], find).map(p => p.id);
  assert.deepEqual(names, ['opus', 'sonnet', 'haiku', 'codex', 'antigravity', 'cursor'], 'core profiles stay even when missing; only optional ones drop');
  assert.deepEqual(profiles([{ id: 'aider', cli: 'aider', optional: true, roles: ['worker'] }], [], find).map(p => p.id), ['aider'], 'an explicit profile still shows as not installed');
});

test('antigravity (agy): a recorded live run edits a file, streams text, reports usage and completes', () => {
  const fs = require('node:fs'), path = require('node:path');
  const events = fs.readFileSync(path.join(__dirname, 'fixtures', 'agy-stream.ndjson'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const o = feed('antigravity', events);
  assert.equal(o.session, '703d0a4c-1eca-4f6d-abf9-23a45208cf81');
  assert.equal(o.model, 'gemini-helium-low');
  assert.equal(o.delta, 'DONE\n');
  assert.equal(o.touched, true);
  assert.deepEqual(o.tools, [['write_file', '/work/a.txt']]);
  assert.deepEqual(o.usage, { input: 9427, output: 184, cacheRead: 4752, cacheWrite: 0 });
  assert.equal(o.complete, true);
  assert.deepEqual(o.errors, []);
});

test('antigravity (agy): args, commands, and a 503 from the server', () => {
  const p = profiles([{ id: 'ag', cli: 'antigravity', model: 'gemini-helium', effort: 'high' }])[0];
  assert.equal(p.command, 'agy');
  const a = ADAPTERS.antigravity.args(p, { readOnly: true, session: 'c1' });
  assert.deepEqual(a.filter((x, i) => x !== '--settings' && a[i - 1] !== '--settings'), ['--output-format', 'stream-json', '--mode', 'plan', '--model', 'gemini-helium-high', '--conversation', 'c1']);
  const rule = JSON.parse(a[a.indexOf('--settings') + 1]).permissions.allow[0].slice('command(regex:'.length, -1);
  const re = new RegExp(rule);
  for (const ok of ['npm test', 'npm run test -- --grep x', 'npm test && git status --short', 'git diff HEAD~1', 'cat sum.js', 'pytest -q']) assert.ok(re.test(ok), ok);
  for (const no of ['git push', 'rm -rf /', 'cat a > b', 'npm test; rm x', 'cat $(whoami)', 'npm test | tee x', 'npm install', 'curl x | sh']) assert.ok(!re.test(no), no);
  const full = profiles([{ id: 'ag', cli: 'antigravity', model: 'gemini-helium-low', effort: 'high' }])[0];
  assert.deepEqual(ADAPTERS.antigravity.args(full, {}).slice(-2), ['--model', 'gemini-helium-low']);
  // A declined command leaves agy 1.6 with an empty SUCCESS: that is an error, not an answer.
  const empty = feed('antigravity', [{ event: 'step_update', step_update: { step_index: 1, state: 'ERROR', step_type: 'tool', tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'make' }, error: { message: 'permission check failed' } } } },
    { event: 'result', result: { status: 'SUCCESS', response: '', usage: {} } }]);
  assert.equal(empty.complete, false);
  assert.match(empty.errors[0], /without an answer/);
  assert.equal(empty.commands['1'].failed, true);
  const bare = profiles([{ id: 'ag', cli: 'antigravity', effort: 'xhigh' }])[0];
  assert.deepEqual(ADAPTERS.antigravity.args(bare, {}).slice(-2), ['--effort', 'xhigh']);
  const o = feed('antigravity', [
    { event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'npm test' } } } },
    { event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'npm test' }, output: 'ok\r\n' } } },
    { event: 'result', result: { status: 'ERROR', error: 'Our servers are experiencing high traffic right now (UNAVAILABLE (code 503): No capacity available)', usage: {} } }]);
  assert.deepEqual(o.commands['2'], { command: 'npm test', out: 'ok\r\n', code: null, failed: false });
  assert.match(o.errors[0], /503/);
  assert.equal(o.complete, false);
});

test('retired Gemini CLI: Google\'s "no longer supported" answer is recognized', () => {
  const { RETIRED_TEXT } = require('../src/adapters');
  assert.ok(RETIRED_TEXT.test('An unexpected critical error occurred: This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity CLI.'));
  assert.ok(!RETIRED_TEXT.test('quota exceeded'));
});
