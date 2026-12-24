'use strict';
// Turns engine log entries into terminal lines. Pure: no I/O, so it is tested directly.

const ESC = '\x1b[';
// A light terminal background gets deeper colours, so text keeps its contrast (set once the terminal answers).
const THEME = { light: false };
const setTheme = t => Object.assign(THEME, t);
function palette(color) {
  const wrap = (open, close) => (color ? s => ESC + open + 'm' + s + ESC + close + 'm' : s => String(s));
  const L = THEME.light;
  return {
    bold: wrap('1', '22'), dim: wrap('2', '22'), italic: wrap('3', '23'), red: wrap('31', '39'), green: wrap(L ? '38;5;28' : '32', '39'), yellow: wrap(L ? '38;5;136' : '33', '39'),
    blue: wrap(L ? '38;5;26' : '38;5;75', '39'), gray: wrap(L ? '38;5;244' : '90', '39'), cyan: wrap(L ? '38;5;30' : '36', '39'), magenta: wrap(L ? '38;5;127' : '38;5;177', '39'),
    // DualCode's own colour (periwinkle), its bright highlight, and the soft band behind your messages.
    accent: wrap(L ? '38;5;62' : '38;5;111', '39'), bright: wrap(L ? '1;38;5;17' : '1;38;5;231', '22;39'), band: wrap(L ? '48;5;254' : '48;5;236', '49')
  };
}

const PHASE = { plan: 'Plan', work: 'Build', review: 'Review', final: 'Final', direct: 'Answer', chat: 'Answer' };
const STATUS = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' };

function duration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  return m < 60 ? m + 'm ' + String(s % 60).padStart(2, '0') + 's' : Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm';
}
const compact = n => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n));

function costLines(cost, c) {
  if (!cost) return [];
  const parts = [];
  const time = duration(cost.durationMs);
  if (time) parts.push(time);
  if (cost.tokens) parts.push(compact(cost.tokens.read) + ' tokens read, ' + compact(cost.tokens.written) + ' written');
  for (const a of cost.accounts || []) parts.push(a.label + ' ' + a.deltas.map(d => (d.reset ? d.label + ' reset' : '+' + d.delta + '% ' + d.label)).join(', '));
  return parts.length ? [c.gray('  ' + parts.join(' · '))] : [];
}

// Each file with the package that changed it ("why"), when the plan had more than one package.
function fileLines(files, c, why = {}) {
  if (!files?.length) return [];
  const shown = files.slice(0, 20).map(f => '  ' + c.gray(STATUS[f.status] || 'M') + ' ' + f.path + (why[f.path] ? c.gray('  · ' + why[f.path]) : ''));
  if (files.length > 20) shown.push(c.gray('  … and ' + (files.length - 20) + ' more'));
  return ['', '  ' + c.bold('Changed ' + files.length + ' file' + (files.length === 1 ? '' : 's')), ...shown.map(l => '  ' + l)];
}

// Lines for one log entry, or [] to print nothing. label(id) gives a profile's display name. live: a session with the
// team panel on screen, which already shows who works on what, and the user's own words are on screen as typed.
// Near-duplicates in a list ("Commit the change, not requested" and "Committing math.js, which was not requested"):
// words are lower-cased and crudely stemmed, and an item that shares most of its words with an earlier one is dropped.
const STOP = new Set('a an the and or of to in on for with is it this that which was were be not no any as at by from its into'.split(' '));
const stem = w => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w).replace(/([b-df-hj-np-tv-z])\1$/, '$1');
function words(t) { return new Set(String(t).toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(w => w.length > 1 && !STOP.has(w)).map(stem)); }
function dedupe(items) {
  const kept = [];
  for (const it of items || []) {
    const w = words(it);
    if (!w.size) continue;
    if (kept.some(k => { let same = 0; for (const x of w) if (k.w.has(x)) same++; return same / Math.min(w.size, k.w.size) >= 0.6; })) continue;
    kept.push({ it, w });
  }
  return kept.map(k => k.it);
}
// A long report in a live session shows its first lines; /report prints all of it.
const FOLD = 14, FOLD_KEEP = 9;

// path or path:line in a line of text → an OSC 8 link to the file, when the file exists under root.
const PATHISH = /(^|[\s(`'"])((?:\.{0,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.[A-Za-z0-9]{1,8})(?::(\d+))?(?=$|[\s),:;`'".])/g;
function linkify(line, root) {
  if (!root || line.includes('\x1b]8;')) return line;
  const fs = require('node:fs'), path = require('node:path');
  return line.replace(PATHISH, (all, pre, file, ln) => {
    if (!file.includes('/') && !ln) return all;
    const abs = path.resolve(root, file);
    if (!abs.startsWith(path.resolve(root)) || !fs.existsSync(abs)) return all;
    const url = 'file://' + encodeURI(abs) + (ln ? '#L' + ln : '');
    return pre + '\x1b]8;;' + url + '\x07' + file + (ln ? ':' + ln : '') + '\x1b]8;;\x07';
  });
}
function renderEntry(e, opts = {}) {
  const out = renderPlain(e, opts);
  return opts.links && ['result', 'blocked', 'agent', 'step', 'warn'].includes(e.kind) ? out.map(l => linkify(l, opts.links)) : out;
}
function renderPlain(e, { color = true, verbose = false, label = id => id, cols = 80, live = false, full = false, seen = null } = {}) {
  const c = palette(color);
  const { markdown } = require('./tui');
  switch (e.kind) {
    case 'user': return live ? [] : [c.bold(c.blue('❯ ') + e.text)];
    case 'notice': return [c.gray('· ' + e.text)];
    case 'warn': return [c.yellow('! ' + e.text)];
    case 'error': return [c.red('✖ ' + e.text)];
    case 'route': {
      if (live && !verbose) return [];
      const step = e.phase === 'work' || e.phase === 'review' ? ' ' + (Number(e.index) + 1) : '';
      // The plan's usage ("40% of Weekly, All models") is shown once, and again only when it changes.
      let text = e.text || '';
      if (seen) {
        const parts = text.split(' · '), i = parts.findIndex(p => /^\d+% of /.test(p));
        if (i >= 0) { const who = label(e.profile); if (seen.usage?.[who] === parts[i]) parts.splice(i, 1); else (seen.usage = seen.usage || {})[who] = parts[i]; text = parts.join(' · '); }
      }
      return [c.cyan('→ ') + c.bold((PHASE[e.phase] || e.phase || e.role) + step) + ' ' + label(e.profile) + c.gray(text ? ' · ' + text : '')];
    }
    case 'plan': {
      const out = ['', c.blue('◆ ') + c.bold('Plan') + c.gray(' · ' + (e.packages || []).length + ' package' + ((e.packages || []).length === 1 ? '' : 's'))];
      if (e.text) out.push(...markdown(e.text, c, cols - 2, '  '));
      (e.packages || []).forEach((p, i) => {
        out.push(...require('./tui').wrap(String(p.goal), cols - 7, '  ' + c.blue(String(i + 1).padStart(2)) + '  ', '      '));
        if (verbose && p.files?.length) out.push(c.gray('      ' + p.files.join(', ')));
      });
      // A rough guess before the build starts, from typical step sizes: steps, minutes and tokens.
      if (!e.fast && (e.packages || []).length) {
        const g = require('../features/estimate').estimate({ packages: e.packages, dial: e.dial || 'balanced' });
        out.push(c.gray('  Estimate: about ' + g.steps + ' steps · ' + g.minutes + ' min · ' + require('./tui').compact(g.tokens) + ' tokens'));
      }
      out.push('');
      return out;
    }
    case 'agent': {
      // The answer, marked like a speaker: a blue dot on its first line.
      const body = markdown(e.text || '', c, cols - 2, '  ');
      const first = body.findIndex(l => l.trim());
      if (first >= 0) body[first] = (c.accent || c.blue)('●') + body[first].slice(1);
      return ['', ...body, ''];
    }
    case 'command': return verbose ? [c.gray('  $ ' + e.text)] : [];
    case 'tool': return verbose ? [c.gray('  ⎿ ' + label(e.profile) + ' · ' + e.text)] : [];
    case 'result':
    case 'blocked': {
      const ok = e.kind === 'result';
      let body = markdown(e.text || '', c, cols - 2, '  ');
      // Housekeeping DualCode does itself or never does unasked (commit, push, its own logs, "DualCode will run the tests")
      // is not work left for you: only real follow-ups are listed.
      const later = dedupe(e.deferred).filter(d => !/^(?:the )?(?:commit|push|cleanup|clean[- ]up|staging)\b|\b(?:commit(?:ting)?|push(?:ing)?)\b.*\b(?:left to|for) (?:dualcode|the user|you)\b|\.dualcode\/(?:out|logs)|^dualcode will\b|\(dualcode (?:runs|will run|ran) (?:it|them)\)|^(?:run(?:ning)? )?(?:the )?(?:npm|pnpm|yarn) (?:run )?test\b.*\b(?:dualcode|checks?)\b/i.test(String(d).trim()));
      if (live && !full && body.length > FOLD) body = [...body.slice(0, FOLD_KEEP), c.gray('  … ' + (body.length - FOLD_KEEP) + ' more lines · ') + (c.accent || c.blue)('/report') + c.gray(' shows the whole report')];
      const out = ['', ok ? c.green(c.bold('✔ Done')) : c.red(c.bold('✖ Blocked')), '', ...body];
      if (e.firstLook) out.push('', ...markdown(c.bold('Look at first: ') + e.firstLook, c, cols - 2, '  '));
      if (later.length) out.push('', '  ' + c.bold('Left for later'), ...later.flatMap(d => markdown('- ' + d, c, cols - 2, '  ')));
      // In a live session the finish card under the report shows the cost, so it is not repeated here.
      if (e.secrets?.length) out.push('', '  ' + c.red(c.bold('! Possible secrets in the code: ')) + e.secrets.slice(0, 4).map(x => x.what + ' at ' + x.file + ':' + x.line).join(', ') + c.gray('. Remove them before you commit.'));
      if (e.regression) out.push('', '  ' + c.red(c.bold('! ' + e.regression.command + ' fails on the finished tree')) + c.gray(' (the checks during the build passed):'), ...String(e.regression.tail).split('\n').map(l => c.gray('    ' + l.slice(0, cols - 6))));
      if (e.confidence) out.push('', '  ' + (e.confidence.level === 'high' ? c.green : e.confidence.level === 'medium' ? c.yellow : c.red)('● ') + c.gray(e.confidence.text));
      out.push(...fileLines(e.files, c, e.why), '', ...(live && ok ? [] : costLines(e.cost, c)));
      return out;
    }
    case 'changes': return [...fileLines(e.files, c), ...costLines(e.cost, c)];
    case 'cost': return costLines(e.cost, c);
    default: return verbose && e.text ? [c.gray('· ' + e.text)] : [];
  }
}

// One status line for the live run: "⠋ Build · 2 running · 1 of 4 verified · 1m 12s".
const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
function statusLine(view, tick, elapsed, { color = true } = {}) {
  const c = palette(color);
  const w = view?.job?.workflow;
  const bits = [];
  if (w) {
    const live = w.packages.filter(p => p.running), verified = w.packages.filter(p => p.verified).length;
    const work = live.length && live.every(p => p.phase === 'review') ? 'Reviewing' : 'Building';
    bits.push({ plan: 'Planning', work, final: 'Final pass', approve: 'Waiting for approval', blocked: 'Blocked', done: 'Finishing' }[w.phase] || 'Working');
    if (live.length) bits.push(live.length + ' running');
    if (w.packages.length) bits.push(verified + ' of ' + w.packages.length + ' verified');
  } else bits.push('Working');
  bits.push(duration(elapsed) || '0s');
  // The live meter: tokens this task has used so far, all models together.
  const used = Object.values(view?.job?.cost?.tokens || {}).reduce((a, t) => a + (t.input || 0) + (t.output || 0) + (t.cacheRead || 0) + (t.cacheWrite || 0), 0);
  if (used) bits.push(require('./tui').compact(used) + ' tokens');
  return c.blue(FRAMES[tick % FRAMES.length]) + ' ' + bits.join(c.gray(' · '));
}

module.exports = { dedupe, linkify, renderEntry, statusLine, duration, palette, setTheme, THEME };
