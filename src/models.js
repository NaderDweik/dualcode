'use strict';

// Model catalogs for the team editor. Codex lists its own models (`codex debug models`) so nothing goes stale;
// Claude Code has no catalog command, so its documented aliases are listed here. Other CLIs: null (free text).

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const DAY = 864e5;
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const CLAUDE = [
  { id: 'fable', label: 'Fable', note: 'Newest and most capable.' },
  { id: 'opus', label: 'Opus', note: 'Deep reasoning for hard problems.' },
  { id: 'sonnet', label: 'Sonnet', note: 'Balanced speed and quality.' },
  { id: 'haiku', label: 'Haiku', note: 'Fastest and lightest on your plan.' }
].map(m => ({ ...m, efforts: CLAUDE_EFFORTS, defaultEffort: '' }));

// `codex debug models` JSON → visible models in priority order. Throws on anything that is not that shape.
function parseCodex(text) {
  const list = JSON.parse(text).models;
  if (!Array.isArray(list)) throw new Error('no models');
  return list.filter(m => m && m.visibility === 'list' && typeof m.slug === 'string' && m.slug)
    .sort((a, b) => (a.priority ?? 1e9) - (b.priority ?? 1e9))
    .map(m => {
      const efforts = (Array.isArray(m.supported_reasoning_levels) ? m.supported_reasoning_levels : []).map(l => l?.effort).filter(e => typeof e === 'string' && e);
      return { id: m.slug, label: String(m.display_name || m.slug), note: String(m.description || ''), efforts, defaultEffort: efforts.includes(m.default_reasoning_level) ? m.default_reasoning_level : '' };
    });
}

// `agy models` → one entry per model, its effort suffixes folded into efforts (gemini-helium-high → gemini-helium + high).
const AGY_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
function parseAgy(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    const m = line.match(/^\s*([a-z0-9][a-z0-9._-]*)\s{1,}\t?\s*(.+?)\s*$/i) || line.match(/^([a-z0-9][a-z0-9._-]*)\t(.+)$/i);
    if (!m || /^fetching/i.test(line)) continue;
    const [, slug, name] = m, lv = slug.match(/^(.*)-(low|medium|high|xhigh|max)$/);
    const id = lv ? lv[1] : slug, label = name.replace(/\s*\((?:low|medium|high|xhigh|max)\)\s*$/i, '');
    let row = out.find(x => x.id === id);
    if (!row) out.push(row = { id, label, note: '', efforts: [], defaultEffort: '' });
    if (lv && !row.efforts.includes(lv[2])) row.efforts.push(lv[2]);
  }
  for (const r of out) { r.efforts.sort((a, b) => AGY_LEVELS.indexOf(a) - AGY_LEVELS.indexOf(b)); r.defaultEffort = r.efforts.includes('medium') ? 'medium' : ''; }
  return out;
}

// Codex's own default: only the top-level `model` and `model_reasoning_effort` lines of config.toml (never auth files).
function codexDefault(configDir, env = process.env) {
  const dir = configDir || env.CODEX_HOME || path.join(os.homedir(), '.codex');
  let text;
  try { text = fs.readFileSync(path.join(dir, 'config.toml'), 'utf8'); } catch { return null; }
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) break; // keys after the first table header belong to that table
    const m = line.match(/^\s*(model|model_reasoning_effort)\s*=\s*(?:"([^"]*)"|'([^']*)')/);
    if (m) out[m[1]] = m[2] ?? m[3];
  }
  return out.model || out.model_reasoning_effort ? { model: out.model || '', effort: out.model_reasoning_effort || '' } : null;
}

// `ollama list` table (NAME ID SIZE MODIFIED) → models. Throws when there is no table.
function parseOllama(text) {
  const lines = String(text).split(/\r?\n/).filter(l => l.trim());
  if (!lines.length || !/^NAME\s+ID\b/i.test(lines[0])) throw new Error('no models');
  return lines.slice(1).map(l => {
    const id = l.trim().split(/\s+/)[0];
    const size = (l.match(/(\d+(?:\.\d+)?\s?[KMGT]B)\b/i) || [])[1] || '';
    return id ? { id, label: id, note: size ? 'Local · ' + size : 'Local', efforts: [], defaultEffort: '' } : null;
  }).filter(Boolean);
}

const memory = new Map();
const KEY = cli => 'dualcode.models.' + cli;

// run(bin, args, {timeout, env}) → stdout string (injected so tests need no CLI). store: {get, update} for the 24 h cache.
// onUpdate(cli) fires when a background refresh changed the list.
async function catalog(cli, { run, configDir = '', store, bin = cli, env, onUpdate } = {}) {
  let models;
  if (cli === 'claude') models = CLAUDE;
  else if ((cli === 'codex' || cli === 'ollama' || cli === 'antigravity') && run) {
    const fetchIt = async () => (cli === 'ollama' ? parseOllama(await run(bin, ['list'], { timeout: 8000, env }))
      : cli === 'antigravity' ? parseAgy(await run(bin, ['models'], { timeout: 20000, env })) : parseCodex(await run(bin, ['debug', 'models'], { timeout: 15000, env })));
    const save = list => { memory.set(cli, list); try { store?.update(KEY(cli), { at: Date.now(), models: list }); } catch {} };
    models = memory.get(cli);
    if (!models) {
      const saved = store?.get(KEY(cli));
      const fresh = saved && Array.isArray(saved.models) && saved.models.length && Date.now() - saved.at < DAY;
      if (fresh) {
        memory.set(cli, models = saved.models);
        fetchIt().then(list => { if (JSON.stringify(list) !== JSON.stringify(models)) { save(list); onUpdate?.(cli); } }).catch(() => {});
      } else {
        try { models = await fetchIt(); save(models); } catch { return null; }
      }
    }
    if (!models.length) return null;
  } else return null;
  return { models, fallback: cli === 'codex' ? codexDefault(configDir, env) : null };
}

// Efforts a model accepts, synchronously from what is already known; null when there is no catalog (leave effort alone).
function efforts(cli, model) {
  if (cli === 'claude') return CLAUDE_EFFORTS;
  if (cli !== 'codex' && cli !== 'antigravity') return null;
  const m = (memory.get(cli) || []).find(x => x.id === model);
  if (cli === 'antigravity') return m?.efforts?.length ? m.efforts : null;
  return m?.efforts?.length ? m.efforts : ['low', 'medium', 'high'];
}

module.exports = { efforts, catalog, parseCodex, parseAgy, parseOllama, codexDefault, CLAUDE, _reset: () => memory.clear() };
