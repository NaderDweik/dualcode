'use strict';
// Trust checks on what a build step added, for free (no model calls):
// - secrets: keys and tokens written into the code (they would be committed and pushed);
// - imports that resolve to nothing: a package that is not installed or declared is usually a made-up API;
// - a confidence line in the report, from the evidence the run actually produced.
// Findings go to the reviewer of that package ("check these first") and into the report.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { builtinModules } = require('node:module');

const SECRETS = [
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY( BLOCK)?-----/],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/],
  ['Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{30,}/],
  ['OpenAI key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{40,}/],
  ['Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ['Stripe key', /\b[sr]k_live_[A-Za-z0-9]{20,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
  ['Open VSX token', /\bovsxat_[A-Za-z0-9]{30,}/],
  ['password in a URL', /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/'"]+:[^\s@/'"]{6,}@[^\s'"]+/i]
];
const PLACEHOLDER = /(x{6,}|example|dummy|placeholder|your[_-]?(key|token)|<[^>]+>|\$\{|process\.env|changeme|redacted|\*{4,})/i;
const CODE = /\.(c|m)?[jt]sx?$/i;
const BUILTIN = new Set([...builtinModules, ...builtinModules.map(m => 'node:' + m)]);
const MAX_FILES = 80, MAX_BYTES = 400000;

const sh = (cwd, args) => new Promise(r => execFile('git', args, { cwd, windowsHide: true, timeout: 20000, maxBuffer: 16 << 20 }, (e, out) => r(e ? null : String(out))));

// Added lines per file since HEAD: tracked files from the diff, new files whole.
async function added(cwd) {
  const out = await sh(cwd, ['status', '--porcelain', '-uall', '-z']);
  if (out == null) return [];
  const files = [];
  for (const rec of out.split('\0')) {
    if (!rec || rec.length < 4) continue;
    const code = rec.slice(0, 2), file = rec.slice(3);
    if (/D/.test(code) || file.startsWith('.dualcode/') || /(^|\/)(node_modules|dist|build|vendor)\//.test(file)) continue;
    files.push({ file, untracked: code === '??' });
    if (files.length >= MAX_FILES) break;
  }
  const res = [];
  for (const f of files) {
    const abs = path.join(cwd, f.file);
    let st; try { st = fs.statSync(abs); } catch { continue; }
    if (!st.isFile() || st.size > MAX_BYTES) continue;
    let lines;
    if (f.untracked) {
      const buf = fs.readFileSync(abs);
      if (buf.includes(0)) continue;
      lines = buf.toString('utf8').split('\n').map((t, i) => ({ n: i + 1, t }));
    } else {
      const d = await sh(cwd, ['diff', '-U0', '--no-color', 'HEAD', '--', f.file]);
      if (!d) continue;
      lines = []; let n = 0;
      for (const l of d.split('\n')) {
        const h = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l);
        if (h) { n = Number(h[1]); continue; }
        if (l.startsWith('+') && !l.startsWith('+++')) lines.push({ n: n++, t: l.slice(1) });
      }
    }
    if (lines.length) res.push({ file: f.file, lines });
  }
  return res;
}

function secrets(files) {
  const out = [];
  for (const { file, lines } of files) {
    if (/(^|\/)(\.env\.example|.*\.(md|lock)|package-lock\.json)$/i.test(file) || /(^|\/)(test|tests|__tests__|fixtures?)\//i.test(file)) continue;
    for (const { n, t } of lines) {
      for (const [what, re] of SECRETS) {
        const m = re.exec(t);
        if (m && !PLACEHOLDER.test(m[0]) && !PLACEHOLDER.test(t.slice(Math.max(0, m.index - 20), m.index + m[0].length + 20))) { out.push({ file, line: n, what }); break; }
      }
    }
  }
  return out;
}

// Bare import specifiers in added lines that neither node_modules nor package.json know about.
const pkgName = s => (s.startsWith('@') ? s.split('/').slice(0, 2).join('/') : s.split('/')[0]);
function declared(root, from) {
  const names = new Set();
  for (let d = path.dirname(from); d.startsWith(root); d = path.dirname(d)) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'));
      if (j.name) names.add(j.name);
      for (const k of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) Object.keys(j[k] || {}).forEach(x => names.add(x));
      for (const k of Object.keys(j.imports || {})) names.add(k);
    } catch {}
    if (d === root) break;
  }
  return names;
}
function installed(root, from, name) {
  for (let d = path.dirname(from); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'node_modules', name))) return true;
    if (d === root || d === path.dirname(d)) return false;
  }
}
function imports(cwd, files) {
  const out = [];
  for (const { file, lines } of files) {
    if (!CODE.test(file)) continue;
    const abs = path.join(cwd, file), known = declared(cwd, abs);
    for (const { n, t } of lines) {
      const re = /(?:\brequire\(\s*|\bimport\s*\(\s*|\bfrom\s+|^\s*import\s+)(['"])([^'"\s]+)\1/g;
      let m;
      while ((m = re.exec(t))) {
        const spec = m[2];
        if (/^[./#~]|^[a-z]+:/i.test(spec) && !spec.startsWith('node:')) continue;
        if (BUILTIN.has(spec) || BUILTIN.has(spec.split('/')[0])) continue;
        const name = pkgName(spec);
        if (known.has(name) || installed(cwd, abs, name)) continue;
        out.push({ file, line: n, name });
      }
    }
  }
  return out;
}

async function scan(cwd) {
  const files = await added(cwd);
  return { secrets: secrets(files), imports: imports(cwd, files) };
}
const where = x => x.file + ':' + x.line;
function summary(t) {
  const parts = [];
  if (t.secrets.length) parts.push('possible ' + [...new Set(t.secrets.map(s => s.what))].join(', ') + ' at ' + t.secrets.slice(0, 4).map(where).join(', '));
  if (t.imports.length) parts.push('imports that resolve to nothing (not installed or declared): ' + t.imports.slice(0, 6).map(i => i.name + ' (' + where(i) + ')').join(', '));
  return parts.join('; ');
}

async function stepEnd(ctx) {
  const { step, job, cwd, cfg } = ctx;
  const pkg = job.workflow?.packages?.[step.index];
  if (pkg && ctx.result?.checkResult) pkg.checkPassed = !ctx.result.checkResult.exit;
  if (cfg?.trustChecks === false || step.phase !== 'work' || ctx.isolated || !pkg) return;
  let t; try { t = await scan(cwd); } catch { return; }
  pkg.trust = t;
  const s = summary(t);
  if (s) ctx.log?.({ kind: 'warn', index: step.index, text: 'Automatic check: ' + s + '.' });
  (job.trustFound ||= []).push(...t.secrets.map(x => ({ kind: 'secret', ...x })), ...t.imports.map(x => ({ kind: 'import', ...x })));
}
function prompt(ctx) {
  const pkg = ctx.job?.workflow?.packages?.[ctx.step?.index];
  if (ctx.step?.phase !== 'review' || !pkg?.trust) return;
  const s = summary(pkg.trust);
  if (s) ctx.text += '\n\nAutomatic checks flagged (verify each first; a real secret or a made-up import is a blocking problem): ' + s + '.';
}

// Confidence from evidence: checks that ran and passed, reviews passed first time, no flags.
function confidence(job) {
  const pk = job.workflow?.packages || [];
  if (!pk.length || job.workflow?.phase !== 'done') return null;
  const why = [], against = [];
  const checked = pk.some(p => p.checkPassed);
  const docsOnly = pk.every(p => Array.isArray(p.files) && p.files.length && p.files.every(f => /\.(?:md|mdx|txt|rst|png|jpe?g|gif|svg)$/i.test(f)));
  if (checked) why.push('checks ran'); else if (docsOnly) why.push('docs only, nothing to test'); else against.push('no test command ran');
  const repaired = pk.filter(p => (p.failures || 0) > 0).length;
  if (!repaired) why.push('every review passed first time'); else against.push(repaired + ' package' + (repaired > 1 ? 's' : '') + ' needed repair');
  const found = job.trustFound || [];
  if (found.length) against.push(found.length + ' automatic flag' + (found.length > 1 ? 's' : ''));
  if (job.workflow.fast) against.push('fast path: one build and one review');
  const proofs = pk.filter(p => p.proof);
  if (proofs.some(p => !p.proof.proved)) against.push('new tests do not fail without the change'); else if (proofs.length) why.push('new tests proved');
  const level = against.length === 0 ? 'high' : against.length === 1 && !found.length ? 'medium' : 'low';
  return { level, text: 'Confidence ' + level + ': ' + [...why, ...against].join(', ') };
}
// path → the goal of the package that owns it, only when there was more than one package to tell apart.
function reasons(job, files = []) {
  const pk = job.workflow?.packages || [];
  if (pk.length < 2) return null;
  const why = {};
  for (const f of files) {
    const p = pk.find(x => (x.files || []).some(y => f.path === y || f.path.startsWith(String(y).replace(/\/?$/, '/'))));
    if (p) why[f.path] = String(p.goal || '').split('\n')[0].replace(/[.]+$/, '').slice(0, 60);
  }
  return Object.keys(why).length ? why : null;
}
function taskEnd({ job, report, files }) {
  const why = reasons(job, files);
  if (why) report.why = why;
  const c = confidence(job);
  if (c) report.confidence = c;
  const s = (job.trustFound || []).filter(x => x.kind === 'secret');
  if (s.length) report.secrets = s.slice(0, 10);
}

module.exports = { SECRETS, scan, secrets, imports, summary, confidence, reasons, hooks: { stepEnd, prompt, taskEnd } };
