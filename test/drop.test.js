const test = require('node:test');
const assert = require('node:assert');
const { token, uris, MAX } = require('../src/features/dropfiles');

test('dropped files in the folder become @ mentions; others become quoted paths', () => {
  assert.strictEqual(token({ rel: 'src/engine.js', abs: '/w/src/engine.js', inside: true }), '@src/engine.js');
  assert.strictEqual(token({ rel: 'src/features', abs: '/w/src/features', inside: true, dir: true }), '@src/features/');
  assert.strictEqual(token({ rel: 'docs/my notes.md', abs: '/w/docs/my notes.md', inside: true }), '`docs/my notes.md`');
  assert.strictEqual(token({ rel: 'docs/shot.png', abs: '/w/docs/shot.png', inside: true }), '`docs/shot.png`');
  assert.strictEqual(token({ rel: '', abs: '/home/me/spec.pdf', inside: false }), '`/home/me/spec.pdf`');
});

test('uri lists: comments, blanks and duplicates are dropped, and the list is capped', () => {
  assert.deepStrictEqual(uris(['# comment\r\nfile:///a.js\r\n\r\nfile:///b.js', 'file:///a.js', 'not a uri']), ['file:///a.js', 'file:///b.js']);
  assert.strictEqual(uris([Array.from({ length: 40 }, (_, i) => 'file:///f' + i).join('\n')]).length, MAX);
});
