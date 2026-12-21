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
