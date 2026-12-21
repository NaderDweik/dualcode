'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { checkCli, profiles } = require('../src/profiles');
const { rank } = require('../src/router');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-compat-'));
const script = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, '#!/bin/sh\n' + body + '\n', { mode: 0o755 }); return f; };

test('checkCli: recognises the real CLIs and rejects look-alikes', async t => {
  if (process.platform === 'win32') return t.skip('shell scripts');
  const claude = script('claude', 'echo "1.0.0 (Claude Code)"');
  const codex = script('codex', 'echo "codex-cli 0.9.1"');
  const gemini = script('gemini', 'echo "Gemini CLI - Code & Prompt Assistant"; echo "  -f  -m  -p  -h"');
  const realGemini = script('gemini2', 'echo "--output-format"; echo "--approval-mode"');
  assert.deepEqual(await checkCli(claude, 'claude'), { ok: true, version: '1.0.0', reason: '' });
  assert.equal((await checkCli(codex, 'codex')).ok, true);
  assert.equal((await checkCli(realGemini, 'gemini')).ok, true);
  const bad = await checkCli(gemini, 'gemini');
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /unexpected/);
  assert.equal((await checkCli(claude, 'codex')).ok, false);
  assert.equal((await checkCli(gemini, 'stdio')).ok, true);
  assert.equal((await checkCli(path.join(dir, 'nope'), 'claude')).ok, false, 'never throws');
});

test('checkCli: cached per file version', async t => {
  if (process.platform === 'win32') return t.skip('shell scripts');
  const f = script('cached', 'echo "1.0.0 (Claude Code)"');
  assert.equal((await checkCli(f, 'claude')).ok, true);
  fs.writeFileSync(f, '#!/bin/sh\necho nope\n');
  fs.utimesSync(f, new Date(), new Date(Date.now() + 5000));
  assert.equal((await checkCli(f, 'claude')).ok, false, 'a changed file is checked again');
});

test('router: skips an incompatible account with a clear reason', () => {
  const list = profiles([{ id: 'a', cli: 'claude', roles: ['worker'] }, { id: 'g', cli: 'gemini', roles: ['worker'] }]);
  const chains = { worker: ['g', 'a'] };
  const snapshots = { gemini: { installed: true, compatible: false, connected: false } };
  const r = rank(list, { role: 'worker', chains, snapshots });
  assert.deepEqual(r.ranked.map(x => x.profile.id), ['a']);
  assert.match(r.skipped.find(s => s.id === 'g').why, /not the official gemini CLI/);
});

test('checkCli: a slow CLI times out without being cached, then succeeds', async () => {
  const f = script('slowgem', 'sleep 1; echo "--output-format --approval-mode"');
  const slow = await checkCli(f, 'gemini', process.env, { timeoutMs: 200 });
  assert.equal(slow.ok, false); assert.equal(slow.timedOut, true);
  const later = await checkCli(f, 'gemini', process.env, { timeoutMs: 5000 });
  assert.equal(later.ok, true, 'the timeout was not remembered');
  assert.equal((await checkCli(f, 'gemini', process.env, { timeoutMs: 1 })).ok, true, 'a definite answer is cached');
});

test('resolveCli: the first compatible binary on PATH wins; the runner uses it', async () => {
  const { resolveCli, findAllCli } = require('../src/profiles');
  const { runCli } = require('../src/runner');
  const d1 = path.join(dir, 'p1'), d2 = path.join(dir, 'p2'); fs.mkdirSync(d1); fs.mkdirSync(d2);
  const put = (d, body) => { const f = path.join(d, 'gemini'); fs.writeFileSync(f, '#!/bin/sh\n' + body + '\n', { mode: 0o755 }); return f; };
  const mark = path.join(dir, 'ran.txt');
  const wrong = put(d1, 'case "$1" in --help) echo "some other gemini";; *) echo wrong >> ' + mark + ';; esac');
  const right = put(d2, 'case "$1" in --help) echo "--output-format --approval-mode";; *) echo right >> ' + mark + ';; esac');
  const old = process.env.PATH, oldHome = process.env.HOME; // a real gemini elsewhere on this machine must not take part
  process.env.PATH = d1 + path.delimiter + d2; process.env.HOME = dir;
  try {
    assert.deepEqual(findAllCli('gemini').slice(0, 2), [wrong, right]);
    assert.ok(!findAllCli('gemini').slice(2).some(f => f.startsWith(dir)));
    const r = await resolveCli('gemini', 'gemini');
    assert.equal(r.ok, true); assert.equal(r.bin, right);
    const { profiles } = require('../src/profiles');
    await runCli(profiles([{ id: 'g', cli: 'gemini' }])[0], 'hi', { cwd: dir });
    assert.equal(fs.readFileSync(mark, 'utf8').trim(), 'right', 'the runner started the resolved binary');
    // If none is compatible the first file is named.
    fs.writeFileSync(right, '#!/bin/sh\necho nope\n');
    const bad = await resolveCli('gemini', 'gemini');
    assert.equal(bad.ok, false); assert.equal(bad.bin, wrong);
  } finally { process.env.PATH = old; process.env.HOME = oldHome; }
});
