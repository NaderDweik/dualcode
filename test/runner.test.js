'use strict';
// Spawns test/fake-cli.js through the real runner: argument building, stream parsing, limits, stalls, aborts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runCli } = require('../src/runner');
const { profiles } = require('../src/profiles');

const FAKE = require('./helpers').fakeCli();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-runner-'));
const profile = (cli, extra = {}) => profiles([{ id: 'p', cli, ...(cli === 'stdio' ? { command: FAKE } : {}), ...extra }])[0];

async function go(cli, scenario, opts = {}, extra = {}) {
  process.env.FAKE_SCENARIO = scenario;
  process.env.FAKE_LOG = path.join(tmp, scenario + '.log');
  const events = [];
  const r = await runCli(profile(cli, extra), 'Do the thing', { cwd: tmp, binary: FAKE, signal: new AbortController().signal,
    onEvent: (t, d) => events.push([t, d]), ...opts });
  const calls = fs.existsSync(process.env.FAKE_LOG) ? fs.readFileSync(process.env.FAKE_LOG, 'utf8').trim().split('\n').map(JSON.parse) : [];
  return { r, events, call: calls.at(-1) };
}

test('claude: stream, commands, usage, windows, session and config dir', async () => {
  const { r, events, call } = await go('claude', 'claude-ok', { session: 'sess-old' }, { model: 'sonnet', configDir: '/tmp/claude-two', allowedTools: ['Bash(npm test:*)'] });
  assert.equal(r.ok, true);
  assert.equal(r.answer, 'All done.');
  assert.equal(r.sessionId, 'sess-claude-1');
  assert.deepEqual(r.usage, { input: 12, output: 340, cacheRead: 5000, cacheWrite: 200 });
  assert.equal(r.contextTokens, 5210);
  assert.equal(r.windows[0].id, 'five_hour');
  assert.ok(Math.abs(r.windows[0].usedPercent - 34) < 1e-9);
  assert.equal(r.commands, 1);
  assert.equal(r.touched, true);
  assert.ok(events.some(([t, d]) => t === 'command-update' && d.status === 'done' && /ok 3 tests/.test(d.output)));
  assert.ok(call.argv.includes('--resume') && call.argv.includes('sess-old') && call.argv.includes('sonnet'));
  assert.equal(call.argv[call.argv.indexOf('--allowedTools') + 1], 'Bash(npm test:*)');
  assert.equal(call.input, 'Do the thing');
  assert.equal(call.env.CLAUDE_CONFIG_DIR, '/tmp/claude-two', 'second subscription uses its own config dir');
});

test('claude: a rejected rate-limit event becomes a limit with its reset time', async () => {
  const { r } = await go('claude', 'claude-limit');
  assert.equal(r.ok, false);
  assert.equal(r.limit.type, 'seven_day_opus');
  assert.equal(r.limit.resetsAt, new Date(Date.UTC(2030, 0, 1, 12)).toISOString());
});

test('codex: commands, cached tokens and resume arguments', async () => {
  const { r, call } = await go('codex', 'codex-ok', { session: 'thread-old', readOnly: true });
  assert.equal(r.ok, true);
  assert.equal(r.answer, 'Codex finished.');
  assert.deepEqual(r.usage, { input: 1000, output: 120, cacheRead: 8000, cacheWrite: 0 });
  assert.deepEqual(call.argv.slice(0, 6), ['exec', '--sandbox', 'read-only', '-c', 'approval_policy="never"', 'resume']);
  assert.equal(call.argv.at(-2), 'thread-old');
});

test('codex: a usage-limit error is recognised and its reset parsed', async () => {
  const before = Date.now();
  const { r } = await go('codex', 'codex-limit');
  assert.equal(r.ok, false);
  assert.ok(r.limit);
  const t = Date.parse(r.limit.resetsAt);
  assert.ok(t >= before + 2 * 36e5 && t <= Date.now() + 2 * 36e5 + 5 * 6e4 + 1000);
});

test('gemini: streamed deltas, edits and stats', async () => {
  const { r, call } = await go('gemini', 'gemini-ok');
  assert.equal(r.ok, true);
  assert.equal(r.answer, 'Gemini answer.');
  assert.equal(r.touched, true);
  assert.deepEqual(r.usage, { input: 200, output: 20, cacheRead: 100, cacheWrite: 0 });
  assert.ok(call.argv.includes('stream-json') && call.argv.includes('auto_edit'));
});

test('auth failures, missing binaries, stalls and aborts never throw', async () => {
  assert.equal((await go('claude', 'auth')).r.authError, true);
  const missing = await runCli(profile('claude', { command: 'definitely-not-installed-xyz' }), 'x', { cwd: tmp });
  assert.equal(missing.missing, true);
  const stall = await go('claude', 'stall', { idleMs: 300 });
  assert.equal(stall.r.stalled, true);
  assert.match(stall.r.error, /No output/);
  const ctrl = new AbortController();
  process.env.FAKE_SCENARIO = 'stall';
  const p = runCli(profile('claude'), 'x', { cwd: tmp, binary: FAKE, signal: ctrl.signal });
  setTimeout(() => ctrl.abort(), 150);
  const aborted = await p;
  assert.equal(aborted.aborted, true);
  assert.equal(aborted.limit, null);
});

test('stdio: plain output is the answer', async () => {
  const { r } = await go('stdio', 'stdio-ok');
  assert.equal(r.ok, true);
  assert.equal(r.answer, 'plain answer');
});

test('live meter: tokens are reported while the CLI works', async () => {
  const { events } = await go('claude', 'claude-ok');
  const m = events.filter(([t]) => t === 'meter').map(([, d]) => d);
  assert.ok(m.length >= 1, 'meter events');
  assert.ok(m.every(d => Number.isFinite(d.tokens) && d.tokens > 0));
  for (let i = 1; i < m.length; i++) if (m[i].real === m[i - 1].real) assert.ok(m[i].tokens >= m[i - 1].tokens, 'grows');
});
