'use strict';

const path = require('node:path'), fs = require('node:fs/promises');
const { repoMap, symbols, sha1, readFile, revision } = require('../repomap');

// Parse only literal file arguments. Never evaluate a command from the runner.
function commandFiles(command) {
  const files = [];
  const source = command.replace(/^(?:\S*\/)?(?:ba|z)?sh\s+-[a-z]*c\s+(['"])([\s\S]*)\1$/, '$2');
  for (const part of source.split(/[;&|\n]/)) {
    const words = part.trim().match(/"[^"]*"|'[^']*'|[^\s]+/g) || [];
    const tool = path.basename(words.shift() || '');
    if (!['cat', 'sed', 'head', 'tail', 'nl', 'rg'].includes(tool)) continue;
    let pattern = tool === 'sed' || tool === 'rg';
    for (const word of words) {
      if (word === '--files') break;
      if (word === '-e' || word === '--regexp') { pattern = true; continue; }
      if (word.startsWith('-')) continue;
      if (pattern) { pattern = false; continue; }
      if (/^\d+$/.test(word) && (tool === 'head' || tool === 'tail')) continue;
      if (/^[<>]/.test(word)) break;
      files.push(word.replace(/^(['"])(.*)\1$/, '$2'));
    }
  }
  return files;
}

async function event({ step, job, cwd, type, data }) {
  const paths = type === 'command' ? commandFiles(data.command) :
    ['Read', 'Grep', 'Glob'].includes(data.name) ? [data.file_path || data.detail] : [];
  if (!paths.length) return;
  const root = await fs.realpath(cwd);
  for (const name of paths) {
    if (!name || /[\x00-\x1f]/.test(name)) continue;
    const file = path.relative(cwd, path.resolve(cwd, name)).split(path.sep).join('/');
    if (!file || file.startsWith('../') || file === '__proto__' || file.startsWith('.git/')) continue;
    const bytes = await readFile(root, file, 4 << 20);
    if (!bytes) continue;
    job.reads ||= {};
    job.reads[file] = { hash: sha1(bytes), step: step.id, symbols: symbols(file, bytes.toString(), 6) };
  }
}

async function earlierReads(cwd, job, step) {
  if (!job.reads) return '';
  const root = await fs.realpath(cwd), lines = [];
  for (const [file, read] of Object.entries(job.reads).reverse()) {
    if (read.step === step.id) continue;
    const bytes = await readFile(root, file, 4 << 20);
    if (bytes && sha1(bytes) === read.hash) lines.push(file + (read.symbols.length ? ' (' + read.symbols.join(', ') + ')' : ''));
    if (lines.length === 40) break;
  }
  return lines.length ? 'Already read by earlier steps and unchanged since:\n' + lines.join('\n') : '';
}

async function prompt(ctx) {
  const { step, job, cwd, home, cfg, store } = ctx;
  if (step.phase === 'direct') return;
  const sections = [], work = step.phase === 'work';
  if (step.phase === 'plan' || work) {
    const pkg = work && job.workflow.packages[step.index];
    const focus = pkg ? [pkg.goal, pkg.files, ...(pkg.scope || []), ...(pkg.edits || []).map(e => e.file)].join('\n') : job.goal;
    const map = await repoMap({ cwd, home, store, focus, eco: cfg.eco, work });
    if (map) sections.push('Repository map (ranked; open files only when needed):\n' + map);
  }
  const reads = await earlierReads(cwd, job, step);
  if (reads) sections.push(reads);
  if (!sections.length) return;
  const at = ctx.text.indexOf('Checkpoint data (JSON):\n');
  const extra = sections.join('\n\n');
  ctx.text = at < 0 ? ctx.text + '\n\n' + extra : ctx.text.slice(0, at) + extra + '\n\n' + ctx.text.slice(at);
}

const answers = cwd => 'answers:v1:' + cwd;
const WEEK = 7 * 86400000;
const answerKey = (goal, profile, rev) => sha1(JSON.stringify([goal.trim().replace(/\s+/g, ' ').toLowerCase(), profile, rev]));
function answer(ctx) {
  const { job, profile, store, cwd, now } = ctx;
  const rev = revision(job.baseline);
  if (!rev) return;
  const key = answerKey(job.goal, profile.id, rev);
  const hit = store.get(answers(cwd), []).find(a => a.key === key && now >= a.at && now - a.at <= WEEK);
  if (hit) ctx.answer = hit.text;
}

async function taskEnd({ job, cwd, files, after, store, now }) {
  if (job.mode !== 'direct' || job.cached || !job.result || !job.answerProfile) return;
  const rev = revision(job.baseline);
  if (!rev) return;
  const key = answerKey(job.goal, job.answerProfile, rev);
  const list = store.get(answers(cwd), []).filter(a => a.key !== key && now - a.at <= WEEK);
  if (!files.length && revision(after) === rev) list.unshift({ key, at: now, text: job.result });
  await store.update(answers(cwd), list.slice(0, 50));
}

async function askAgain(m, { engine, root, vscode, post }) {
  const cwd = root();
  if (!cwd || !vscode.workspace.isTrusted) return post('toast', { text: 'Open and trust a folder to run a task.' });
  const entry = engine.log(cwd).find(e => e.kind === 'agent' && e.id === m.id && e.cachedQuestion);
  if (entry) return engine.launch(cwd, { type: 'run', mode: 'direct', prompt: entry.cachedQuestion, preference: entry.profile, force: true });
}

module.exports = {
  hooks: { event, prompt, answer, taskEnd, forget: ({ store, cwd }) => store.update(answers(cwd), []) },
  messages: { askAgain }
};
