'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const custom = require('../src/cli/custom');
const { cleanCustomRoles } = require('../src/roles');
const { stablePrefix } = require('../src/playbook');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dc-custom-'));
const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };

test('custom commands: project, personal, namespaces, frontmatter; the project wins', () => {
  const cwd = tmp(), home = tmp();
  put(path.join(cwd, '.claude/commands/fix-issue.md'), '---\ndescription: Fix a GitHub issue\nargument-hint: <number>\n---\nFix issue #$1 in $ARGUMENTS style.\n');
  put(path.join(cwd, '.dualcode/commands/git/pr.md'), '# Open a pull request\nWrite the PR body.');
  put(path.join(home, '.claude/commands/fix-issue.md'), 'personal copy');
  put(path.join(home, '.dualcode/commands/standup.md'), 'Summarise what I did yesterday.');
  const list = custom.load(cwd, home);
  assert.deepStrictEqual(list.map(k => k.name + ':' + k.scope), ['fix-issue:project', 'git:pr:project', 'standup:personal']);
  const fix = list[0];
  assert.strictEqual(fix.desc, 'Fix a GitHub issue');
  assert.strictEqual(fix.args, '<number>');
  assert.strictEqual(custom.expand(fix, '42 terse'), 'Fix issue #42 in 42 terse style.');
  assert.strictEqual(list[1].desc, 'Open a pull request');
  assert.strictEqual(custom.expand(list[2], 'and today'), 'Summarise what I did yesterday.\n\nand today');
});

test('agent files become custom roles: builders by default, a check only when asked, the body is the brief', () => {
  const cwd = tmp();
  put(path.join(cwd, '.claude/agents/db-expert.md'), '---\nname: db-expert\ndescription: Postgres schemas, migrations and query plans\ntools: Read, Grep\n---\nYou know Postgres deeply. Always add an index review.');
  put(path.join(cwd, '.claude/agents/security.md'), '---\nname: security\ndescription: Looks for injection and auth bugs\nkind: check\n---\nCheck OWASP top 10.');
  put(path.join(cwd, '.claude/agents/reviewer.md'), '---\ndescription: Strict reviewer\n---\nBe strict.');
  const roles = custom.agentRoles(cwd);
  assert.deepStrictEqual(roles.map(r => r.id + ':' + r.kind), ['db-expert:build', 'reviewer-agent:build', 'security:check']);
  const problems = [], clean = cleanCustomRoles(roles, problems);
  assert.deepStrictEqual(problems, []);
  assert.match(clean[0].brief, /index review/);
  const text = stablePrefix({ role: 'worker', custom: clean[0] });
  assert.match(text, /Your brief as db-expert:\nYou know Postgres deeply/);
});

test('shell hooks: Claude Code format, matcher, exit 2 blocks, stdout adds context', async () => {
  const sh = require('../src/features/shellhooks');
  const cfg = { shellHooks: sh.clean({
    UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'cat >/dev/null; echo "Ticket: ABC-1"' }] }],
    PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'grep -q "rm -rf" && { echo "no rm -rf" >&2; exit 2; } || exit 0' }] }],
    Bogus: [{ command: 'x' }]
  }) };
  assert.deepStrictEqual(Object.keys(cfg.shellHooks), ['UserPromptSubmit', 'PostToolUse']);
  assert.strictEqual(sh.commandsFor(cfg, 'PostToolUse', 'Edit').length, 0);
  const cwd = tmp(), message = { type: 'run', prompt: 'fix it' };
  await sh.hooks.request({ cfg, cwd, message });
  assert.strictEqual(message.prompt, 'fix it\n\nContext from your hooks:\nTicket: ABC-1');
  const logs = []; let halted = null;
  await sh.hooks.event({ cfg, cwd, type: 'command', data: { command: 'ls' }, log: e => logs.push(e), halt: p => { halted = p; } });
  assert.strictEqual(halted, null);
  await sh.hooks.event({ cfg, cwd, type: 'command', data: { command: 'rm -rf /tmp/x' }, log: e => logs.push(e), halt: p => { halted = p; } });
  assert.strictEqual(await halted, 'stop');
  assert.match(logs[0].text, /no rm -rf/);
  const block = { shellHooks: sh.clean({ UserPromptSubmit: [{ command: 'echo "not on main" >&2; exit 2' }] }) };
  await assert.rejects(sh.hooks.request({ cfg: block, cwd, message: { type: 'run', prompt: 'x' } }), /A hook blocked this: not on main/);
});

test('ctrl+r searches what you sent, newest first; esc puts the draft back', () => {
  const { createModel, render } = require('../src/cli/editor');
  const { m, press } = createModel({ history: ['fix the navbar', 'add tests', 'fix the footer', 'deploy'] });
  for (const ch of 'draft') press({ ch });
  press({ ch: '\x12' });
  assert.ok(m.search);
  for (const ch of 'fix') press({ ch });
  assert.deepStrictEqual(m.list.map(x => x.insert), ['fix the footer', 'fix the navbar']);
  const c = new Proxy({}, { get: () => s => s });
  assert.match(render({ m }, { c, cols: 80 }).lines?.join?.('\n') || JSON.stringify(render({ m }, { c, cols: 80 })), /history ⌕ fix/);
  press({ ch: '\x12' });
  press({ name: 'enter' });
  assert.strictEqual(m.text, 'fix the navbar');
  assert.strictEqual(m.search, null);
  press({ ch: '\x12' }); press({ ch: 'z' }); press({ name: 'escape' });
  assert.strictEqual(m.text, 'fix the navbar');
});

test('statusLine: runs your command in the background with the session on stdin, shows its first line', async () => {
  const sl = require('../src/cli/statusline').create({ setting: { type: 'command', command: 'read -r j; echo "$j" | grep -o \'"mode":"[a-z]*"\'; echo second' }, cwd: process.cwd(), every: 0 });
  assert.strictEqual(sl.text({ mode: 'team' }), '');
  await new Promise(r => setTimeout(r, 300));
  assert.strictEqual(sl.text({ mode: 'team' }), '"mode":"team"');
  assert.strictEqual(require('../src/cli/statusline').create({ setting: null, cwd: '.' }).text(), '');
});

test('race track: lanes move with each model\'s work, cross the line when judged, the winner lights up', () => {
  const t = require('../src/cli/racetrack').create();
  const c = new Proxy({}, { get: () => s => s });
  const view = r => ({ job: { workflow: { packages: [{ goal: 'feature cards', duelInfo: { a: { profile: 'cc', label: 'Claude' }, b: { profile: 'cx', label: 'Codex' } }, duelResult: r }] } } });
  for (let i = 0; i < 30; i++) t.entry({ kind: 'tool', profile: 'cc', text: 'Edit · Hero.tsx' });
  t.entry({ kind: 'command', profile: 'cx', text: 'npm test' });
  let lines;
  for (let f = 0; f < 60; f++) lines = t.lines(view(null), { c, cols: 100, now: 1000 + f * 100 });
  const pos = l => l.indexOf('▶');
  assert.match(lines[0], /RACE · feature cards/);
  assert.ok(pos(lines[1]) > pos(lines[2]) + 10, 'the busier model is ahead');
  assert.match(lines[1], /30 steps · Edit · Hero.tsx/);
  assert.match(lines[2], /1 steps · \$ npm test/);
  t.entry({ kind: 'route', phase: 'review', text: 'judging' });
  for (let f = 0; f < 60; f++) lines = t.lines(view(null), { c, cols: 100, now: 9000 + f * 100 });
  assert.match(lines.join('\n'), /reviewer is judging/);
  lines = t.lines(view({ winner: 'B', why: 'Cleaner markup.' }), { c, cols: 100, now: 20000 });
  assert.match(lines[2], /★ wins/);
  assert.match(lines.join('\n'), /★ Codex wins — Cleaner markup\./);
});


test('/race prints the cards and the leaderboard after a race, and nothing when no race started', async () => {
  const race = require('../src/cli/race');
  const c = new Proxy({}, { get: () => s => s });
  const mem = {}, store = { get: (k, d) => mem[k] ?? d, update: (k, v) => { mem[k] = v; } };
  let job = { startedAt: 1, workflow: { packages: [] } };
  const done = { startedAt: 2, workflow: { packages: [{ goal: 'tax', duelResult: { a: { label: 'Haiku' }, b: { label: 'Codex' }, winner: 'A', why: 'Smaller.', sides: [{ files: 2, add: 3, del: 1, check: 'passed' }, { files: 2, add: 9, del: 1, check: 'passed' }] } }] } };
  const printed = [];
  const ctx = { c, store, cols: () => 100, print: l => printed.push(...l), engine: { view: () => ({ job }) }, exec: async () => { job = done; } };
  await race.run(ctx, 'add tax');
  const out = printed.join('\n');
  assert.match(out, /★ Haiku wins — Smaller\./);
  assert.match(out, /Leaderboard/);
  assert.match(out, /2 files  \+3 −1/);
  printed.length = 0; ctx.exec = async () => {};
  await race.run(ctx, 'add tax');
  assert.doesNotMatch(printed.join('\n'), /Leaderboard|No race/);
});

test('a race where both sides made the same change is a tie: no winner on the card, nobody loses on the board', () => {
  const race = require('../src/cli/race');
  const c = new Proxy({}, { get: () => s => s });
  const mem = {}, store = { get: (k, d) => mem[k] ?? d, update: (k, v) => { mem[k] = v; } };
  const r = { goal: 'x', a: { label: 'Haiku' }, b: { label: 'Codex' }, winner: 'A', tie: true, why: 'Both builds made the same change.', sides: [{ files: 1, add: 1, del: 0, check: 'passed' }, { files: 1, add: 1, del: 0, check: 'passed' }] };
  const out = race.card(c, r, 100).join('\n');
  assert.match(out, /= Tie/); assert.doesNotMatch(out, /★/);
  const board = race.record(store, [r]);
  assert.deepEqual(board.models.Codex, { w: 0, l: 0, t: 1 });
  assert.match(race.leaderboard(c, board).join('\n'), /1 tied/);
});
