'use strict';
// Monorepos: when the folder has workspaces (npm/yarn/pnpm, Cargo, Go), the planner is told which packages exist and
// how to run one package's tests, so checks stay scoped to the package a step changed instead of the whole repo.
const fs = require('node:fs');
const path = require('node:path');

const read = f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const json = f => { try { return JSON.parse(read(f)); } catch { return null; } };

// Patterns like "packages/*" or "apps/web" → package folders (one level of *; ** is treated as *).
function expand(cwd, patterns) {
  const out = [];
  for (const raw of patterns.slice(0, 40)) {
    const pat = String(raw).replace(/^\.\//, '').replace(/\/\*\*$/, '/*').replace(/\/$/, '');
    if (pat.startsWith('!')) continue;
    if (pat.endsWith('/*')) {
      const base = pat.slice(0, -2);
      try { for (const d of fs.readdirSync(path.join(cwd, base), { withFileTypes: true })) if (d.isDirectory() && !d.name.startsWith('.')) out.push(base + '/' + d.name); } catch {}
    } else if (!pat.includes('*')) out.push(pat);
  }
  return [...new Set(out)].slice(0, 60);
}

function detect(cwd) {
  const pkg = json(path.join(cwd, 'package.json'));
  const ws = Array.isArray(pkg?.workspaces) ? pkg.workspaces : Array.isArray(pkg?.workspaces?.packages) ? pkg.workspaces.packages : null;
  const pnpm = read(path.join(cwd, 'pnpm-workspace.yaml'));
  if (pnpm) {
    const pats = [...pnpm.matchAll(/^\s*-\s*['"]?([^'"\n#]+?)['"]?\s*$/gm)].map(m => m[1]);
    if (pats.length) return { tool: 'pnpm', dirs: expand(cwd, pats), run: 'pnpm --filter <name> test' };
  }
  if (ws?.length) {
    const yarn = fs.existsSync(path.join(cwd, 'yarn.lock'));
    return { tool: yarn ? 'yarn' : 'npm', dirs: expand(cwd, ws), run: yarn ? 'yarn workspace <name> test' : 'npm test -w <folder>' };
  }
  const cargo = read(path.join(cwd, 'Cargo.toml')), m = cargo.match(/\[workspace\][\s\S]*?members\s*=\s*\[([^\]]*)\]/);
  if (m) return { tool: 'cargo', dirs: expand(cwd, [...m[1].matchAll(/"([^"]+)"/g)].map(x => x[1])), run: 'cargo test -p <name>' };
  const gowork = read(path.join(cwd, 'go.work'));
  if (gowork) {
    const uses = [...gowork.matchAll(/^\s*(?:use\s+)?(\.\/[^\s()]+)\s*$/gm)].map(x => x[1]);
    if (uses.length) return { tool: 'go', dirs: expand(cwd, uses), run: 'go test ./<folder>/...' };
  }
  return null;
}

function names(cwd, m) {
  return m.dirs.map(d => {
    const p = m.tool === 'cargo' ? (read(path.join(cwd, d, 'Cargo.toml')).match(/^\s*name\s*=\s*"([^"]+)"/m) || [])[1] : json(path.join(cwd, d, 'package.json'))?.name;
    return p && p !== d ? d + ' (' + p + ')' : d;
  });
}

const cache = new Map();
function prompt(ctx) {
  if (ctx.step?.phase !== 'plan' || ctx.cfg?.monorepo === false || !ctx.cwd) return;
  let m = cache.get(ctx.cwd);
  if (m === undefined) { m = detect(ctx.cwd); if (m) m.list = names(ctx.cwd, m); cache.set(ctx.cwd, m); }
  if (!m?.list?.length) return;
  ctx.text += '\n\nThis is a ' + m.tool + ' monorepo with ' + m.list.length + ' packages: ' + m.list.slice(0, 40).join(', ') +
    '. Keep each work package inside one of them where you can, and give it that package\'s own check (' + m.run + ') rather than the whole repo\'s.';
}
module.exports = { detect, expand, hooks: { prompt } };
