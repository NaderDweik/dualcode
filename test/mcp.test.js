'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { hooks } = require('../src/features/toolservers');
const { ADAPTERS } = require('../src/adapters');
const { redactor } = require('../src/mcp');

const docs = { command: 'docs-mcp', args: ['--root', 'a "quoted" path'], env: { AUTH_TOKEN: 'private-value' }, roles: ['lead', 'writer'] };
const cfg = { mcpServers: { 'docs-local': docs, build: { command: 'node', roles: ['worker'] } } };
function route(cli, role, extra = {}, step = {}) {
  const profile = { cli };
  const ctx = { profile, step: { role, ...step }, cfg: { ...cfg, ...extra } };
  hooks.route(ctx);
  assert.deepEqual(profile, { cli });
  return ADAPTERS[cli].args(ctx.profile, { readOnly: true, session: 'prev' });
}
test('Claude receives role-scoped server config and strictly empty config for other roles', () => {
  const args = route('claude', 'lead');
  const json = JSON.parse(args[args.indexOf('--mcp-config') + 1]);
  assert.deepEqual(json.mcpServers, { 'docs-local': { command: docs.command, args: docs.args, env: docs.env } });
  assert.ok(!args.includes('--strict-mcp-config'));
  const excluded = route('claude', 'reviewer');
  assert.ok(excluded.includes('--strict-mcp-config') && excluded.includes('{"mcpServers":{}}'));
  assert.ok(route('claude', 'worker', {}, { custom: 'writer' }).includes(args[args.indexOf('--mcp-config') + 1]));
});
test('Codex arguments use separate TOML values before resume', () => {
  const args = route('codex', 'lead');
  for (const setting of ['command="docs-mcp"', 'args=' + JSON.stringify(docs.args), 'env.AUTH_TOKEN="private-value"']) {
    const at = args.indexOf('mcp_servers.docs-local.' + setting);
    assert.ok(at > 0 && args[at - 1] === '-c' && at < args.indexOf('resume'));
  }
  assert.ok(!args.some(s => s.includes('mcp_servers.build')));
  assert.ok(route('codex', 'reviewer').includes('mcp_servers={}'));
});
test('lean-tools exclusions win, unsupported CLIs and original profile are unchanged', () => {
  assert.ok(route('codex', 'worker', { mcpForRoles: ['lead'] }).includes('mcp_servers={}'));
  assert.ok(route('claude', 'lead', { mcpForRoles: [] }).includes('--strict-mcp-config'));
  const ctx = { cfg, step: { role: 'lead' }, profile: { cli: 'claude', disableMcp: true } };
  hooks.route(ctx);
  assert.equal(ctx.profile.mcpServers, undefined);
  assert.deepEqual(route('gemini', 'lead'), ADAPTERS.gemini.args({}, { readOnly: true }));
});
test('invalid commands, names, args and env fail closed and no env values reach panel state or diagnostics', () => {
  const bad = { 'name.with.dots': docs, a: { ...docs, command: '' }, b: { ...docs, command: 'node; sh' },
    c: { ...docs, args: [12] }, d: { ...docs, env: { 'BAD.KEY': 'x' } }, e: { ...docs, roles: 'lead' } };
  assert.ok(route('codex', 'lead', { mcpServers: bad }).includes('mcp_servers={}'));
  const view = { ext: {} };
  hooks.view({ view, cfg: { mcpServers: { ...bad, ...cfg.mcpServers } } });
  assert.equal(view.ext.tools.filter(s => s.invalid).length, 6);
  assert.doesNotMatch(JSON.stringify(view), /private-value|AUTH_TOKEN|quoted/);
  assert.equal(redactor(cfg.mcpServers)('failed private-value'), 'failed [redacted]');
});
