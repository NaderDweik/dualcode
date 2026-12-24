'use strict';
// /replay: every finished run is kept as a small recording (its log entries and their times).
// Play one back in the terminal, sped up, or export it as an asciinema v2 .cast to share.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { renderEntry } = require('./render');

const KEEP = 30;
const dirOf = (home = process.env.DUALCODE_HOME || path.join(os.homedir(), '.dualcode')) => path.join(home, 'replays');

// The last run in a log: from the last thing you asked to the end.
function slice(log = []) {
  let i = log.length - 1;
  while (i >= 0 && log[i].kind !== 'user') i--;
  return i < 0 ? [] : log.slice(i).filter(e => !e.quick);
}

const stamp = t => new Date(t).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

function save(home, log, now = Date.now(), cwd = '') {
  const entries = slice(log);
  if (entries.length < 2) return null;
  const dir = dirOf(home);
  fs.mkdirSync(dir, { recursive: true });
  const id = stamp(entries[0].t || now);
  const rec = { v: 1, id, at: entries[0].t || now, goal: String(entries[0].text || '').slice(0, 200), cwd, entries };
  fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(rec));
  // Keep the newest recordings; these files are ours, written above.
  const all = list(home);
  for (const old of all.slice(KEEP)) try { fs.unlinkSync(path.join(dir, old + '.json')); } catch { /* gone already */ }
  return rec;
}

// Recording ids, newest first.
function list(home) {
  try { return fs.readdirSync(dirOf(home)).filter(f => /^\d{8}-\d{6}\.json$/.test(f)).map(f => f.slice(0, -5)).sort().reverse(); }
  catch { return []; }
}
function load(home, id) {
  try { return JSON.parse(fs.readFileSync(path.join(dirOf(home), id + '.json'), 'utf8')); } catch { return null; }
}

// When each entry shows. Real gaps are divided by the speed, then held between a beat and a breath,
// so a 20-minute run with one long build still reads as a story.
function timeline(entries, { speed = 10, min = 60, max = 1400 } = {}) {
  let at = 0;
  return entries.map((e, i) => {
    if (i) at += Math.max(min, Math.min(max, ((e.t || 0) - (entries[i - 1].t || 0)) / speed));
    return { at: Math.round(at), entry: e };
  });
}

const lengthOf = entries => entries.length > 1 ? (entries[entries.length - 1].t || 0) - (entries[0].t || 0) : 0;
const human = ms => { const s = Math.round(ms / 1000); return s < 60 ? s + 's' : Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's'; };
const labeler = profiles => id => (profiles || []).find(p => p.id === id)?.label || id;

// asciinema v2: a JSON header line, then one [seconds, "o", text] line per write.
function cast(rec, { cols = 100, rows = 32, profiles = [] } = {}) {
  const label = labeler(profiles);
  const title = 'DualCode · ' + (rec.goal || 'a run').slice(0, 80);
  const head = { version: 2, width: cols, height: rows, timestamp: Math.round((rec.at || Date.now()) / 1000), idle_time_limit: 2, title, env: { TERM: 'xterm-256color', SHELL: '/bin/sh' } };
  const out = [JSON.stringify(head)];
  const steps = timeline(rec.entries, { speed: 1, min: 80, max: 2000 });
  for (const { at, entry } of steps) {
    const lines = renderEntry(entry, { color: true, label, cols });
    if (lines.length) out.push(JSON.stringify([+(at / 1000).toFixed(3), 'o', lines.join('\r\n') + '\r\n']));
  }
  return out.join('\n') + '\n';
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function play(ctx, rec) {
  const c = ctx.c, label = labeler(ctx.cfg?.profiles);
  const cols = (ctx.cols?.() || 80);
  const real = lengthOf(rec.entries);
  // 10× by default; long runs speed up so the whole replay fits in about 12 seconds.
  const speed = Math.max(10, Math.ceil(real / 12000));
  const moving = ctx.stdout?.isTTY !== false && (c?.fx?.motion ?? 2) >= 2;
  ctx.print(['', '  ' + c.bold('▶ Replay') + c.gray(' · ' + human(real) + (moving ? ' at ' + speed + '×' : '') + ' · ' + new Date(rec.at).toLocaleString()), '']);
  let last = 0;
  // Esc, q or Ctrl+C stops it; anything else typed meanwhile goes back to the input box.
  const stdin = ctx.stdin || process.stdin, listen = moving && stdin.isTTY && typeof stdin.setRawMode === 'function';
  let stop = false, wake = null;
  const kept = [];
  const onKey = d => { const k = String(d); if (/^(\x1b|q|\x03)$/.test(k)) { stop = true; wake?.(); } else kept.push(d); };
  if (listen) { stdin.setRawMode(true); stdin.on('data', onKey); stdin.resume(); }
  const nap = ms => new Promise(res => { const t = setTimeout(res, ms); wake = () => { clearTimeout(t); res(); }; });
  ctx.print([c.gray('  esc stops')]);
  try {
  for (const { at, entry } of timeline(rec.entries, { speed })) {
    if (moving) await nap(at - last);
    if (stop) break;
    last = at;
    const lines = renderEntry(entry, { color: c?.fx ? !!c.fx.color : true, label, cols });
    if (lines.length) ctx.print(lines);
  }
  } finally {
    if (listen) { stdin.off('data', onKey); stdin.setRawMode(false); stdin.pause(); for (const d of kept.reverse()) stdin.unshift(d); }
  }
  if (stop) { ctx.print(['', c.gray('  ■ stopped · /replay plays it again')]); return; }
  ctx.print(['', c.gray('  ■ end of replay · /replay chat, office or boss plays it another way · /replay export saves a .cast'), '']);
}

async function run(ctx, arg = '') {
  const c = ctx.c, home = ctx.home;
  const [word, n] = String(arg).trim().split(/\s+/);
  // This folder's runs first: /replay in one project never plays another project's run.
  const all = list(home), ids = [...all.filter(id => load(home, id)?.cwd === ctx.cwd), ...all.filter(id => load(home, id)?.cwd !== ctx.cwd)];
  const hereCount = ids.filter(id => load(home, id)?.cwd === ctx.cwd).length;
  const pick = k => { const i = Math.max(1, parseInt(k, 10) || 1) - 1; return ids[i] ? load(home, ids[i]) : null; };
  // Before anything was saved, the current log still holds the last run.
  const fresh = () => { const entries = slice(ctx.engine?.log?.(ctx.cwd) || []); return entries.length > 1 ? { at: entries[0].t, goal: entries[0].text, entries, id: stamp(entries[0].t || Date.now()) } : null; };

  if (word === 'list') {
    if (!ids.length) return ctx.print([c.gray('  No recordings yet. Every finished run is saved here.')]);
    return ctx.print(['', ...ids.slice(0, 12).map((id, i) => {
      const r = load(home, id);
      return '  ' + c.bold(String(i + 1).padStart(2)) + '  ' + c.gray(new Date(r?.at || 0).toLocaleString().padEnd(22)) + ' ' + String(r?.goal || '').replace(/\s+/g, ' ').slice(0, Math.max(20, (ctx.cols?.() || 80) - 50)) + (r?.cwd && r.cwd !== ctx.cwd ? c.gray('  · ' + path.basename(r.cwd)) : '');
    }), '', c.gray('  /replay 2 plays the second · /replay export 2 saves it as .cast'), '']);
  }
  const first = () => (hereCount ? pick(1) : fresh());
  const rec = word === 'export' ? (n ? pick(n) : first()) : word ? pick(word) : first();
  if (!rec) return ctx.print([c.gray('  No run in this folder yet. Ask the team for something, then try /replay again.' + (ids.length ? ' /replay list shows runs from other folders.' : ''))]);
  if (word === 'export') {
    const file = path.join(ctx.cwd || process.cwd(), 'dualcode-' + rec.id + '.cast');
    fs.writeFileSync(file, cast(rec, { cols: Math.min(120, ctx.cols?.() || 100), profiles: ctx.cfg?.profiles }));
    return ctx.print(['', '  ' + c.green('✓') + ' Saved ' + c.bold(path.basename(file)), c.gray('  asciinema play ' + path.basename(file) + '   ·   or upload it with asciinema upload'), '']);
  }
  return play(ctx, rec);
}

module.exports = { slice, save, list, load, timeline, cast, run, dirOf };
