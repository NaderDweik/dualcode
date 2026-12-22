'use strict';
// Terminal drawing for the session: intent routing, markdown, the header card, the live team panel and the input box.
// Pure string functions (no I/O) so they are tested directly; main.js does the writing.

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const visible = s => String(s).replace(ANSI, '');
// Display width: wide (CJK, emoji) characters take two cells.
function width(s) {
  let w = 0;
  for (const ch of visible(s)) {
    const cp = ch.codePointAt(0);
    w += cp >= 0x1100 && (cp <= 0x115f || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0x1f300 && cp <= 0x1faff)) ? 2 : 1;
  }
  return w;
}
// Cut a styled string to n cells, keeping the escape codes and resetting at the end.
function truncate(s, n) {
  if (width(s) <= n) return s;
  let out = '', w = 0;
  for (const part of String(s).split(/(\x1b\[[0-9;?]*[A-Za-z])/)) {
    if (/^\x1b\[/.test(part)) { out += part; continue; }
    for (const ch of part) { const cw = width(ch); if (w + cw > n - 1) return out + '…\x1b[0m'; out += ch; w += cw; }
  }
  return out;
}
const pad = (s, n) => s + ' '.repeat(Math.max(0, n - width(s)));

// ——— what to do with an entry: a quick answer or a team task ———
const TASK_VERBS = 'fix|add|build|create|implement|make|write|refactor|rename|remove|delete|update|change|migrate|upgrade|convert|move|replace|optimi[sz]e|improve|test|debug|setup|set up|install|redesign|design|port|translate|clean|split|merge|rewrite|generate|scaffold|integrate|wire|hook up|extract|bump|deploy|ship|document|lint|format|speed up|resolve|handle|support|enable|disable|polish|restyle|cover';
const LEAD_IN = '(?:(?:please|pls|ok|okay|now|so|then|also|and|hey)[,\\s]+)*(?:(?:can|could|would|will) you\\s+|i (?:want|need) (?:you )?to\\s+|i(?:\'d| would) like (?:you )?to\\s+|let\'?s\\s+|go ahead and\\s+|help me\\s+|try to\\s+)?';
const TASK_RE = new RegExp('^' + LEAD_IN + '(?:' + TASK_VERBS + ')\\b', 'i');
const QUESTION_RE = /^(?:what|why|how|where|when|who|whom|which|whose|is|are|was|were|does|do|did|can|could|should|would|will|explain|describe|tell me|show me|summari[sz]e|list|compare|walk me through|what's|whats|how's|is there|are there)\b/i;
const GREET = '(?:h+i+|he+y+|hello+|hell+o+|yo+|sup|hola|salam|marhaba|ahlan|thanks?|thank you|thx|ty|ok+|okay|k|cool|nice|great|awesome|perfect|good (?:morning|afternoon|evening|night)|bye|lol|haha+|wow|gm|gn)';
const SMALL_TALK_RE = new RegExp('^(?:' + GREET + '|how are (?:you|u)|how\'?s it going|what\'?s up|whats up|who are (?:you|u)|what are (?:you|u))' +
  '(?:[\\s,]+(?:there|again|man|bro|dude|buddy|dualcode|claude|mate|so much|a lot|guys|all|everyone|you|u))*[\\s!.?😀-🙏👋👍🔥❤️]*$', 'iu');

// 'small' for small talk (answered without the coding agent), 'chat' for questions, 'task' for work. Code blocks or long texts are tasks: they come with something to do.
function intent(text) {
  const t = String(text).trim();
  if (!t) return 'chat';
  if (SMALL_TALK_RE.test(t)) return 'small';
  if (TASK_RE.test(t)) return 'task';
  if (/```/.test(t) || t.length > 600) return 'task';
  if (QUESTION_RE.test(t) || /\?\s*$/.test(t)) return 'chat';
  return t.split(/\s+/).length <= 4 ? 'chat' : 'task';
}

// ——— markdown, the parts that matter in a terminal ———
function inline(s, c) {
  return s
    .replace(/`([^`]+)`/g, (_, code) => c.cyan(code))
    .replace(/\*\*([^*]+)\*\*/g, (_, b) => c.bold(b))
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, (_, pre, i) => pre + c.italic(i))
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, (_, label, url) => label + c.gray(' (' + url + ')'));
}
// Wrap to cols cells; continuation lines get the hanging indent.
function wrap(text, cols, first = '', rest = first) {
  const out = [];
  let line = first, lineW = width(first), started = false;
  for (const word of String(text).split(/ +/)) {
    const ww = width(word);
    if (started && lineW + 1 + ww > cols) { out.push(line); line = rest + word; lineW = width(rest) + ww; }
    else { line += (started ? ' ' : '') + word; lineW += (started ? 1 : 0) + ww; }
    started = true;
  }
  out.push(line);
  return out;
}
function markdown(text, c, cols = 80, indent = '  ') {
  const out = [], lines = String(text || '').replace(/\r/g, '').split('\n');
  let fence = false;
  for (const raw of lines) {
    if (/^\s*```/.test(raw)) { fence = !fence; if (!fence) out.push(''); continue; }
    if (fence) { out.push(indent + c.gray('│ ') + c.cyan(raw)); continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(raw);
    if (h) { out.push('', indent + c.bold(h[1].length <= 2 ? c.blue(h[2]) : h[2])); continue; }
    const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(raw);
    if (li) {
      const depth = Math.min(3, Math.floor(li[1].length / 2)), mark = /\d/.test(li[2]) ? li[2] : '•';
      const head = indent + '  '.repeat(depth) + c.gray(mark) + ' ';
      out.push(...wrap(inline(li[3], c), cols, head, ' '.repeat(width(head))));
      continue;
    }
    if (/^\s*>\s?/.test(raw)) { out.push(...wrap(inline(raw.replace(/^\s*>\s?/, ''), c), cols, indent + c.gray('▏ '), indent + c.gray('▏ '))); continue; }
    if (/^\s*(---|\*\*\*|___)\s*$/.test(raw)) { out.push(indent + c.gray('─'.repeat(Math.min(40, cols - indent.length)))); continue; }
    if (!raw.trim()) { if (out.length && out[out.length - 1] !== '') out.push(''); continue; }
    out.push(...wrap(inline(raw.trim(), c), cols, indent, indent));
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out;
}

// ——— the header card ———
// Card, rules and panel share one width: the terminal, up to 100 columns.
// Boxes, rules and text span the whole window, whatever its size (one column is left free so nothing wraps).
const frameWidth = cols => Math.max(12, cols - 1);
// Keeps the end of a path when it does not fit: …/Desktop/project
const tail = (s, n) => (width(s) <= n ? s : '…' + [...s].slice(-(n - 1)).join(''));
// Joins items with ' · ' and wraps them onto as many lines as the width needs.
function flow(items, cols, sep = ' · ', lead = '  ') {
  const out = []; let line = '';
  for (const it of items) {
    if (!line) { line = lead + it; continue; }
    if (width(line + sep + it) > cols) { out.push(line); line = lead + it; } else line += sep + it;
  }
  if (line) out.push(line);
  return out;
}
function card(rows, c, cols) {
  const inner = frameWidth(cols) - 2;
  const line = s => c.gray('│') + ' ' + pad(truncate(s, inner - 2), inner - 2) + ' ' + c.gray('│');
  return [c.gray('╭' + '─'.repeat(inner) + '╮'), ...rows.map(line), c.gray('╰' + '─'.repeat(inner) + '╯')];
}

// ——— the live team panel ———
const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
// The working star breathes (· ✢ ✳ ✶ ✻ ✽ and back), and a light sweeps across the title.
const STAR = ['·', '✢', '✳', '✶', '✻', '✽', '✽', '✻', '✶', '✳', '✢', '·'];
const star = (tick, c) => c.accent(STAR[Math.floor(tick / 1.5) % STAR.length]);
function shimmer(text, tick, c) {
  if (c.accent('x') === 'x') return text;
  const chars = [...text], at = (tick % (chars.length + 10)) - 3;
  return chars.map((ch, i) => (Math.abs(i - at) <= 1 ? c.bright(ch) : c.accent(ch))).join('');
}
const clock = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const short = label => String(label || '').replace(/^Claude /, '');

// state: { lead, step: Map(index → { profile, phase }) } from route entries; view from engine.view(cwd).
// The live panel. sel: the package picked with ↑↓ or a click (-1: none); open: the one shown in full, with what its
// agent is doing now. maxRows keeps it on screen. The returned rows carry pkRow: the package each row belongs to.
const tui_plain = s => String(s).replace(/\x1b\[[0-9;]*m/g, '').trim();
function panel(view, state, { tick = 0, elapsed = 0, c, cols = 80, label = id => id, sel = -1, open = -1, maxRows = 0 }) {
  const spin = star(tick, c);
  const job = view?.job, w = job?.workflow;
  const t = c.gray(' (' + clock(elapsed) + (state.tokens ? ' · ↓ ' + compact(state.tokens) + ' tokens' : '') + ' · esc to interrupt)');
  const rows = [], pkRow = [];
  const add = (r, i = -1) => { rows.push(r); pkRow.push(i); };
  const done_ = out => { const r = out.map(x => truncate(x, cols - 1)); r.pkRow = pkRow; return r; };
  if (!w) { add(spin + ' ' + shimmer('Thinking…', tick, c) + (state.lead ? c.gray(' · ' + label(state.lead)) : '') + t); return done_(rows); }
  const pk = w.packages || [];
  const verified = pk.filter(p => p.status === 'done' || p.verified).length;
  const live = pk.filter(p => p.running);
  const title = w.phase === 'plan' ? 'Planning' : w.phase === 'final' ? 'Final pass' : w.phase === 'approve' ? 'Plan ready' : live.length && live.every(p => p.phase === 'review') ? 'Reviewing' : 'Building';
  const who = (w.phase === 'plan' || w.phase === 'final') && state.lead ? c.gray(' · ' + label(state.lead)) : '';
  add(spin + ' ' + shimmer(title + '…', tick, c) + who + (pk.length ? c.gray(' · ' + verified + ' of ' + pk.length + ' done') : '') + t);
  if (pk.length) add('  ' + progress(verified, pk.length, c, Math.min(40, cols - 6)));
  const goalCols = Math.max(8, Math.min(120, cols - 34 - (sel >= 0 ? 8 : 0))); // a picked row also says "⏎ open"
  // Room for the open package's detail: whatever the rows above, the package list and two spare lines leave.
  const room = maxRows ? Math.max(3, maxRows - rows.length - pk.length - 1) : 14;
  pk.forEach((p, i) => {
    const done = p.status === 'done' || p.verified, step = state.step.get(i);
    const icon = done ? c.green('✓') : p.running ? c.accent(FRAMES[(tick + i * 3) % FRAMES.length]) : p.failures ? c.yellow('↻') : c.gray('○');
    const doing = p.running ? (p.phase === 'review' ? 'reviewing' : 'building') : done ? 'done' : p.failures ? 'retrying' : 'waiting';
    const by = step?.profile ? short(label(step.profile)) : '';
    const goal = String(p.goal).replace(/`/g, '');
    const mark = i === sel ? c.accent('❯') : ' ';
    const text = i === sel ? c.bold(truncate(goal, goalCols)) : truncate(done ? c.gray(goal) : goal, goalCols);
    add(mark + ' ' + icon + ' ' + c.gray(String(i + 1).padStart(2)) + '  ' + pad(text, goalCols) + '  ' + c.gray([by, doing].filter(Boolean).join(' · ')) + (i === sel && i !== open ? c.gray('  ⏎ open') : ''), i);
    if (i !== open) return;
    // The open package: its whole goal, who has it, and the latest of what its agent wrote or ran.
    const inner = Math.max(20, cols - 10), bar = c.accent('│ ');
    const meta = c.gray([step?.builder ? 'built by ' + short(label(step.builder)) : by ? 'with ' + by : p.running ? '' : done ? '' : 'not started yet',
      step?.reviewer ? 'reviewed by ' + short(label(step.reviewer)) : '', p.files?.length ? p.files.slice(0, 4).join(', ') + (p.files.length > 4 ? ' …' : '') : ''].filter(Boolean).join(' · '));
    const detail = [...wrap(goal, inner, '', ''), ...(tui_plain(meta) ? [meta] : [])];
    if (p.check) detail.push(c.gray('check: ') + truncate(String(p.check), inner - 7));
    const activity = String(p.tail || p.report || '').split('\n').map(l => l.replace(/\s+$/, '')).filter(l => l.trim());
    if (activity.length) { detail.push(c.gray(p.running ? 'now:' : 'last:')); detail.push(...activity.slice(-Math.max(1, room - detail.length)).map(l => c.gray(truncate(l, inner)))); }
    else detail.push(c.gray(p.running ? 'Starting…' : done ? 'Finished.' : 'Waits for its turn.'));
    for (const l of detail.slice(-room)) add('      ' + bar + l, i);
  });
  // Too tall for the window: drop finished and waiting rows far from the picked one first, keeping the header.
  while (maxRows && rows.length > maxRows) {
    const far = pkRow.map((i, r) => ({ i, r })).filter(x => x.i >= 0 && x.i !== sel && x.i !== open && !pk[x.i].running);
    if (!far.length) { rows.splice(maxRows); pkRow.splice(maxRows); break; }
    const drop = far.sort((a, b) => Math.abs(b.i - (sel < 0 ? 0 : sel)) - Math.abs(a.i - (sel < 0 ? 0 : sel)))[0].r;
    rows.splice(drop, 1); pkRow.splice(drop, 1);
  }
  return done_(rows);
}

const compact = n => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k' : String(n || 0));
// A thin bar that fills as packages are verified.
function progress(done, total, c, w = 30) {
  const full = total ? Math.round((done / total) * w) : 0;
  return c.accent('━'.repeat(full)) + c.gray('━'.repeat(w - full));
}

module.exports = { tail, flow, compact, progress, shimmer, star, intent, markdown, wrap, card, panel, truncate, width, visible, pad, clock, frameWidth };
