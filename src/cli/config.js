'use strict';
// Settings for the terminal command. The same 'dualcode.*' keys as the editor, read from (later wins):
//   1. the defaults in package.json
//   2. your editors' user settings.json (VS Code, Cursor, Windsurf, VSCodium), oldest first, so the newest edit wins
//   3. ~/.dualcode/settings.json (keys with or without the 'dualcode.' prefix)
//   4. <project>/.vscode/settings.json
// So a team set up in the editor works in the terminal unchanged.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const pkg = require('../../package.json');

const EDITORS = ['Code', 'Code - Insiders', 'Cursor', 'Windsurf', 'VSCodium'];
// A project's own .vscode/settings.json comes with the repo, so it may only tune the run. Keys that pick commands to
// execute (profiles, MCP servers, allowed tools) are read from your user settings only, as VS Code does for untrusted folders.
const WORKSPACE_SAFE = new Set(['eco', 'rules', 'useProjectRules', 'progressFile', 'maxParallel', 'approvePlan', 'reviewBeforeApply',
  'strictRoles', 'roles', 'chatRole', 'reserveLeadCapacityAbove', 'idleTimeoutMinutes', 'isolateParallel', 'rolloverTokens', 'autoResume', 'answerStyle', 'reuseSessions',
  'fastPath', 'leanAsk', 'taskBudget', 'loopBreak', 'trustChecks', 'crossReview', 'trackRecord', 'pacing', 'stopOn', 'testImpact', 'learnFromReviews', 'localFirst', 'monorepo']);

// JSON with comments and trailing commas, as editors write it. Strings are kept intact.
function parseJsonc(text) {
  let out = '', i = 0, inStr = false;
  while (i < text.length) {
    const ch = text[i], next = text[i + 1];
    if (inStr) {
      out += ch;
      if (ch === '\\') { out += next ?? ''; i += 2; continue; }
      if (ch === '"') inStr = false;
      i++;
    } else if (ch === '"') { inStr = true; out += ch; i++; }
    else if (ch === '/' && next === '/') { while (i < text.length && text[i] !== '\n') i++; }
    else if (ch === '/' && next === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i += 2; }
    else { out += ch; i++; }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

function editorSettingsFiles(home = os.homedir(), platform = process.platform, env = process.env) {
  const base = platform === 'win32' ? env.APPDATA || path.join(home, 'AppData', 'Roaming')
    : platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
    : env.XDG_CONFIG_HOME || path.join(home, '.config');
  return EDITORS.map(e => path.join(base, e, 'User', 'settings.json'));
}

// The 'dualcode.*' keys of one settings file, without the prefix. Missing or broken files give {} plus a problem.
function readKeys(file, problems, { prefixed = true } = {}) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return {}; }
  let data;
  try { data = parseJsonc(text); } catch (e) { problems.push('Could not read ' + file + ': ' + e.message); return {}; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const out = {};
  for (const [k, v] of Object.entries(data)) {
    if (k.startsWith('dualcode.')) out[k.slice(9)] = v;
    else if (!prefixed) out[k] = v;
  }
  return out;
}

function defaults() {
  const props = pkg.contributes?.configuration?.properties || {};
  const out = {};
  for (const [k, v] of Object.entries(props)) if (k.startsWith('dualcode.') && 'default' in v) out[k.slice(9)] = v.default;
  return out;
}

// { get, sources, problems }: get(key) returns the merged value of 'dualcode.<key>'.
function loadConfig(cwd, { home = os.homedir(), platform = process.platform, env = process.env, dualcodeHome = path.join(home, '.dualcode') } = {}) {
  const problems = [], sources = [];
  const merged = defaults();
  const editors = editorSettingsFiles(home, platform, env)
    .map(f => { try { return { f, t: fs.statSync(f).mtimeMs }; } catch { return null; } })
    .filter(Boolean).sort((a, b) => a.t - b.t);
  for (const { f } of editors) {
    const keys = readKeys(f, problems);
    if (Object.keys(keys).length) { Object.assign(merged, keys); sources.push(f); }
  }
  const own = path.join(dualcodeHome, 'settings.json');
  const ownKeys = readKeys(own, problems, { prefixed: false });
  if (Object.keys(ownKeys).length) { Object.assign(merged, ownKeys); sources.push(own); }
  if (cwd) {
    // Per-folder settings: the editor's workspace file, then .dualcode/settings.json (plain keys), safe keys only.
    for (const [ws, prefixed] of [[path.join(cwd, '.vscode', 'settings.json'), true], [path.join(cwd, '.dualcode', 'settings.json'), false]]) {
      const wsKeys = readKeys(ws, problems, prefixed ? undefined : { prefixed: false }), skipped = [];
      for (const [k, v] of Object.entries(wsKeys)) { if (WORKSPACE_SAFE.has(k)) merged[k] = v; else skipped.push(prefixed ? 'dualcode.' + k : k); }
      if (Object.keys(wsKeys).length > skipped.length) sources.push(ws);
      if (skipped.length) problems.push('Ignored ' + skipped.join(', ') + ' in ' + ws + ': set these in your user settings.');
    }
  }
  return { get: k => (merged[k] === undefined ? undefined : JSON.parse(JSON.stringify(merged[k]))), sources, problems };
}

// Writes keys (without the 'dualcode.' prefix) to ~/.dualcode/settings.json, keeping every other key. A key set to
// undefined is removed. Refuses to overwrite a file it cannot read, so a typo there never loses your settings.
function saveOwn(dualcodeHome, patch) {
  const file = path.join(dualcodeHome, 'settings.json');
  let data = {};
  try { data = parseJsonc(fs.readFileSync(file, 'utf8')) || {}; }
  catch (e) { if (e.code !== 'ENOENT') throw new Error('Could not read ' + file + ' (' + e.message + '). Fix it, then try again.'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
  for (const [k, v] of Object.entries(patch)) { delete data['dualcode.' + k]; if (v === undefined) delete data[k]; else data[k] = v; }
  fs.mkdirSync(dualcodeHome, { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(file + '.tmp', file);
  return file;
}

module.exports = { saveOwn, loadConfig, parseJsonc, editorSettingsFiles, defaults, WORKSPACE_SAFE };
