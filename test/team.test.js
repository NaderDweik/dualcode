'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { slug, uniqueId, move, validate } = require('../media/team');
const { mergeProfiles, validateList, cleanRoles } = require('../src/teamedit');

test('slug derives a valid id from a label', () => {
  assert.equal(slug('Claude Opus (work)'), 'claude-opus-work');
  assert.equal(slug('  3 Fast  '), 'm-3-fast');
  assert.equal(slug('Ünï Ço'), 'n-o');
  assert.equal(slug('!!!'), '');
  assert.ok(slug('x'.repeat(80)).length <= 40);
});
test('uniqueId avoids taken ids', () => {
  assert.equal(uniqueId('Codex', ['codex']), 'codex-2');
  assert.equal(uniqueId('Codex', ['codex', 'codex-2']), 'codex-3');
  assert.equal(uniqueId('???', []), '');
});
test('move puts an item before the original index', () => {
  assert.deepEqual(move(['a', 'b', 'c'], 0, 2), ['b', 'a', 'c']);
  assert.deepEqual(move(['a', 'b', 'c'], 2, 0), ['c', 'a', 'b']);
  assert.deepEqual(move(['a', 'b', 'c'], 0, 3), ['b', 'c', 'a']);
  assert.deepEqual(move(['a', 'b', 'c'], 1, 1), ['a', 'b', 'c']);
  assert.deepEqual(move(['a', 'b', 'c'], 1, 2), ['a', 'b', 'c']);
  assert.deepEqual(move(['a'], 5, 0), ['a']);
});
test('validate explains the first problem', () => {
  const clis = [{ id: 'claude' }], have = [{ id: 'opus', label: 'Opus' }];
  assert.match(validate({ label: ' ', cli: 'claude' }, have, clis), /name/);
  assert.match(validate({ label: '!!', cli: 'claude' }, have, clis), /letters/);
  assert.match(validate({ label: 'x', cli: 'nope' }, have, clis), /CLI/);
  assert.match(validate({ label: 'opus', cli: 'claude' }, have, clis), /already exists/);
  assert.equal(validate({ label: 'Opus 2', cli: 'claude' }, have, clis), '');
});
test('mergeProfiles keeps unseen fields and starts from defaults', () => {
  const raw = [{ id: 'a', cli: 'claude', env: { FOO: 'x' }, enabled: false }];
  const out = mergeProfiles(raw, [{ id: 'a', label: 'A2', enabled: true, configDir: '' }]);
  assert.deepEqual(out, [{ id: 'a', cli: 'claude', env: { FOO: 'x' }, label: 'A2' }]);
  assert.equal(mergeProfiles([], [{ id: 'opus', enabled: false }])[0].model, 'opus');
});
test('validateList and cleanRoles', () => {
  assert.deepEqual(validateList([{ id: 'a', cli: 'claude' }]), []);
  assert.ok(validateList([{ id: 'a', cli: 'nope' }]).length);
  assert.ok(validateList([{ id: 'a', cli: 'claude', enabled: false }]).length);
  assert.deepEqual(cleanRoles({ lead: ['a', 'a', 'z'] }, [{ id: 'a' }]), { lead: ['a'], supervisor: [], worker: [], reviewer: [] });
});

test('materialized defaults leave out missing optional CLIs and never write the optional flag', () => {
  const { defaultList, CLIS, DEFAULT_PROFILES } = require('../src/profiles');
  const { hasRoles } = require('../src/teamedit');
  const none = () => '';
  const list = defaultList(none);
  assert.deepEqual(list.map(p => p.id), ['opus', 'sonnet', 'haiku', 'codex', 'antigravity']);
  assert.ok(list.every(p => !('optional' in p)));
  const merged = mergeProfiles([], list.filter(p => p.id !== 'haiku'), none);
  assert.deepEqual(merged.map(p => p.id), ['opus', 'sonnet', 'codex', 'antigravity']);
  const found = mergeProfiles([], [{ id: 'cursor' }], id => (id === 'cursor-agent' ? '/bin/cursor-agent' : ''));
  assert.deepEqual(found, [{ id: 'cursor', label: 'Cursor Agent', cli: 'cursor', model: '', roles: ['worker', 'reviewer'] }]);
  assert.deepEqual(mergeProfiles([], [{ id: 'aider' }], none), [{ id: 'aider' }], 'a missing optional has no base to copy');
  assert.ok(DEFAULT_PROFILES.some(p => p.optional), 'the defaults themselves keep the flag');
  assert.ok(CLIS.length);
  assert.equal(hasRoles({ lead: [], supervisor: [], worker: [], reviewer: [] }), false);
  assert.equal(hasRoles({}), false);
  assert.equal(hasRoles({ lead: ['a'] }), true);
});

test('package.json cli enum equals CLIS', () => {
  const { CLIS } = require('../src/profiles');
  const pkg = require('../package.json');
  const props = Object.values(pkg.contributes.configuration.properties || pkg.contributes.configuration[0]?.properties);
  const cli = props.find(p => p.items?.properties?.cli).items.properties.cli;
  assert.deepEqual(cli.enum, CLIS);
});
test('validate lets an edited model keep its own name', () => {
  const have = [{ id: 'opus', label: 'Opus' }], clis = [{ id: 'claude' }];
  assert.equal(validate({ label: 'Opus', cli: 'claude' }, have, clis, 'opus'), '');
  assert.match(validate({ label: 'Opus', cli: 'claude' }, have, clis), /already exists/);
});
