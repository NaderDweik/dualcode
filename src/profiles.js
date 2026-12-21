'use strict';

// Profiles describe one way to run a model: which CLI, which model, which subscription (account).
// Several profiles can share an account (Opus, Sonnet and Haiku all draw on one Claude plan), and the
// same CLI can be signed in to several accounts by giving each profile its own configDir.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');

const ROLES = ['lead', 'supervisor', 'worker', 'reviewer'];
const CLIS = ['claude', 'codex', 'gemini', 'stdio'];
const ID = /^[a-z][a-z0-9_-]{0,39}$/;

const CLI_INFO = {
  claude: { label: 'Claude Code', configEnv: 'CLAUDE_CONFIG_DIR' },
  codex: { label: 'Codex', configEnv: 'CODEX_HOME' },
  gemini: { label: 'Gemini CLI', configEnv: 'GEMINI_CLI_HOME' },
  stdio: { label: 'Command', configEnv: null }
};

const DEFAULT_PROFILES = [
  { id: 'opus', label: 'Claude Opus', cli: 'claude', model: 'opus', roles: ['lead'] },
  { id: 'sonnet', label: 'Claude Sonnet', cli: 'claude', model: 'sonnet', roles: ['supervisor', 'reviewer'] },
  { id: 'haiku', label: 'Claude Haiku', cli: 'claude', model: 'haiku', roles: ['worker'] },
  { id: 'codex', label: 'Codex', cli: 'codex', model: '', roles: ['worker', 'reviewer', 'supervisor'] },
  { id: 'gemini', label: 'Gemini', cli: 'gemini', model: '', roles: ['worker', 'reviewer'] }
];

function expandHome(p) {
  if (typeof p !== 'string' || !p.trim()) return '';
  const v = p.trim();
  return v === '~' ? os.homedir() : v.startsWith('~/') ? path.join(os.homedir(), v.slice(2)) : v;
}

// Model family decides which per-model windows apply (for example Claude's "Opus only" weekly limit).
function family(profile) {
  const m = String(profile.model || '').toLowerCase();
  if (profile.cli === 'claude') {
    for (const f of ['opus', 'sonnet', 'haiku']) if (m.includes(f)) return f;
    return m ? 'other' : 'default';
  }
  return m || 'default';
}

function normalize(item, problems) {
  const where = item && item.id ? '“' + item.id + '”' : 'a profile';
  if (!item || typeof item !== 'object') { problems.push('Ignored a profile that is not an object.'); return null; }
  const cli = item.cli || item.adapter;
  if (!ID.test(String(item.id || ''))) { problems.push('Ignored ' + where + ': id must be lowercase letters, digits, - or _.'); return null; }
  if (!CLIS.includes(cli)) { problems.push('Ignored ' + where + ': cli must be one of ' + CLIS.join(', ') + '.'); return null; }
  if (cli === 'stdio' && (typeof item.command !== 'string' || !item.command.trim())) { problems.push('Ignored ' + where + ': a stdio profile needs a command.'); return null; }
  if (item.args !== undefined && (!Array.isArray(item.args) || !item.args.every(a => typeof a === 'string'))) { problems.push('Ignored ' + where + ': args must be a list of strings.'); return null; }
  const roles = Array.isArray(item.roles) ? item.roles.filter(r => ROLES.includes(r)) : [];
  const env = {};
  if (item.env && typeof item.env === 'object') {
    for (const [k, v] of Object.entries(item.env)) if (/^[A-Z_][A-Z0-9_]*$/.test(k) && typeof v === 'string') env[k] = v;
  }
  const configDir = expandHome(item.configDir);
  const p = {
    id: item.id,
    label: String(item.label || item.id).slice(0, 40),
    cli,
    model: typeof item.model === 'string' ? item.model.trim() : '',
    effort: typeof item.effort === 'string' ? item.effort.trim() : '',
    command: typeof item.command === 'string' && item.command.trim() ? item.command.trim() : cli === 'stdio' ? '' : cli,
    args: item.args || [],
    roles,
    configDir,
    env,
    allowedTools: Array.isArray(item.allowedTools) ? item.allowedTools.filter(t => typeof t === 'string' && t.trim()) : [],
    enabled: item.enabled !== false,
    contextWindow: Number.isFinite(item.contextWindow) && item.contextWindow > 8000 ? item.contextWindow : 0
  };
  // Profiles on the same CLI and config directory share one subscription unless an account id says otherwise.
  p.account = ID.test(String(item.account || '')) ? item.account : cli === 'stdio' ? p.id : configDir ? cli + ':' + configDir : cli;
  p.family = family(p);
  return p;
}

function profiles(configured, problems = []) {
  const source = Array.isArray(configured) && configured.length ? configured : DEFAULT_PROFILES;
  const out = [];
  for (const item of source) {
    const p = normalize(item, problems);
    if (!p) continue;
    if (out.some(x => x.id === p.id)) { problems.push('Ignored a second profile named “' + p.id + '”.'); continue; }
    out.push(p);
  }
  return out;
}

// Role chains: explicit dualcode.roles wins; otherwise profiles that list the role, in configured order.
function roleChains(list, configured = {}) {
  const chains = {};
  for (const role of ROLES) {
    const explicit = Array.isArray(configured?.[role]) ? configured[role].filter(id => list.some(p => p.id === id)) : [];
    chains[role] = explicit.length ? [...new Set(explicit)] : list.filter(p => p.roles.includes(role)).map(p => p.id);
  }
  // A reviewer chain falls back to supervisors, then the lead, so verification never silently disappears.
  if (!chains.reviewer.length) chains.reviewer = [...chains.supervisor];
  for (const role of ROLES) if (!chains[role].length) chains[role] = [...chains.lead];
  return chains;
}

const binCache = new Map();
function findCli(command, extraDirs = []) {
  if (!command) return '';
  if (path.isAbsolute(command)) return command;
  const key = command + '\0' + extraDirs.join(path.delimiter) + '\0' + (process.env.PATH || '');
  if (binCache.has(key)) return binCache.get(key);
  const dirs = [...extraDirs, ...(process.env.PATH || '').split(path.delimiter), path.join(os.homedir(), '.local/bin'),
    path.join(os.homedir(), '.npm-global/bin'), path.join(os.homedir(), '.bun/bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  const nvm = path.join(os.homedir(), '.nvm/versions/node');
  try {
    for (const v of fs.readdirSync(nvm).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) dirs.push(path.join(nvm, v, 'bin'));
  } catch {}
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', ''] : [''];
  let found = '';
  outer: for (const dir of dirs.filter(d => d && path.isAbsolute(d))) {
    for (const ext of exts) {
      const file = path.join(dir, command + ext);
      try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) { found = file; break outer; } } catch {}
    }
  }
  binCache.set(key, found);
  return found;
}

function envFor(profile) {
  const env = { ...process.env, ...profile.env };
  const name = CLI_INFO[profile.cli]?.configEnv;
  if (name && profile.configDir) env[name] = profile.configDir;
  return env;
}

// Anything named claude/codex/gemini on PATH is not necessarily the real CLI. Ask it, once per file version.
const SIGNATURES = {
  claude: { args: ['--version'], test: t => /Claude Code/i.test(t) },
  codex: { args: ['--version'], test: t => /codex[- ]cli/i.test(t) },
  gemini: { args: ['--help'], test: t => t.includes('--output-format') && t.includes('--approval-mode') }
};
const checkCache = new Map();
async function checkCli(bin, cli, env = process.env) {
  const sig = SIGNATURES[cli];
  if (!sig) return { ok: true, version: '', reason: '' };
  let mtime = 0;
  try { mtime = fs.statSync(bin).mtimeMs; } catch { return { ok: false, missing: true, version: '', reason: 'not found' }; }
  const key = cli + '\0' + bin + '\0' + mtime;
  if (checkCache.has(key)) return checkCache.get(key);
  const result = await new Promise(resolve => {
    try {
      cp.execFile(bin, sig.args, { timeout: 4000, maxBuffer: 1 << 20, env, windowsHide: true }, (err, stdout, stderr) => {
        const text = String(stdout || '') + '\n' + String(stderr || '');
        if (sig.test(text)) resolve({ ok: true, version: sig.args[0] === '--version' ? (text.match(/\d+\.\d+\.\d+\S*/) || [''])[0] : '', reason: '' });
        else resolve({ ok: false, version: '', reason: err?.killed ? 'did not answer ' + sig.args[0] + ' in time' : 'unexpected ' + sig.args[0] + ' output' });
      });
    } catch (e) { resolve({ ok: false, version: '', reason: String(e.message || e) }); }
  });
  checkCache.set(key, result);
  return result;
}

module.exports = { checkCli, ROLES, CLIS, CLI_INFO, DEFAULT_PROFILES, profiles, roleChains, family, findCli, envFor, expandHome };
