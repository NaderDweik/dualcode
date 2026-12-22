'use strict';
// Turns engine log entries into terminal lines. Pure: no I/O, so it is tested directly.

const ESC = '\x1b[';
function palette(color) {
  const wrap = (open, close) => (color ? s => ESC + open + 'm' + s + ESC + close + 'm' : s => String(s));
  return {
    bold: wrap('1', '22'), dim: wrap('2', '22'), red: wrap('31', '39'), green: wrap('32', '39'), yellow: wrap('33', '39'),
    blue: wrap('38;5;75', '39'), gray: wrap('90', '39'), cyan: wrap('36', '39')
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
const indent = (text, pad) => String(text).split('\n').map(l => (l ? pad + l : l)).join('\n');

function costLines(cost, c) {
  if (!cost) return [];
  const parts = [];
  const time = duration(cost.durationMs);
  if (time) parts.push(time);
  if (cost.tokens) parts.push(compact(cost.tokens.read) + ' tokens read, ' + compact(cost.tokens.written) + ' written');
  for (const a of cost.accounts || []) parts.push(a.label + ' ' + a.deltas.map(d => (d.reset ? d.label + ' reset' : '+' + d.delta + '% ' + d.label)).join(', '));
  return parts.length ? [c.gray('  ' + parts.join(' · '))] : [];
}

function fileLines(files, c) {
  if (!files?.length) return [];
  const shown = files.slice(0, 20).map(f => '  ' + c.gray(STATUS[f.status] || 'M') + ' ' + f.path);
  if (files.length > 20) shown.push(c.gray('  … and ' + (files.length - 20) + ' more'));
  return ['', c.bold('Changed ' + files.length + ' file' + (files.length === 1 ? '' : 's')), ...shown];
}

// Lines for one log entry, or [] to print nothing. label(id) gives a profile's display name.
function renderEntry(e, { color = true, verbose = false, label = id => id } = {}) {
  const c = palette(color);
  switch (e.kind) {
    case 'user': return [c.bold(c.blue('❯ ') + e.text)];
    case 'notice': return [c.gray('· ' + e.text)];
    case 'warn': return [c.yellow('! ' + e.text)];
    case 'error': return [c.red('✖ ' + e.text)];
    case 'route': {
      const step = e.phase === 'work' || e.phase === 'review' ? ' ' + (Number(e.index) + 1) : '';
      return [c.cyan('→ ') + c.bold((PHASE[e.phase] || e.phase || e.role) + step) + ' ' + label(e.profile) + c.gray(e.text ? ' · ' + e.text : '')];
    }
    case 'plan': {
      const out = ['', c.bold('Plan') + (e.text ? ' ' + c.gray('· ' + e.text) : '')];
      (e.packages || []).forEach((p, i) => {
        out.push('  ' + c.blue(String(i + 1) + '.') + ' ' + p.goal);
        if (verbose && p.files?.length) out.push(c.gray('     ' + p.files.join(', ')));
      });
      out.push('');
      return out;
    }
    case 'agent': return ['', indent(e.text || '', '  '), ''];
    case 'command': return verbose ? [c.gray('  $ ' + e.text)] : [];
    case 'tool': return verbose ? [c.gray('  ⎿ ' + label(e.profile) + ' · ' + e.text)] : [];
    case 'result':
    case 'blocked': {
      const ok = e.kind === 'result';
      const out = ['', ok ? c.green(c.bold('✔ Done')) : c.red(c.bold('✖ Blocked')), '', indent(e.text || '', '  ')];
      if (e.firstLook) out.push('', c.bold('Look at first: ') + e.firstLook);
      if (e.deferred?.length) out.push('', c.bold('Left for later'), ...e.deferred.map(d => '  - ' + d));
      out.push(...fileLines(e.files, c), '', ...costLines(e.cost, c));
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
  return c.blue(FRAMES[tick % FRAMES.length]) + ' ' + bits.join(c.gray(' · '));
}

module.exports = { renderEntry, statusLine, duration, palette };
