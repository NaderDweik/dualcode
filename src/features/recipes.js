'use strict';
// Recipes: reusable tasks in .dualcode/recipes/*.md. Front matter (name, description, mode, team) + a body with {{placeholders}}.

const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join('.dualcode', 'recipes');
let host = null;

const BUILTIN = [
  { id: 'new-api-endpoint', name: 'New API endpoint', description: 'Add an endpoint with validation, tests and docs.', mode: 'workflow',
    body: 'Add a new API endpoint: {{endpoint}}.\n\nWhat it should do: {{behavior}}\n\nFollow the existing routing, validation and error-handling patterns in this project. Add tests for the success path and for invalid input. Update the API docs if the project has them.' },
  { id: 'bug-fix', name: 'Bug fix with regression test', description: 'Find the root cause, fix it, and lock it in with a test.', mode: 'workflow',
    body: 'Fix this bug: {{bug}}\n\nFirst write a test that fails because of the bug. Find the root cause (not just the symptom), fix it, and confirm the new test passes along with the existing suite.' },
  { id: 'release-notes', name: 'Release notes', description: 'Write release notes from the git history.', mode: 'direct',
    body: 'Write release notes for changes since {{since}}.\n\nRead the git log and diff since that point. Group the notes into New, Improved and Fixed. Use plain language a user understands, one line per change. Show them here; do not edit any file.' }
];

// → { id, name, description, mode, team, body, inputs } from a recipe file's text.
function parse(text, id) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(String(text || ''));
  const meta = {}, body = (m ? m[2] : String(text || '')).trim();
  if (m) for (const line of m[1].split(/\r?\n/)) { const kv = /^([\w-]+):\s*(.*)$/.exec(line); if (kv) meta[kv[1].toLowerCase()] = kv[2].trim().replace(/^(['"])(.*)\1$/, '$2'); }
  const inputs = [];
  for (const x of body.matchAll(/\{\{\s*([\w-]+)\s*\}\}/g)) if (!inputs.includes(x[1])) inputs.push(x[1]);
  return { id, name: (meta.name || id).slice(0, 60), description: (meta.description || '').slice(0, 160), mode: meta.mode === 'direct' ? 'direct' : 'workflow', team: meta.team || '', body, inputs };
}
const fill = (body, values) => body.replace(/\{\{\s*([\w-]+)\s*\}\}/g, (_, k) => String(values?.[k] ?? '').trim());

const toFile = r => '---\nname: ' + r.name + '\ndescription: ' + r.description + '\nmode: ' + r.mode + '\n---\n' + r.body + '\n';
const TEMPLATE = '---\nname: My recipe\ndescription: What this recipe does, in one line.\nmode: workflow\n# team: Fast and cheap\n---\nDescribe the task here. Use {{input}} where you want to be asked for a value.\n';

const seen = new Map();
function list(cwd) {
  const dir = path.join(cwd, DIR);
  let names = [];
  try { names = fs.readdirSync(dir).filter(f => /^[\w.-]+\.md$/.test(f)).sort(); } catch {}
  const out = [];
  for (const f of names) {
    try {
      const mt = fs.statSync(path.join(dir, f)).mtimeMs, key = path.join(dir, f), id = f.slice(0, -3);
      let hit = seen.get(key);
      if (!hit || hit.mt !== mt) seen.set(key, hit = { mt, recipe: parse(fs.readFileSync(key, 'utf8'), id) });
      out.push({ ...hit.recipe, added: true });
    } catch {}
  }
  for (const b of BUILTIN) if (!out.some(r => r.id === b.id)) out.push({ ...parse(toFile(b), b.id), builtin: true });
  return out;
}

function view({ view, cwd }) {
  if (cwd) (view.ext ||= {}).recipes = list(cwd).map(({ body, ...r }) => r);
}

const ok = ctx => !!ctx.root() && ctx.vscode.workspace.isTrusted;
const writeNew = (cwd, id, text) => {
  fs.mkdirSync(path.join(cwd, DIR), { recursive: true });
  const f = path.join(cwd, DIR, id + '.md');
  if (!fs.existsSync(f)) fs.writeFileSync(f, text);
  return f;
};

async function newRecipe(ctx) {
  const cwd = ctx.root();
  if (!cwd || !ctx.vscode.workspace.isTrusted) return ctx.notify('Open and trust a folder to add a recipe.');
  let id = 'new-recipe', n = 1;
  while (fs.existsSync(path.join(cwd, DIR, id + '.md'))) id = 'new-recipe-' + ++n;
  await ctx.vscode.window.showTextDocument(ctx.vscode.Uri.file(writeNew(cwd, id, TEMPLATE)));
}

const messages = {
  'recipe:add': async (m, ctx) => {
    const b = BUILTIN.find(x => x.id === m.id);
    if (!ok(ctx) || !b) return;
    writeNew(ctx.root(), b.id, toFile(b));
    ctx.pushState();
    ctx.post('toast', { text: b.name + ' added to .dualcode/recipes.' });
  },
  'recipe:new': async (m, ctx) => newRecipe(ctx),
  'recipe:run': async (m, ctx) => {
    const cwd = ctx.root();
    if (!cwd || !ctx.vscode.workspace.isTrusted) return ctx.post('toast', { text: 'Open and trust a folder to run a task.' });
    const r = list(cwd).find(x => x.id === m.id);
    if (!r) return ctx.post('toast', { text: 'That recipe is gone.' });
    const missing = r.inputs.filter(k => !String(m.values?.[k] ?? '').trim());
    if (missing.length) return ctx.post('toast', { text: 'Fill in ' + missing.join(', ') + ' first.' });
    // The repo-supplied team is applied only once the launch is accepted (not when a task is still open or the request is refused).
    const onAccepted = r.team ? async () => { const presets = require('./presets'); if (!(await presets.applyByName(r.team, ctx))) ctx.post('toast', { text: 'Team preset “' + r.team + '” was not found. Running with your current team.' }); } : undefined;
    return ctx.engine.launch(cwd, { type: 'run', mode: r.mode, prompt: fill(r.body, m.values), preference: 'auto', ...(onAccepted && { onAccepted }) });
  }
};

module.exports = { parse, fill, list, toFile, BUILTIN, TEMPLATE, activate: ctx => {
  host = ctx;
  if (!ctx.context?.subscriptions || !ctx.vscode?.commands) return; // headless
  ctx.context.subscriptions.push(ctx.vscode.commands.registerCommand('dualcode.newRecipe', () => newRecipe(host)));
}, hooks: { view }, messages };
