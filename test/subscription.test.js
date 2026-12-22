'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { addSubscription, addAccount, removeSubscription } = require('../src/teamedit');
const { profiles, roleChains } = require('../src/profiles');

const find = () => '/usr/bin/x';
const raw = [
  { id: 'opus', label: 'Claude Opus', cli: 'claude', model: 'opus', effort: 'high', roles: ['lead'] },
  { id: 'sonnet', label: 'Claude Sonnet', cli: 'claude', model: 'sonnet', roles: ['supervisor', 'reviewer'] },
  { id: 'haiku', label: 'Claude Haiku', cli: 'claude', model: 'haiku', roles: ['worker'] },
  { id: 'codex', label: 'Codex', cli: 'codex', model: '', roles: ['worker', 'reviewer'] }
];

test('adds a second Claude plan: copies each model on ~/.claude-2, right after the originals', () => {
  const r = addSubscription({ raw, cli: 'claude', find });
  assert.equal(r.dir, '~/.claude-2');
  assert.equal(r.first, 'opus-2');
  assert.deepEqual(r.list.map(p => p.id), ['opus', 'sonnet', 'haiku', 'opus-2', 'sonnet-2', 'haiku-2', 'codex']);
  const ps = profiles(r.list, [], find);
  const o2 = ps.find(p => p.id === 'opus-2');
  assert.equal(o2.model, 'opus'); assert.equal(o2.effort, 'high'); assert.deepEqual(o2.roles, ['lead']);
  assert.notEqual(o2.account, ps.find(p => p.id === 'opus').account);
  assert.equal(o2.label, 'Claude Opus · 2');
  const chains = roleChains(ps, {});
  assert.deepEqual(chains.lead, ['opus', 'opus-2']);
  assert.deepEqual(chains.worker, ['haiku', 'haiku-2', 'codex']);
  assert.equal(r.roles, null);
});

test('explicit chains get each copy right after its original, efforts kept', () => {
  const roles = { lead: [{ profile: 'opus', effort: 'xhigh' }, 'codex'], worker: ['codex', 'haiku'] };
  const customRoles = [{ id: 'sec', name: 'Security', does: 'x', kind: 'check', chain: ['sonnet'] }];
  const r = addSubscription({ raw, roles, customRoles, cli: 'claude', find });
  assert.deepEqual(r.roles.lead, [{ profile: 'opus', effort: 'xhigh' }, { profile: 'opus-2', effort: 'xhigh' }, 'codex']);
  assert.deepEqual(r.roles.worker, ['codex', 'haiku', 'haiku-2']);
  assert.deepEqual(r.customRoles[0].chain, ['sonnet', 'sonnet-2']);
});

test('third plan takes the next free folder; Codex works too; others refused', () => {
  const two = addSubscription({ raw, cli: 'claude', find }).list;
  const r = addSubscription({ raw: two, cli: 'claude', find });
  assert.equal(r.dir, '~/.claude-3');
  assert.equal(r.first, 'opus-3');
  assert.equal(r.list.filter(p => p.configDir === '~/.claude-3').length, 3);
  const c = addSubscription({ raw, cli: 'codex', find });
  assert.equal(c.dir, '~/.codex-2'); assert.equal(c.first, 'codex-2');
  assert.equal(addSubscription({ raw, cli: 'gemini', find }).dir, '~/.gemini-2');
  assert.equal(addSubscription({ raw, cli: 'cursor', find }), null);
});

test('empty settings start from the defaults', () => {
  const r = addSubscription({ raw: [], cli: 'claude', find });
  assert.ok(r.list.some(p => p.id === 'opus-2' && p.configDir === '~/.claude-2'));
  assert.ok(r.list.some(p => p.id === 'codex'));
});

test('remove takes every model of that account', () => {
  const list = addSubscription({ raw, cli: 'claude', find }).list;
  const acct = profiles(list, [], find).find(p => p.id === 'opus-2').account;
  const { list: left, gone } = removeSubscription(list, acct);
  assert.deepEqual(gone.map(p => p.id), ['opus-2', 'sonnet-2', 'haiku-2']);
  assert.deepEqual(left.map(p => p.id), raw.map(p => p.id));
  assert.deepEqual(removeSubscription(list, 'claude').gone.map(p => p.id), ['opus', 'sonnet', 'haiku']);
});

test('other provider: a CLI not in the team is added once, with its usual roles, at the end of explicit chains', () => {
  const roles = { lead: ['opus'], worker: ['haiku'], reviewer: ['sonnet'] };
  const r = addAccount({ raw, roles, cli: 'cursor', find });
  assert.equal(r.added, 'provider'); assert.equal(r.first, 'cursor');
  assert.deepEqual(r.list.at(-1), { id: 'cursor', label: 'Cursor Agent', cli: 'cursor', model: '', roles: ['worker', 'reviewer'] });
  assert.deepEqual(r.roles, { lead: ['opus'], worker: ['haiku', 'cursor'], reviewer: ['sonnet', 'cursor'] });
  const again = addAccount({ raw: r.list, cli: 'cursor', find });
  assert.match(again.error, /one sign-in per computer/);
  assert.equal(addAccount({ raw, cli: 'lmstudio', find }).list.at(-1).roles[0], 'reviewer');
});

test('other provider: a CLI already in the team that keeps per-folder sign-ins gets a second account', () => {
  const withGemini = raw.concat({ id: 'gemini', label: 'Gemini', cli: 'gemini', roles: ['worker'] });
  const r = addAccount({ raw: withGemini, cli: 'gemini', find });
  assert.equal(r.added, 'account'); assert.equal(r.first, 'gemini-2'); assert.equal(r.dir, '~/.gemini-2');
});

test('custom command: any CLI on stdin/stdout, named by the user, unique id', () => {
  const r = addAccount({ raw, cli: 'stdio', label: 'My Agent', command: 'my-agent', args: ['--quiet'], find });
  assert.deepEqual(r.list.at(-1), { id: 'my-agent', label: 'My Agent', cli: 'stdio', model: '', roles: ['worker', 'reviewer'], command: 'my-agent', args: ['--quiet'] });
  assert.equal(profiles(r.list, [], find).length, raw.length + 1);
  const r2 = addAccount({ raw: r.list, cli: 'stdio', label: 'My Agent', command: 'my-agent', find });
  assert.equal(r2.first, 'my-agent-2');
  assert.match(addAccount({ raw, cli: 'stdio', label: 'x', command: ' ', find }).error, /command/);
});
