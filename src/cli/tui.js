'use strict';
// Terminal drawing for the session: intent routing, markdown, the header card, the live team panel and the input box.
// Pure string functions (no I/O) so they are tested directly; main.js does the writing.

// CSI styles and OSC strings (OSC 8 hyperlinks), which take no cells.
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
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
  for (const part of String(s).split(/(\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))/)) {
    if (/^\x1b[\[\]]/.test(part)) { out += part; continue; }
    for (const ch of part) { const cw = width(ch); if (w + cw > n - 1) return out + '…\x1b[0m'; out += ch; w += cw; }
  }
  return out;
}
const pad = (s, n) => s + ' '.repeat(Math.max(0, n - width(s)));

// ——— what to do with an entry: a quick answer or a team task ———
const TASK_VERBS = 'fix|add|build|create|implement|make|write|refactor|rename|remove|delete|update|change|migrate|upgrade|convert|move|replace|optimi[sz]e|improve|test|debug|setup|set up|install|redesign|design|port|translate|clean|split|merge|rewrite|generate|scaffold|integrate|wire|hook up|extract|bump|deploy|ship|document|lint|format|speed up|resolve|handle|support|enable|disable|polish|restyle|cover';
const LEAD_IN = '(?:(?:please|pls|ok|okay|now|so|then|also|and|hey)[,\\s]+)*(?:(?:can|could|would|will) you\\s+|i (?:want|need) (?:you )?to\\s+|i(?:\'d| would) like (?:you )?to\\s+|let\'?s\\s+|go ahead and\\s+|help me\\s+|try to\\s+)?';
const TASK_RE = new RegExp('^' + LEAD_IN + '(?:' + TASK_VERBS + ')\\b', 'i');
const ASK_TO_RE = new RegExp('\\b(?:can|could|would|will) (?:you|u) (?:please |also |just )?(?:' + TASK_VERBS + ')\\b', 'i');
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
  // "can you fix it?", "could you please add tests": a request phrased as a question is still work.
  if (ASK_TO_RE.test(t)) return 'task';
  if (QUESTION_RE.test(t) || /\?\s*$/.test(t)) return 'chat';
  // "In two bullets, what does total do?", "briefly: how does auth work": a question behind a short lead-in.
  const rest = t.replace(/^(?:(?:in|with|using)\s[^,:?]{1,40}[,:]\s*|(?:briefly|quickly|please|hey|so|ok|okay|also|and|btw|quick question)\b[,:]?\s*)+/i, '');
  if (rest !== t && (QUESTION_RE.test(rest) || TASK_RE.test(rest))) return TASK_RE.test(rest) ? 'task' : 'chat';
  // A question mark in the first sentence, no task verb up front: a question with instructions on how to answer it.
  if (/^[^.!\n]{3,200}\?/.test(t) && !/https?:\/\/\S*\?/.test(t)) return 'chat';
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
// A rounded card. With colour, its frame runs through the wordmark's colours: blue, violet, coral.
const CARD_STOPS = [[95, 175, 255], [175, 135, 255], [255, 135, 150]];
function card(rows, c, cols, stops = CARD_STOPS) {
  const inner = frameWidth(cols) - 2, cap = c.fx?.color ? c.fx : null, X = cap && require('./fx');
  const edge = s => (cap ? X.gradient(cap, s, stops) : c.gray(s));
  const L = cap ? X.paint(cap, stops[0], '│') : c.gray('│'), R = cap ? X.paint(cap, stops[stops.length - 1], '│') : c.gray('│');
  const line = s => L + ' ' + pad(truncate(s, inner - 2), inner - 2) + ' ' + R;
  return [edge('╭' + '─'.repeat(inner) + '╮'), ...rows.map(line), edge('╰' + '─'.repeat(inner) + '╯')];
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
// An agent's face: it blinks now and then, frowns in focus while it works, beams when its work passed, and looks
// sorry when a review sent it back. Five cells wide.
function face(a, F, k) {
  const blink = (F.now + k * 1300) % 3700 < 140;
  if (a.sad && F.now - a.sad < 4000) return blink ? '(-_-)' : '(;_;)';
  if (a.running.length) return blink ? '(-_-)' : Math.floor(F.now / 900 + k) % 5 === 0 ? '(ó_ò)' : '(ò_ó)';
  if (a.done) return blink ? '(^‿^)' : '(^‿^)';
  return blink ? '(-‿-)' : '(•‿•)';
}

// The team map: the lead on top, a line to each agent below, and a pulse running down every line whose agent is at
// work, in that provider's colour. Five rows; [] when there is no team yet or the window is too narrow.
function teamMap(view, state, { F, X, c, cols, label }) {
  const pk = view?.job?.workflow?.packages || [];
  const agents = new Map();
  pk.forEach((p, i) => {
    const st = state.step.get(i);
    if (!st) return;
    for (const id of [st.builder, st.reviewer].filter(Boolean)) if (!agents.has(id)) agents.set(id, { id, running: [], done: 0, review: false });
    const a = st.profile && agents.get(st.profile);
    if (a && p.running) { a.running.push(i + 1); a.review = a.review || p.phase === 'review'; }
    if ((p.status === 'done' || p.verified) && st.builder) agents.get(st.builder).done++;
    const stamp = F.stamps?.get(i);
    if (stamp?.kind === 'changes' && st.builder) agents.get(st.builder).sad = stamp.at;
  });
  if (!agents.size || !state.lead) return [];
  const W = Math.max(24, cols - 4), most = Math.max(1, Math.floor(W / 22));
  // In the order they joined, so an agent keeps its place (and its colour stays under its own name).
  const list = [...agents.values()].slice(0, most);
  const n = list.length, lx = Math.floor(W / 2), xs = list.map((_, k) => Math.round(((k + 0.5) * W) / n));
  const dim = [62, 64, 76], grid = Array.from({ length: 5 }, () => Array.from({ length: W }, () => ({ ch: ' ', col: null })));
  const put = (r, x, ch, col, bold) => { if (x >= 0 && x < W) grid[r][x] = { ch, col, bold }; };
  const text = (r, mid, str, col, bold) => { const a = [...str]; a.forEach((ch, k) => put(r, mid - Math.floor(a.length / 2) + k, ch, col, bold)); };
  const short = id => truncate(String(label(id) || id).replace(/^Claude /, ''), 15).replace(/\x1b\[0m$/, '');
  const leadCol = F.tint(state.lead), planning = ['plan', 'final'].includes(view.job.workflow.phase);
  text(0, lx, (planning ? STAR[Math.floor(F.now / 120) % STAR.length] : '◆') + ' ' + short(state.lead) + ' · lead', leadCol, true);
  // The bar under the lead, and a drop to each agent.
  const lo = Math.min(lx, xs[0]), hi = Math.max(lx, xs[n - 1]);
  for (let x = lo; x <= hi; x++) put(1, x, '─', dim);
  if (n === 1 && xs[0] === lx) put(1, lx, '│', dim);
  else {
    xs.forEach((x, k) => put(1, x, k === 0 && x <= lx ? '╭' : k === n - 1 && x >= lx ? '╮' : '┬', dim));
    put(1, lx, xs.includes(lx) ? '┼' : '┴', dim);
  }
  list.forEach((a, k) => {
    const x = xs[k], tint = F.tint(a.id), busy = a.running.length > 0, line = busy ? X.mix(dim, tint, 0.45) : dim;
    // The busy agent's path lights up in its colour, and a pulse runs from the lead down to it.
    const path = [];
    const dir = x >= lx ? 1 : -1;
    for (let p = lx; p !== x + dir; p += dir) path.push([1, p]);
    path.push([2, x]);
    if (busy) for (const [r, px] of path) if (grid[r][px].ch !== ' ' || r === 2) grid[r][px].col = line;
    put(2, x, '│', line);
    if (busy && F.cap.motion >= 2) {
      const L = path.length, head = Math.floor((((F.now / 1100) + k * 0.37) % 1) * (L + 3));
      for (let t = 0; t < 3; t++) { const q = path[head - t]; if (q) { const cell = grid[q[0]][q[1]]; grid[q[0]][q[1]] = { ch: t === 0 ? '●' : cell.ch, col: X.mix(tint, X.WHITE, t === 0 ? 0.55 : 0.25 - t * 0.1), bold: t === 0 }; } }
    }
    const icon = F.cap.motion >= 1 ? face(a, F, k) : busy ? FRAMES[Math.floor(F.now / 80 + k * 2) % FRAMES.length] : a.done ? '✓' : '○';
    text(3, x, icon + ' ' + short(a.id), busy ? tint : a.done ? X.mix(tint, dim, 0.35) : X.mix(tint, dim, 0.6), busy);
    const what = busy ? (a.review ? 'reviewing ' : 'building ') + a.running.join(' · ') : a.done ? a.done + ' done' : 'waiting';
    text(4, x, truncate(what, 16).replace(/\x1b\[0m$/, ''), busy ? X.mix(tint, [200, 200, 210], 0.5) : dim);
  });
  // A handoff: the package flies from its builder to its reviewer along the drops' row.
  for (const h of F.handoffs || []) {
    const age = F.now - h.at, a = list.findIndex(x => x.id === h.from), b = list.findIndex(x => x.id === h.to);
    if (age < 0 || age > 900 || a < 0 || b < 0 || a === b || F.cap.motion < 2) continue;
    const p = X.ease.inOut(age / 900), x = xs[a] + (xs[b] - xs[a]) * p, dir = Math.sign(xs[b] - xs[a]);
    const col = X.mix(F.tint(h.from), F.tint(h.to), p);
    for (let j = 1; j <= 4; j++) put(2, Math.round(x - dir * j * 1.4), j === 1 ? '━' : '─', X.mix(col, dim, j / 5));
    put(2, Math.round(x), '◆', X.mix(col, X.WHITE, 0.3), true);
  }
  return grid.map(row => {
    let out = '', cur = null;
    for (const cell of row) {
      const key = cell.col ? cell.col.join(',') + (cell.bold ? 'b' : '') : '';
      if (key !== cur) { out += (cur ? '\x1b[39;22m' : '') + (cell.col ? (cell.bold ? '\x1b[1m' : '') + X.code(F.cap, cell.col) : ''); cur = key; }
      out += cell.ch;
    }
    return '  ' + (out + (cur ? '\x1b[39;22m' : '')).replace(/\s+$/, '');
  });
}

// A title that glitches for a moment after an error: letters scramble and split into red and cyan.
function glitch(text, F, X) {
  const G = '▓▒░#%&$@!?/\\', seed = Math.floor(F.now / 45);
  return [...text].map((ch, i) => {
    const r = Math.sin(seed * 12.9898 + i * 78.233) * 43758.5453 % 1;
    return Math.abs(r) < 0.35 ? X.paint(F.cap, Math.abs(r) < 0.17 ? [255, 70, 90] : [70, 230, 255], G[Math.floor(Math.abs(r) * 100) % G.length]) : X.paint(F.cap, [255, 120, 130], ch);
  }).join('');
}
// The progress bar as a little train: a car for every finished package, in its builder's colour, the engine in front.
function train(F, X, w) {
  const x = Math.max(0, Math.min(w - 1, Math.round(F.train.x * (w - 1)))), cars = F.train.cars || [];
  let out = '';
  for (let i = 0; i < w; i++) {
    const back = x - i;
    if (i === x) out += X.paint(F.cap, X.mix(X.ACCENT, X.WHITE, 0.4), '▶');
    else if (back > 0 && back <= cars.length) out += X.paint(F.cap, cars[cars.length - back], '▰');
    else out += i < x ? X.paint(F.cap, X.mix([62, 64, 76], X.ACCENT, 0.5), '━') : X.paint(F.cap, [62, 64, 76], '┄');
  }
  return out;
}

const tui_plain = s => String(s).replace(/\x1b\[[0-9;]*m/g, '').trim();
function panel(view, state, { tick = 0, elapsed = 0, c, cols = 80, label = id => id, sel = -1, open = -1, maxRows = 0, fx = null, noMap = false }) {
  // fx: the motion layer ({ cap, now, tint(id) → rgb, beats, doneAt, feed, gauges }); without it the panel is plain.
  const F = fx?.cap?.color ? fx : null, X = F && require('./fx');
  const spin = F ? X.paint(F.cap, X.ACCENT, STAR[Math.floor(F.now / 120) % STAR.length]) : star(tick, c);
  const glow = (text, rgb) => (F ? X.shimmer(F.cap, text, F.now, rgb || X.ACCENT) : shimmer(text, tick, c));
  const job = view?.job, w = job?.workflow;
  const t = c.gray(' (' + clock(elapsed) + (state.tokens ? ' · ↓ ' + compact(state.tokens) + ' tokens' : '') + ' · esc to interrupt)');
  const rows = [], pkRow = [];
  const add = (r, i = -1) => { rows.push(r); pkRow.push(i); };
  const done_ = out => { const r = out.map(x => truncate(x, cols - 1)); r.pkRow = pkRow; return r; };
  if (!w) { add(spin + ' ' + glow('Thinking…', F && state.lead ? F.tint(state.lead) : null) + (state.lead ? c.gray(' · ' + label(state.lead)) : '') + t); return done_(rows); }
  const pk = w.packages || [];
  const verified = pk.filter(p => p.status === 'done' || p.verified).length;
  const live = pk.filter(p => p.running);
  const title = w.phase === 'plan' ? 'Planning' : w.phase === 'final' ? 'Final pass' : w.phase === 'approve' ? 'Plan ready' : live.length && live.every(p => p.phase === 'review') ? 'Reviewing' : 'Building';
  const who = (w.phase === 'plan' || w.phase === 'final') && state.lead ? c.gray(' · ' + label(state.lead)) : '';
  add(spin + ' ' + (F && F.glitchAt && F.now - F.glitchAt < 480 && F.cap.motion >= 2 ? glitch(title + '…', F, X) : glow(title + '…', F && who ? F.tint(state.lead) : null)) + who + (pk.length ? c.gray(' · ' + verified + ' of ' + pk.length + ' done') : '') + t);
  const gauges = F?.gauges?.length ? '   ' + F.gauges.map(g => c.gray(g.name + ' ') + X.gauge(F.cap, g.pct, 5, F.now)).join(c.gray(' · ')) : '';
  if (pk.length) add('  ' + (F && F.train && pk.length >= 2 ? train(F, X, Math.min(40, cols - 6)) : progress(verified, pk.length, c, Math.min(40, cols - 6))) + (gauges && width(gauges) + Math.min(40, cols - 6) + 3 < cols ? gauges : ''));
  // The team map: the lead joined to every builder and reviewer, a pulse running down each line that is at work.
  if (F && !noMap && open < 0 && maxRows && maxRows >= rows.length + 7 + pk.length + 2) { const m = teamMap(view, state, { F, X, c, cols, label }); if (m.length) { add(''); m.forEach(r => add(r)); add(''); } }
  const goalCols = Math.max(8, Math.min(120, cols - 34 - (sel >= 0 ? 8 : 0) - (F && cols >= 70 ? 9 : 0))); // a picked row also says "⏎ open"
  // Room for the open package's detail: whatever the rows above, the package list and two spare lines leave.
  const room = maxRows ? Math.max(3, maxRows - rows.length - pk.length - 1) : 14;
  pk.forEach((p, i) => {
    const done = p.status === 'done' || p.verified, step = state.step.get(i);
    const tint = F && step?.profile ? F.tint(step.profile) : null, at = F?.doneAt?.get(i);
    const icon = done ? (F ? X.pop(F.cap, at ? F.now - at : 1e9) : c.green('✓')) : p.running ? (tint ? X.paint(F.cap, tint, FRAMES[Math.floor(F.now / 80 + i * 3) % FRAMES.length]) : c.accent(FRAMES[(tick + i * 3) % FRAMES.length])) : p.failures ? c.yellow('↻') : c.gray('○');
    const doing = p.running ? (p.phase === 'review' ? 'reviewing' : 'building') : done ? 'done' : p.failures ? 'retrying' : 'waiting';
    const by = step?.profile ? short(label(step.profile)) : '';
    const goal = String(p.goal).replace(/`/g, '');
    const mark = i === sel ? c.accent('❯') : ' ';
    const text = i === sel ? c.bold(truncate(goal, goalCols)) : truncate(done ? c.gray(goal) : goal, goalCols);
    let whoDoes = tint && by ? X.paint(F.cap, tint, by) + c.gray(' · ' + doing) : c.gray([by, doing].filter(Boolean).join(' · '));
    // A review's verdict lands like a stamp: APPROVED flashes white to green; CHANGES flashes red and shakes.
    const sp = F?.stamps?.get(i), sAge = sp ? F.now - sp.at : 1e9;
    if (sp && sAge < 1600) {
      const ok = sp.kind === 'approved', k = X.ease.out(sAge / 260), bg = ok ? X.mix([235, 255, 240], [30, 120, 70], k) : X.mix([255, 235, 235], [150, 40, 50], k);
      whoDoes = ' '.repeat(ok ? 0 : X.shakeAt(sAge)) + '\x1b[1m' + X.shade(F.cap, bg, X.paint(F.cap, k < 0.5 ? [20, 20, 30] : X.WHITE, ok ? ' ✓ APPROVED ' : ' ✗ CHANGES ')) + '\x1b[22m';
    }
    const beat = F && cols >= 70 && p.running && F.beats?.get(i)?.length ? ' ' + X.paint(F.cap, tint || X.ACCENT, X.sparkline(F.beats.get(i), 8)) : '';
    add(mark + ' ' + icon + ' ' + c.gray(String(i + 1).padStart(2)) + '  ' + pad(text, goalCols) + '  ' + (beat ? pad(whoDoes, 22) + beat : whoDoes) + (i === sel && i !== open ? c.gray('  ⏎ open') : ''), i);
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
  // The newest lines the team wrote, glowing green as they land and fading as they age.
  const room2 = maxRows ? maxRows - rows.length : 8;
  if (F && F.feed?.length && open < 0 && room2 >= 4) {
    const shown = F.feed.slice(-Math.min(5, room2 - 2)), out = [''];
    let last = '';
    for (const e of shown) {
      if (e.file !== last && out.length < room2 - 1) { out.push('  ' + c.gray('✎ ' + tail(e.file, cols - 8))); last = e.file; }
      const age = F.now - e.at, col = X.mix([170, 255, 190], [86, 128, 100], F.cap.motion < 2 ? 1 : age / 2600);
      out.push('    ' + X.paint(F.cap, col, truncate('+ ' + e.text, cols - 6)));
    }
    out.slice(0, room2).forEach(r => add(r));
  }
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

module.exports = { teamMap, tail, flow, compact, progress, shimmer, star, intent, markdown, wrap, card, panel, truncate, width, visible, pad, clock, frameWidth };
