'use strict';
// Test impact: the check after a build step runs the tests that touch the changed files instead of the whole suite,
// when the runner can say which those are. Jest and Vitest find them themselves; for `node --test` and pytest the test
// files that import a changed module (or are named after it) are picked. Nothing found → the full command runs.
// The full suite still runs at the end (regression watch), so a narrowed check never hides a break.
const fs = require('node:fs');
const path = require('node:path');

const TESTFILE = /(^|\/)(test|tests|__tests__|spec)\/.*\.(c|m)?[jt]sx?$|\.(test|spec)\.(c|m)?[jt]sx?$/;
const PYTEST = /(^|\/)test_[^/]+\.py$|_test\.py$/;
const SKIP = /(^|\/)(node_modules|\.git|\.dualcode|dist|build|coverage|\.venv|venv)(\/|$)/;

function walk(root, keep, max = 4000) {
  const out = [], stack = [''];
  while (stack.length && out.length < max) {
    const rel = stack.pop();
    let list; try { list = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { continue; }
    for (const d of list) {
      const r = rel ? rel + '/' + d.name : d.name;
      if (SKIP.test(r)) continue;
      if (d.isDirectory()) stack.push(r); else if (keep(r)) out.push(r);
    }
  }
  return out;
}
const stem = f => path.basename(f).replace(/\.(test|spec)(?=\.)/, '').replace(/^test_|_test(?=\.py$)/, '').replace(/\.[^.]+$/, '');

// Tests that import one of the changed modules, or the changed tests themselves.
function related(root, changed, pattern) {
  const tests = walk(root, f => pattern.test(f));
  const pick = new Set(changed.filter(f => pattern.test(f)));
  const mods = changed.filter(f => !pattern.test(f)).map(stem).filter(s => s && s !== 'index');
  if (!mods.length) return [...pick];
  const re = new RegExp('(?:require\\(|from |import\\(|import )[\'"][^\'"]*\\b(' + mods.map(m => m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(?:\\.[a-z]+)?[\'"]|^\\s*(?:from|import)\\s+[\\w.]*\\b(' + mods.join('|') + ')\\b', 'm');
  for (const t of tests) {
    if (pick.size >= 40) break;
    if (mods.includes(stem(t))) { pick.add(t); continue; }
    try { if (re.test(fs.readFileSync(path.join(root, t), 'utf8').slice(0, 20000))) pick.add(t); } catch {}
  }
  return [...pick];
}

// args (argv of the check) + changed files → narrowed argv, or the same argv when it cannot be narrowed safely.
function narrow(args, changed, root) {
  const line = args.join(' ');
  const code = changed.filter(f => !SKIP.test(f));
  if (!code.length || code.some(f => /(^|\/)(package\.json|.*\.config\.[cm]?[jt]s|tsconfig.*\.json|conftest\.py|pytest\.ini|setup\.cfg|pyproject\.toml)$/.test(f))) return args;
  if (/^npx jest$/.test(line)) return [...args, '--findRelatedTests', ...code];
  if (/^npx vitest run$/.test(line)) return ['npx', 'vitest', 'related', '--run', ...code];
  if (/^node --test$/.test(line)) { const t = related(root, code, TESTFILE); return t.length ? [...args, ...t] : args; }
  if (/^(python -m )?pytest$/.test(line)) { const t = related(root, code, PYTEST); return t.length ? [...args, ...t] : args; }
  return args;
}
module.exports = { narrow, related };
