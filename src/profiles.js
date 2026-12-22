'use strict';

// Profiles describe one way to run a model: which CLI, which model, which subscription (account).
// Several profiles can share an account (Opus, Sonnet and Haiku all draw on one Claude plan), and the
// same CLI can be signed in to several accounts by giving each profile its own configDir.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');

const ROLES = ['lead', 'supervisor', 'worker', 'reviewer'];
const CLIS = ['claude', 'codex', 'gemini', 'antigravity', 'cursor', 'opencode', 'copilot', 'qwen', 'aider', 'ollama', 'lmstudio', 'stdio'];
const ID = /^[a-z][a-z0-9_-]{0,39}$/;
const EFFORT = /^[a-z][a-z0-9_-]{0,19}$/i;
const cleanEffort = v => (typeof v === 'string' && EFFORT.test(v.trim()) ? v.trim().toLowerCase() : '');

const CLI_INFO = {
  claude: { label: 'Claude Code', configEnv: 'CLAUDE_CONFIG_DIR', install: 'npm install -g @anthropic-ai/claude-code' },
  codex: { label: 'Codex', configEnv: 'CODEX_HOME', install: 'npm install -g @openai/codex' },
  gemini: { label: 'Gemini CLI', configEnv: 'GEMINI_CLI_HOME', install: 'npm install -g @google/gemini-cli' },
  // Google's successor to Gemini CLI for personal accounts. Sign-in lives in the OS keyring, so one account per computer.
  antigravity: { label: 'Antigravity CLI', bin: 'agy', configEnv: null, install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' },
  // No documented config-dir variable for cursor, opencode, qwen and aider, so a profile's configDir has no effect on them.
  cursor: { label: 'Cursor Agent', bin: 'cursor-agent', configEnv: null, install: 'curl https://cursor.com/install -fsS | bash' },
  opencode: { label: 'OpenCode', configEnv: null, install: 'npm install -g opencode-ai' },
  copilot: { label: 'Copilot CLI', configEnv: 'COPILOT_HOME', install: 'npm install -g @github/copilot' },
  qwen: { label: 'Qwen Code', configEnv: null, install: 'npm install -g @qwen-code/qwen-code@latest' },
  aider: { label: 'Aider', configEnv: null, install: 'python -m pip install aider-install && aider-install' },
  // Local models: no account and no plan limits. They answer in text only (no file edits), so they serve as reviewer, check role and chat.
  ollama: { label: 'Ollama', configEnv: null, install: 'curl -fsSL https://ollama.com/install.sh | sh', local: true },
  lmstudio: { label: 'LM Studio', bin: 'node', configEnv: null, local: true },
  stdio: { label: 'Command', configEnv: null }
};

const DEFAULT_PROFILES = [
  { id: 'opus', label: 'Claude Opus', cli: 'claude', model: 'opus', roles: ['lead'] },
  { id: 'sonnet', label: 'Claude Sonnet', cli: 'claude', model: 'sonnet', roles: ['supervisor', 'reviewer'] },
  { id: 'haiku', label: 'Claude Haiku', cli: 'claude', model: 'haiku', roles: ['worker'] },
  { id: 'codex', label: 'Codex', cli: 'codex', model: '', roles: ['worker', 'reviewer', 'supervisor'] },
  { id: 'antigravity', label: 'Antigravity', cli: 'antigravity', model: '', roles: ['worker', 'reviewer'] },
  // Gemini CLI now serves only Code Assist Standard/Enterprise and paid API keys, so it shows up only when installed.
  { id: 'gemini', label: 'Gemini', cli: 'gemini', model: '', roles: ['worker', 'reviewer'], optional: true },
  // Optional: dropped without a trace unless the binary is found (see availableProfiles).
  { id: 'cursor', label: 'Cursor Agent', cli: 'cursor', model: '', roles: ['worker', 'reviewer'], optional: true },
  { id: 'opencode', label: 'OpenCode', cli: 'opencode', model: '', roles: ['worker', 'reviewer'], optional: true },
  { id: 'copilot', label: 'Copilot CLI', cli: 'copilot', model: '', roles: ['worker', 'reviewer'], optional: true },
  { id: 'qwen', label: 'Qwen Code', cli: 'qwen', model: '', roles: ['worker', 'reviewer'], optional: true },
  { id: 'aider', label: 'Aider', cli: 'aider', model: '', roles: ['worker'], optional: true },
  { id: 'ollama', label: 'Local model', cli: 'ollama', model: '', roles: ['reviewer'], optional: true }
];

// A permission rule Claude Code can read: a tool name, or Tool(spec) with no quotes, brackets or shell operators in the
// spec. For Bash the spec starts with a command name, not a shell or script keyword. Anything else is left out, as one
// broken rule makes Claude Code refuse to start ("…was read as a value of --allowedTools").
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'in', 'function', 'select', 'time',
  'const', 'let', 'var', 'return', 'import', 'export', 'catch', 'try', 'new', 'await', 'async', 'class', 'def', 'print', 'from']);
function validRule(rule) {
  const r = String(rule || '').trim();
  if (/^(?:[A-Z][A-Za-z0-9_]*|mcp__[\w-]+(?:__[\w-]+)?)$/.test(r)) return true;
  const m = /^([A-Z][A-Za-z0-9_]*)\(([^()'"`{};|&$<>\\]+)\)$/.exec(r);
  if (!m) return false;
  if (m[1] !== 'Bash') return true;
  const b = /^([A-Za-z0-9_.\/][\w.\/+@-]*)((?: [\w.\/@:=+,-]+)*?)(:\*)?$/.exec(m[2]);
  return !!b && !KEYWORDS.has(b[1]) && !/^\.+$/.test(b[1]);
}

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
    effort: cleanEffort(item.effort),
    command: typeof item.command === 'string' && item.command.trim() ? item.command.trim() : cli === 'stdio' ? '' : CLI_INFO[cli].bin || cli,
    optional: item.optional === true,
    args: item.args || [],
    roles,
    configDir,
    env,
    allowedTools: Array.isArray(item.allowedTools) ? item.allowedTools.filter(t => typeof t === 'string' && validRule(t)) : [],
    enabled: item.enabled !== false,
    contextWindow: Number.isFinite(item.contextWindow) && item.contextWindow > 8000 ? item.contextWindow : 0
  };
  // Profiles on the same CLI and config directory share one subscription unless an account id says otherwise.
  p.account = ID.test(String(item.account || '')) ? item.account : cli === 'stdio' ? p.id : configDir ? cli + ':' + configDir : cli;
  p.family = family(p);
  return p;
}

function profiles(configured, problems = [], find = findCli) {
  const defaults = !(Array.isArray(configured) && configured.length);
  const source = defaults ? DEFAULT_PROFILES : configured;
  const out = [];
  for (const item of source) {
    const p = normalize(item, problems);
    if (!p) continue;
    if (!defaults) p.optional = false; // Only built-in defaults may vanish; anything the user wrote stays visible.
    if (out.some(x => x.id === p.id)) { problems.push('Ignored a second profile named “' + p.id + '”.'); continue; }
    out.push(p);
  }
  // Optional default profiles whose binary is not installed are dropped silently: no card, no setup row.
  return availableProfiles(out, find);
}

// Raw defaults as they may be written to user settings: optional ones whose binary is missing are left out, the flag never is written.
function defaultList(find = findCli) {
  return DEFAULT_PROFILES.filter(p => !p.optional || find(CLI_INFO[p.cli].bin || p.cli)).map(({ optional, ...p }) => p);
}

function availableProfiles(list, find) {
  return list.filter(p => !p.optional || find(p.command));
}

// Role chains: explicit dualcode.roles wins; otherwise profiles that list the role, in configured order.
// Entries may be ids or { profile, effort }. custom = cleaned custom roles; each gets a chain under "custom:<id>".
function roleChains(list, configured = {}, custom = []) {
  const { entries } = require('./roles');
  const chains = {};
  for (const role of ROLES) {
    const explicit = entries(configured?.[role]).map(e => e.id).filter(id => list.some(p => p.id === id));
    chains[role] = explicit.length ? explicit : list.filter(p => p.roles.includes(role)).map(p => p.id);
  }
  // A reviewer chain falls back to supervisors, then the lead, so verification never silently disappears.
  if (!chains.reviewer.length) chains.reviewer = [...chains.supervisor];
  for (const role of ROLES) if (!chains[role].length) chains[role] = [...chains.lead];
  for (const r of custom) {
    const own = entries(r.chain).map(e => e.id).filter(id => list.some(p => p.id === id));
    chains['custom:' + r.id] = own.length ? own : [...(r.kind === 'check' ? chains.reviewer : chains.worker)];
  }
  return chains;
}

// Effort overrides from the same settings: { roleKey: { profileId: effort } }. Only entries that set one.
function roleEfforts(configured = {}, custom = []) {
  const { entries } = require('./roles');
  const out = {};
  const add = (key, chain) => { const m = {}; for (const e of entries(chain)) if (e.effort) m[e.id] = e.effort; if (Object.keys(m).length) out[key] = m; };
  for (const role of ROLES) add(role, configured?.[role]);
  for (const r of custom) add('custom:' + r.id, r.chain);
  return out;
}

const binCache = new Map();
// Every executable with this name, in search order (the first is what a shell would run).
function findAllCli(command, extraDirs = []) {
  if (!command) return [];
  if (path.isAbsolute(command)) return [command];
  const key = command + '\0' + extraDirs.join(path.delimiter) + '\0' + (process.env.PATH || '');
  if (binCache.has(key)) return binCache.get(key);
  const dirs = [...extraDirs, ...(process.env.PATH || '').split(path.delimiter), path.join(os.homedir(), '.local/bin'),
    path.join(os.homedir(), '.npm-global/bin'), path.join(os.homedir(), '.bun/bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  const nvm = path.join(os.homedir(), '.nvm/versions/node');
  try {
    for (const v of fs.readdirSync(nvm).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) dirs.push(path.join(nvm, v, 'bin'));
  } catch {}
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', ''] : [''];
  const found = [];
  for (const dir of dirs.filter(d => d && path.isAbsolute(d))) {
    for (const ext of exts) {
      const file = path.join(dir, command + ext);
      try { if (!found.includes(file)) { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) found.push(file); } } catch {}
    }
  }
  binCache.set(key, found);
  return found;
}
const findCli = (command, extraDirs) => findAllCli(command, extraDirs)[0] || '';
// After installing a CLI: look on disk again instead of trusting the cached "not found".
const forgetCli = () => { binCache.clear(); checkCache.clear(); };

function envFor(profile) {
  const env = { ...process.env, ...profile.env };
  const name = CLI_INFO[profile.cli]?.configEnv;
  if (name && profile.configDir) env[name] = profile.configDir;
  return env;
}

// Anything named claude/codex/gemini on PATH is not necessarily the real CLI. Ask it, once per file version.
const SIGNATURES = {
  // Each test must separate the real tool from same-named look-alikes (for example the older Go "opencode" has no `run` command).
  cursor: { args: ['--help'], test: t => /cursor/i.test(t) && t.includes('--output-format') },
  opencode: { args: ['--help'], test: t => /opencode/i.test(t) && /\brun\b/.test(t) && /\bserve\b/.test(t) },
  copilot: { args: ['--version'], test: t => /copilot/i.test(t) },
  qwen: { args: ['--help'], test: t => /qwen/i.test(t) && t.includes('--output-format') && t.includes('--approval-mode') },
  aider: { args: ['--version'], test: t => /^\s*aider\s+v?\d/im.test(t) },
  ollama: { args: ['--version'], test: t => /ollama/i.test(t) },
  claude: { args: ['--version'], test: t => /Claude Code/i.test(t) },
  codex: { args: ['--version'], test: t => /codex[- ]cli/i.test(t) },
  gemini: { args: ['--help'], test: t => t.includes('--output-format') && t.includes('--approval-mode') },
  antigravity: { args: ['--help'], test: t => /\bagy\b|antigravity/i.test(t) && t.includes('--output-format') && t.includes('--conversation') }
};
const checkCache = new Map();
const CHECK_TIMEOUT_MS = 15000; // Some CLIs take several seconds to print --help, more while others start in parallel.
// Only definite answers are cached (ok, or answered but not the real tool). A timeout or spawn error is asked again next time.
async function checkCli(bin, cli, env = process.env, { timeoutMs = CHECK_TIMEOUT_MS } = {}) {
  const sig = SIGNATURES[cli];
  if (!sig) return { ok: true, version: '', reason: '' };
  let mtime = 0;
  try { mtime = fs.statSync(bin).mtimeMs; } catch { return { ok: false, missing: true, version: '', reason: 'not found' }; }
  const key = cli + '\0' + bin + '\0' + mtime;
  if (checkCache.has(key)) return checkCache.get(key);
  let definite = true;
  const result = await new Promise(resolve => {
    try {
      cp.execFile(bin, sig.args, { timeout: timeoutMs, maxBuffer: 1 << 20, env, windowsHide: true }, (err, stdout, stderr) => {
        const text = String(stdout || '') + '\n' + String(stderr || '');
        if (sig.test(text)) resolve({ ok: true, version: sig.args[0] === '--version' ? (text.match(/\d+\.\d+\.\d+\S*/) || [''])[0] : '', reason: '' });
        else if (err?.killed) { definite = false; resolve({ ok: false, timedOut: true, version: '', reason: 'did not answer ' + sig.args[0] + ' in time' }); }
        else if (err && !text.trim()) { definite = false; resolve({ ok: false, version: '', reason: String(err.message || err) }); }
        else resolve({ ok: false, version: '', reason: 'unexpected ' + sig.args[0] + ' output' });
      });
    } catch (e) { definite = false; resolve({ ok: false, version: '', reason: String(e.message || e) }); }
  });
  if (definite) checkCache.set(key, result);
  return result;
}

// The binary to use for a command: the first one on the search path that really is this CLI.
// Probed in order; a timeout stops the search (state unknown, not cached). Runner and usage probe both come here.
async function resolveCli(command, cli, env = process.env, opts) {
  const all = findAllCli(command);
  if (!all.length) return { bin: '', ok: false, missing: true, reason: 'not found' };
  let first = null;
  for (const bin of all) {
    const fit = await checkCli(bin, cli, env, opts);
    if (fit.ok) return { ...fit, bin };
    if (fit.timedOut || fit.missing) return { ...fit, bin };
    first = first || { ...fit, bin };
  }
  return first;
}

module.exports = { validRule, forgetCli, cleanEffort, defaultList, availableProfiles, checkCli, resolveCli, findAllCli, ROLES, CLIS, CLI_INFO, DEFAULT_PROFILES, profiles, roleChains, roleEfforts, family, findCli, envFor, expandHome };
