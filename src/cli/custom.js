'use strict';
// Your own slash commands, as in Claude Code: a Markdown file per command, its body is the prompt.
//   .dualcode/commands/<name>.md, .claude/commands/<name>.md   (this project; checked into the repo)
//   ~/.dualcode/commands/<name>.md, ~/.claude/commands/<name>.md (yours, in every project)
// Subfolders give a namespace: commands/git/pr.md is /git:pr. Optional frontmatter: description, argument-hint.
// In the body, $ARGUMENTS is everything after the command and $1 … $9 the words; @path mentions work as usual.
// A project command wins over a personal one with the same name; built-in commands always win.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function frontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([\w-]+)\s*:\s*(.*)$/.exec(line);
    if (kv) meta[kv[1].toLowerCase()] = kv[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return { meta, body: text.slice(m[0].length) };
}

function scan(dir, scope, out, prefix = '', depth = 0) {
  let names; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const d of names) {
    if (d.name.startsWith('.')) continue;
    const full = path.join(dir, d.name);
    if (d.isDirectory() && depth < 3) scan(full, scope, out, prefix + d.name + ':', depth + 1);
    else if (d.isFile() && /\.md$/i.test(d.name)) {
      const name = (prefix + d.name.replace(/\.md$/i, '')).toLowerCase().replace(/[^\w:-]/g, '-');
      if (out.has(name)) continue;
      let text = ''; try { const st = fs.statSync(full); if (st.size > 200000) continue; text = fs.readFileSync(full, 'utf8'); } catch { continue; }
      const { meta, body } = frontmatter(text);
      const first = body.split('\n').map(s => s.trim()).find(Boolean) || '';
      out.set(name, { name, file: full, scope, body, args: meta['argument-hint'] || '', desc: meta.description || first.replace(/^#+\s*/, '').slice(0, 80) || 'Your command' });
    }
  }
}

const cache = new Map();
function load(cwd, home = process.env.HOME || os.homedir()) {
  const key = cwd + '\0' + home, hit = cache.get(key);
  if (hit && Date.now() - hit.t < 3000) return hit.list;
  const out = new Map();
  for (const d of ['.dualcode', '.claude']) scan(path.join(cwd, d, 'commands'), 'project', out);
  for (const d of ['.dualcode', '.claude']) scan(path.join(home, d, 'commands'), 'personal', out);
  const list = [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
  cache.set(key, { t: Date.now(), list });
  return list;
}

function words(s) {
  const out = []; const re = /"([^"]*)"|'([^']*)'|(\S+)/g; let m;
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function expand(cmd, args = '') {
  const w = words(args);
  let text = cmd.body.replace(/\$ARGUMENTS\b/g, args).replace(/\$([1-9])\b/g, (_, n) => w[n - 1] ?? '');
  if (args && !/\$ARGUMENTS|\$[1-9]/.test(cmd.body)) text = text.replace(/\s*$/, '') + '\n\n' + args;
  return text.trim();
}

// The project's subagent files (.dualcode/agents/*.md, .claude/agents/*.md) join the team as custom roles: name and
// description from the frontmatter, the body as the role's brief. They are specialists the lead can give packages to,
// so they cost nothing extra; "kind: check" in the frontmatter makes one a check after every review (an extra step).
function agentRoles(cwd) {
  const out = new Map();
  for (const base of [cwd]) for (const d of ['.dualcode', '.claude']) {
    let names; try { names = fs.readdirSync(path.join(base, d, 'agents')); } catch { continue; }
    for (const f of names.filter(n => /\.md$/i.test(n)).sort()) {
      let text = ''; try { text = fs.readFileSync(path.join(base, d, 'agents', f), 'utf8').slice(0, 20000); } catch { continue; }
      const { meta, body } = frontmatter(text);
      let id = String(meta.name || f.replace(/\.md$/i, '')).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 40);
      if (['lead', 'supervisor', 'worker', 'reviewer'].includes(id)) id += '-agent';
      if (!id || out.has(id) || out.size >= 8) continue;
      const desc = String(meta.description || body.trim().split('\n')[0] || '').replace(/\s+/g, ' ').trim();
      if (!desc) continue;
      const kind = meta.kind === 'check' ? 'check' : 'build';
      out.set(id, { id, name: String(meta.name || id).slice(0, 30), does: desc.slice(0, 160), kind, chain: [], brief: body.trim().slice(0, 1500), from: path.join(d, 'agents', f) });
    }
  }
  return [...out.values()];
}

module.exports = { load, expand, frontmatter, words, agentRoles };
