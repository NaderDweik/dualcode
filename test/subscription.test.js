'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { addSubscription, removeSubscription } = require('../src/teamedit');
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
  assert.equal(addSubscription({ raw, cli: 'gemini', find }), null);
});

test('empty settings start from the defaults', () => {
  const r = addSubscription({ raw: [], cli: 'claude', find });
  assert.ok(r.list.some(p => p.id === 'opus-2' && p.configDir === '~/.claude-2'));
  assert.ok(r.list.some(p => p.id === 'codex'));
});

test('remove takes every model of that account and never the main one', () => {
  const list = addSubscription({ raw, cli: 'claude', find }).list;
  const acct = profiles(list, [], find).find(p => p.id === 'opus-2').account;
  const { list: left, gone } = removeSubscription(list, acct);
  assert.deepEqual(gone.map(p => p.id), ['opus-2', 'sonnet-2', 'haiku-2']);
  assert.deepEqual(left.map(p => p.id), raw.map(p => p.id));
  assert.equal(removeSubscription(list, 'claude').gone.length, 0);
});
