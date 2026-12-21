'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const FILES = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', '~/.claude/CLAUDE.md', '~/.codex/AGENTS.md'];
const TTL = 5 * 60000;
const cache = new Map();

// Never follow a project instruction file or a configuration directory into another file.
function regular(name, cwd, home) {
  try {
    const global = name.startsWith('~/');
    if (!global && !cwd) return;
    const file = global ? path.join(home, name.slice(2)) : path.join(cwd, name);
    if (global && !fs.lstatSync(path.dirname(file)).isDirectory()) return;
    if (fs.lstatSync(file).isFile()) return file;
  } catch {}
}

function estimate(cwd, home = os.homedir()) {
  function read(name) {
    const file = regular(name, cwd, home);
    if (file) try { return fs.readFileSync(file, 'utf8'); } catch {}
  }
  const files = [];
  for (const name of FILES) {
    const contents = read(name);
    if (contents !== undefined) files.push({ name, tokens: Math.ceil(contents.length / 4) });
  }
  let project = 0;
  try {
    const servers = JSON.parse(read('.mcp.json') || '{}').mcpServers;
    if (servers && typeof servers === 'object' && !Array.isArray(servers)) project = Object.keys(servers).length;
  } catch {}
  const toml = read('~/.codex/config.toml') || '';
  const headers = toml.match(/^[ \t]*\[mcp_servers\.(?:[\w-]+|"[^"\r\n]+"|'[^'\r\n]+')\][ \t]*(?:#.*)?\r?$/gm);
  return { files, project, codex: headers?.length || 0 };
}

function view({ view, cwd }) {
  const now = Date.now();
  let entry = cache.get(cwd);
  if (!entry || now >= entry.until) {
    entry = { until: now + TTL, data: estimate(cwd) };
    cache.set(cwd, entry);
  }
  view.ext.overhead = entry.data;
}

async function openInstruction({ name }, { root, vscode, post }) {
  if (!FILES.includes(name)) return;
  const file = regular(name, root(), os.homedir());
  if (file) try { return await vscode.window.showTextDocument(vscode.Uri.file(file)); } catch {}
  post('toast', { text: 'Could not open this instruction file.' });
}

module.exports = { estimate, hooks: { view }, messages: { openInstruction } };
