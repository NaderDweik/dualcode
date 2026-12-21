'use strict';

const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), cp = require('node:child_process');
const { repoMap, symbols } = require('../src/repomap');
const { hooks } = require('../src/features/context');
const { createWorkflow, advance, nextSteps, parse } = require('../src/workflow');
const { workflowPrompt } = require('../src/playbook');

function repo(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dualcode-map-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => cp.execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, stdio: 'ignore' });
  git('init', '-q');
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), text);
  };
  const commit = () => { git('add', '-f', '.'); git('commit', '-qm', 'fixture'); };
  const data = new Map(), store = { get: (key, d) => data.get(key) || d, update: async (key, value) => data.set(key, value) };
  return { cwd, write, commit, store, data };
}

for (const [ext, code, expected] of [
  ['js', 'export const size = 5; function run() {} class Item { async getAll() {} }\nclassName = "cold";', ['size', 'run', 'Item', 'getAll']],
  ['ts', 'export class Team { private static pick<T>(a:T): T { return a; } }', ['Team', 'pick']],
  ['py', 'class Pool:\n  async def fetch(self): pass', ['Pool', 'fetch']],
  ['go', 'type Item struct {}\nfunc (v *Item) Save() {}', ['Item', 'Save']],
  ['rs', 'struct Key; enum Mode {} trait Save {} impl Save for Key { fn run() {} } impl<T> Store<T> {}', ['Key', 'Mode', 'Save', 'run', 'Store']],
  ['java', 'public class Page { public void load() {} }', ['Page', 'load']],
  ['kt', 'class Page { fun load() {} }', ['Page', 'load']],
  ['cs', 'public class Page { public static void Load() {} }', ['Page', 'Load']],
  ['swift', 'class Page { func load() {} }', ['Page', 'load']],
  ['php', 'class Page { public function load() {} }', ['Page', 'load']],
  ['rb', 'class Page\n def self.load!\n end\nend', ['Page', 'load!']]
]) test('map extracts ' + ext + ' symbols', () => assert.deepEqual(symbols('page.' + ext, code), expected));

test('map filters generated and binary files, ranks named paths, dependencies, recent files and shallow paths', async t => {
  const r = repo(t);
  r.write('src/app.ts', "import { parse } from './utils/parser';\nconst m = require('../math');\nexport function run() {}");
  r.write('src/utils/parser.ts', 'export function parse() {}');
  r.write('math/index.js', 'export const pi = 3');
  r.write('deep/in/recent.py', 'def fetch(): pass');
  r.write('old.js', 'class Old {}');
  r.write('old/sub/older.js', 'class Older {}');
  for (const f of ['dist/d.js', 'build/b.js', 'vendor/v.js', 'node_modules/lib.js', 'a.min.js', 'package-lock.json', 'pnpm-lock.yaml', 'a.png']) r.write(f, 'bad');
  r.write('unknown', 'bad\0bytes');
  r.commit();
  // Seed the cached rows as if the original files had fallen outside the log window.
  await repoMap(r);
  const cached = [...r.data.values()][0];
  for (const row of cached.rows) if (row[0].startsWith('old')) row[2] = false;
  const map = await repoMap({ ...r, focus: 'Change src/app.ts.' });
  assert.deepEqual(map.split('\n'), ['src/app.ts: run', 'math/index.js: pi', 'src/utils/parser.ts: parse', 'deep/in/recent.py: fetch', 'old.js: Old', 'old/sub/older.js: Older']);
});

test('map fits all three budgets, limits workers to 60%, and refreshes after dirty and HEAD changes', async t => {
  const r = repo(t);
  const code = Array.from({ length: 24 }, (_, i) => 'function updateConfiguration' + i + '() {}').join('\n');
  for (let i = 0; i < 60; i++) r.write('config' + i + '.js', code);
  r.commit();
  for (const [eco, tokens] of [['eco', 1500], [undefined, 3000], ['max', 5000]]) for (const work of [false, true]) {
    const map = await repoMap({ ...r, focus: 'config55.js', eco, work });
    const cap = tokens * 4 * (work ? 0.6 : 1);
    assert.ok(map.startsWith('config55.js:') && map.length <= cap && map.length > cap - 700);
  }
  const rev = () => [...r.data.values()][0].rev;
  const first = rev();
  for (const name of ['one', 'two']) {
    r.write('config0.js', 'function ' + name + '() {}');
    assert.match(await repoMap(r), new RegExp('config0.js: ' + name));
    assert.notEqual(rev(), first);
  }
  const dirty = rev();
  r.commit();
  await repoMap(r);
  assert.notEqual(rev().split(':')[0], dirty.split(':')[0]);
});

test('plan validates bounded edits and only eco and balanced builders receive them', () => {
  const w = createWorkflow('update'), [step] = nextSteps(w);
  const plan = edits => advance(w, JSON.stringify({ packages: [{ files: 'view.ts', goal: 'Update', check: 'tests', edits }] }), step).packages[0];
  const edit = { file: 'view.ts', change: 'Add the title.' };
  assert.throws(() => parse({ packages: [{ edits: [{ file: 'index.js', change: null }] }] }), /edit change/);
  assert.match(workflowPrompt({ phase: 'plan' }), /"edits"/);
  for (const edits of [{}, [null], [{ ...edit, file: 7 }], [{ ...edit, change: ' ' }], Array(9).fill(edit)]) assert.throws(() => plan(edits));
  assert.equal(plan([{ ...edit, change: 'a'.repeat(500) }]).edits[0].change.length, 400);
  const pkg = plan([edit]);
  for (const eco of ['eco', 'balanced', undefined]) assert.match(workflowPrompt({ phase: 'work', eco, pkg }), /Apply this edit plan\.[\s\S]+view.ts: Add the title\./);
  assert.doesNotMatch(workflowPrompt({ phase: 'work', eco: 'max', pkg }), /Apply this edit plan/);
  assert.doesNotMatch(workflowPrompt({ phase: 'review', pkg }), /Apply this edit plan/);
});

test('runner events recognize literal reads, filter changed files and bound the prompt', async t => {
  const { cwd, write } = repo(t), job = {}, step = { id: 'plan' };
  const source = 'class Read {}\n' + Array.from({ length: 8 }, (_, i) => 'function f' + i + '() {}').join('\n');
  for (let i = 0; i < 50; i++) write(i + '.js', source);
  for (const [i, name] of ['Read', 'Grep', 'Glob'].entries()) await hooks.event({ cwd, job, step, type: 'tool', data: { name, detail: path.join(cwd, i + '.js') } });
  const command = `/bin/bash -lc "cat 3.js && sed -n '1,4p' 4.js; head -n 10 5.js; tail 6.js; nl -ba 7.js; rg 'class' 8.js; cat ../outside"`;
  await hooks.event({ cwd, job, step, type: 'command', data: { command } });
  assert.equal(Object.keys(job.reads).length, 9);
  assert.equal(job.reads['3.js'].symbols.length, 6);
  assert.equal(job.reads['4.js'].step, 'plan');
  write('0.js', 'class Changed {}');
  const ctx = { cwd, job, step: { id: 'review', phase: 'review' }, text: '' };
  await hooks.prompt(ctx);
  assert.match(ctx.text, /1.js \(Read, f0/);
  assert.doesNotMatch(ctx.text, /0.js/);
  await hooks.event({ cwd, job, step, type: 'command', data: { command: 'cat ' + Array.from({ length: 41 }, (_, i) => i + 9 + '.js').join(' ') } });
  ctx.text = '';
  await hooks.prompt(ctx);
  assert.equal(ctx.text.match(/\.js \(/g).length, 40);
});

test('answer cache keeps 50 entries per folder and refuses missing snapshots', async t => {
  const { cwd, store, data } = repo(t), tree = { head: 'abc', files: {} };
  const job = { mode: 'direct', answerProfile: 'lead', baseline: tree, result: 'answer' };
  for (let i = 0; i < 52; i++) await hooks.taskEnd({ cwd, store, files: [], after: tree, now: i, job: { ...job, goal: String(i) } });
  const list = [...data.values()][0];
  assert.equal(list.length, 50);
  assert.equal(list.at(-1).at, 2);
  await hooks.taskEnd({ cwd, store, files: [], after: null, now: 53, job: { ...job, goal: '51' } });
  assert.equal([...data.values()][0].length, 49);
});

test('plan and work prompts rank different files after the prefix and omit maps in review', async t => {
  const { cwd, store, write, commit } = repo(t);
  write('src/controller.js', 'class Controller {}');
  write('view.ts', 'class View {}');
  commit();
  const job = { goal: 'Update src/controller.js', workflow: { packages: [{ files: 'view.ts' }] } };
  const text = 'Stable rules\n\nCheckpoint data (JSON):\n{}';
  for (const phase of ['plan', 'work', 'review']) {
    const ctx = { cwd, store, cfg: {}, job, step: { phase, index: 0 }, text };
    await hooks.prompt(ctx);
    if (phase === 'review') assert.equal(ctx.text, text);
    else assert.ok(ctx.text.startsWith('Stable rules\n\nRepository map (ranked; open files only when needed):\n' + (phase === 'plan' ? 'src/controller.js' : 'view.ts')));
  }
});

test('cached answer has a muted source label and posts only its escaped log id on Ask again', () => {
  const vm = require('node:vm'), panel = {};
  panel.window = panel;
  for (const file of ['dc.js', 'features/context.js']) vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../media', file), 'utf8'), panel);
  let posted;
  panel.DC.api = { post: m => { posted = m; }, esc: s => s.replace(/"/g, '&quot;') };
  assert.equal(panel.DC.html('agent', { text: 'new' }), '');
  const html = panel.DC.html('agent', { id: '"123', cachedQuestion: 'private' });
  assert.match(html, /From an earlier answer · code unchanged/);
  assert.match(html, /data-id="&quot;123">Ask again/);
  assert.doesNotMatch(html, /private/);
  assert.ok(panel.DC.emit('action:askAgain', { dataset: { id: 'a1' } }));
  assert.deepEqual({ ...posted }, { type: 'askAgain', id: 'a1' });
});
