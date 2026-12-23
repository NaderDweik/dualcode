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
