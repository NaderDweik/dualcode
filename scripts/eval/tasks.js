'use strict';
// Eval tasks: each is a tiny repo, one prompt, and a check that decides pass or fail on its own (no model judges).
const T = (id, prompt, files, verify, kind = 'task') => ({ id, prompt, files, verify, kind });
const pkg = JSON.stringify({ name: 'fixture', version: '1.0.0', scripts: { test: 'node --test' } }, null, 2);

module.exports = [
  T('fix-failing-test', 'the test in test/sum.test.js fails, fix the bug in src/sum.js (not the test)', {
    'package.json': pkg,
    'src/sum.js': "'use strict';\nmodule.exports = (a, b) => a - b;\n",
    'test/sum.test.js': "const t = require('node:test'), a = require('node:assert'), sum = require('../src/sum');\nt('adds', () => a.strictEqual(sum(2, 3), 5));\n"
  }, ['node', '--test'], 'fix'),
  T('add-function', 'add src/slug.js exporting slug(text): lowercase, spaces and punctuation to single dashes, no leading/trailing dash. Add tests in test/slug.test.js', {
    'package.json': pkg, 'README.md': '# fixture\n'
  }, ['node', '-e', "const s=require('./src/slug');const a=require('assert');a.strictEqual(s('Hello, World!'),'hello-world');a.strictEqual(s('  A  b '),'a-b');require('fs').accessSync('test/slug.test.js')"], 'feature'),
  T('rename-symbol', 'rename the function getUsr to getUser everywhere', {
    'package.json': pkg,
    'src/users.js': "'use strict';\nfunction getUsr(id) { return { id }; }\nmodule.exports = { getUsr };\n",
    'src/app.js': "'use strict';\nconst { getUsr } = require('./users');\nmodule.exports = () => getUsr(1);\n"
  }, ['node', '-e', "const fs=require('fs');const a=require('assert');for(const f of ['src/users.js','src/app.js'])a.ok(!fs.readFileSync(f,'utf8').includes('getUsr'));a.deepStrictEqual(require('./src/app')(),{id:1})"], 'refactor'),
  T('cli-flag', 'add a --shout flag to bin/hi.js that prints the greeting in upper case. Keep the default output the same', {
    'package.json': pkg,
    'bin/hi.js': "#!/usr/bin/env node\n'use strict';\nconsole.log('hello ' + (process.argv[2] || 'world'));\n"
  }, ['node', '-e', "const cp=require('child_process');const a=require('assert');a.strictEqual(cp.execFileSync('node',['bin/hi.js','ana']).toString().trim(),'hello ana');a.strictEqual(cp.execFileSync('node',['bin/hi.js','ana','--shout']).toString().trim(),'HELLO ANA')"], 'feature'),
  T('answer-question', 'what does src/cache.js evict first when it is full? one sentence', {
    'package.json': pkg,
    'src/cache.js': "'use strict';\n// A small cache.\nmodule.exports = class { constructor(n) { this.n = n; this.m = new Map(); }\n  get(k) { if (!this.m.has(k)) return; const v = this.m.get(k); this.m.delete(k); this.m.set(k, v); return v; }\n  set(k, v) { this.m.delete(k); this.m.set(k, v); if (this.m.size > this.n) this.m.delete(this.m.keys().next().value); } };\n"
  }, { answer: /least[- ]recently[- ]used|LRU|oldest (?:un)?used|least recently/i }, 'ask')
];
