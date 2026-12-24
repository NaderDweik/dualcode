'use strict';
// The session's input: a bordered composer at the bottom of the terminal, with a suggestion list (commands, @files),
// a status bar, history and multi-line editing. Raw mode, no readline, so the whole box can be drawn and kept.
//
//   ╭──────────────────────────────────────────────╮
//   │ ❯ fix the login bug▌                          │
//   ╰──────────────────────────────────────────────╯
//     /usage   Plan usage for every account           ← while typing / or @
//   ⏵⏵ auto · questions answered, tasks to the team    Claude 21% · Codex 7%
//
// Keys: Enter sends · \ + Enter, Alt+Enter or Ctrl+J newline · Tab completes · ↑↓ history (or the list) · Shift+Tab mode
// Esc closes the list, Esc Esc clears · Ctrl+C clears, then leaves · Ctrl+D leaves · Ctrl+L clears the screen
// Ctrl+A/E start/end · Ctrl+U/K kill · Ctrl+W word · ←→ Home End Delete

const tui = require('./tui');
const mouse = require('./mouse');

// Splits raw terminal input into keys. Bracketed pastes come through as one { paste } token.
function* keys(data, state = { paste: null }) {
  let i = 0;
  const s = String(data);
  while (i < s.length) {
    if (state.paste !== null) {
      const end = s.indexOf('\x1b[201~', i);
      if (end < 0) { state.paste += s.slice(i); return; }
      state.paste += s.slice(i, end);
      yield { paste: state.paste };
      state.paste = null; i = end + 6; continue;
    }
    if (s.startsWith('\x1b[200~', i)) { state.paste = ''; i += 6; continue; }
    const ch = s[i];
    if (ch === '\x1b') {
      const next = s[i + 1];
      if (next === '[' || next === 'O') {
        let j = i + 2;
        while (j < s.length && !/[@-~]/.test(s[j])) j++;
        yield { seq: s.slice(i, j + 1) }; i = j + 1; continue;
      }
      if (next === '\r' || next === '\n') { yield { name: 'newline' }; i += 2; continue; }
      if (next === undefined || next === '\x1b') { yield { name: 'escape' }; i += 1; continue; }
      yield { name: 'meta', ch: next }; i += 2; continue;
    }
    // Ctrl+V pastes the clipboard (text, or an image as an @ file), like Ctrl+Shift+V but without the Shift.
    if (ch === '\x16') { i += 1; const t = (state.clipboard || require('./clipboard').pasteText)(); if (t) yield { paste: t }; continue; }
    const cp = s.codePointAt(i), str = String.fromCodePoint(cp);
    i += str.length;
    yield { ch: str };
  }
}

const SEQ = {
  '\x1b[A': 'up', '\x1b[B': 'down', '\x1b[C': 'right', '\x1b[D': 'left', '\x1bOA': 'up', '\x1bOB': 'down', '\x1bOC': 'right', '\x1bOD': 'left',
  '\x1b[H': 'home', '\x1b[F': 'end', '\x1bOH': 'home', '\x1bOF': 'end', '\x1b[1~': 'home', '\x1b[4~': 'end', '\x1b[7~': 'home', '\x1b[8~': 'end',
  '\x1b[3~': 'delete', '\x1b[Z': 'shift-tab', '\x1b[13;2u': 'newline', '\x1b[27;2;13~': 'newline', '\x1b[1;5D': 'word-left', '\x1b[1;5C': 'word-right',
  '\x1b[1;3D': 'word-left', '\x1b[1;3C': 'word-right'
};
const CTRL = { '\r': 'enter', '\n': 'newline', '\t': 'tab', '\x7f': 'backspace', '\b': 'backspace', '\x01': 'home', '\x05': 'end', '\x03': 'ctrl-c',
  '\x04': 'ctrl-d', '\x0c': 'ctrl-l', '\x15': 'kill-start', '\x0b': 'kill-end', '\x17': 'kill-word', '\x02': 'left', '\x06': 'right', '\x10': 'up', '\x0e': 'down' };

// ——— the editing model, kept separate from drawing so it is tested without a terminal ———
function createModel({ history = [], suggest = () => [] } = {}) {
  const m = { text: '', caret: 0, history, hIndex: history.length, draft: '', list: [], sel: 0, listOpen: true, lastEsc: 0 };
  const set = (text, caret = text.length) => { m.text = text; m.caret = Math.max(0, Math.min(caret, text.length)); refresh(); };
  const insert = str => set(m.text.slice(0, m.caret) + str + m.text.slice(m.caret), m.caret + str.length);
  function refresh() { m.list = m.listOpen ? suggest(m.text, m.caret) : []; if (m.sel >= m.list.length) m.sel = 0; }
  const lineStart = () => m.text.lastIndexOf('\n', m.caret - 1) + 1;
  const lineEnd = () => { const e = m.text.indexOf('\n', m.caret); return e < 0 ? m.text.length : e; };
  function complete() {
    const item = m.list[m.sel];
    if (!item) return false;
    set(m.text.slice(0, item.from) + item.insert + m.text.slice(item.to), item.from + item.insert.length);
    m.list = item.insert.endsWith(' ') || item.insert.endsWith('/') ? suggest(m.text, m.caret) : [];
    return true;
  }
  // Returns what the session should do: { submit }, { interrupt }, { eof }, { mode }, { clear }, or null to redraw.
  // Ctrl+R: search what you sent before. Type to filter (newest first), Ctrl+R or ↑↓ to move, Enter or Tab puts it in
  // the box, Esc puts back what you had. Any other key takes the match and goes on as usual.
  function matches(q) {
    const out = [], seen = new Set(), low = q.toLowerCase();
    for (let i = m.history.length - 1; i >= 0 && out.length < 50; i--) {
      const h = m.history[i];
      if (seen.has(h) || (low && !h.toLowerCase().includes(low))) continue;
      seen.add(h); out.push({ label: h.replace(/\s+/g, ' ').trim(), detail: '', insert: h, kind: 'history' });
    }
    return out;
  }
  const searchShow = () => { m.text = m.search.q; m.caret = m.search.q.length; m.list = matches(m.search.q); m.sel = 0; };
  function press(k, now = Date.now()) {
    const name = k.name || (k.seq && SEQ[k.seq]) || (k.ch && CTRL[k.ch]) || null;
    if (k.ch === '\x12' && !m.search) { m.search = { q: '', draft: m.text, caret: m.caret }; searchShow(); return null; }
    if (m.search) {
      const s = m.search, n = m.list.length;
      if (k.ch === '\x12' || name === 'down') { if (n) m.sel = (m.sel + 1) % n; return null; }
      if (name === 'up') { if (n) m.sel = (m.sel - 1 + n) % n; return null; }
      if (name === 'escape' || name === 'ctrl-c' || k.ch === '\x07') { m.search = null; set(s.draft, s.caret); return null; }
      if (name === 'backspace') { s.q = s.q.slice(0, -1); searchShow(); return null; }
      if (k.paste !== undefined || (!name && k.ch && k.ch >= ' ')) { s.q += k.paste !== undefined ? k.paste.replace(/\s+/g, ' ') : k.ch; searchShow(); return null; }
      const pick = m.list[m.sel];
      m.search = null; m.listOpen = false; set(pick ? pick.insert : s.draft); m.listOpen = true;
      if (name === 'enter' || name === 'tab') return null;
    }
    if (k.paste !== undefined) { insert(k.paste.replace(/\r\n?/g, '\n')); return null; }
    if (name !== 'escape') m.lastEsc = 0;
    if (!name) {
      if (k.ch && k.ch >= ' ') { m.listOpen = true; insert(k.ch); }
      return null;
    }
    switch (name) {
      case 'enter': {
        if (m.list.length && m.text.startsWith('/') && !/\s/.test(m.text)) { complete(); }
        else if (m.list.length && m.list[m.sel]?.kind === 'file') { complete(); return null; }
        if (m.text.slice(0, m.caret).endsWith('\\')) { set(m.text.slice(0, m.caret - 1) + '\n' + m.text.slice(m.caret), m.caret); return null; }
        const text = m.text;
        if (text.trim()) { if (m.history[m.history.length - 1] !== text) m.history.push(text); }
        m.hIndex = m.history.length; m.draft = '';
        set('');
        return { submit: text };
      }
      case 'newline': insert('\n'); return null;
      case 'tab': if (!complete()) insert('  '); return null;
      case 'backspace': if (m.caret) set(m.text.slice(0, m.caret - 1) + m.text.slice(m.caret), m.caret - 1); m.listOpen = true; refresh(); return null;
      case 'delete': set(m.text.slice(0, m.caret) + m.text.slice(m.caret + 1), m.caret); return null;
      case 'left': m.caret = Math.max(0, m.caret - 1); return null;
      case 'right': m.caret = Math.min(m.text.length, m.caret + 1); return null;
      case 'word-left': { const t = m.text.slice(0, m.caret).replace(/\s+$/, ''); m.caret = t.search(/\S+$/) < 0 ? 0 : t.search(/\S+$/); return null; }
      case 'word-right': { const r = m.text.slice(m.caret).match(/^\s*\S+/); m.caret += r ? r[0].length : m.text.length - m.caret; return null; }
      case 'home': m.caret = lineStart(); return null;
      case 'end': m.caret = lineEnd(); return null;
      case 'kill-start': set(m.text.slice(0, lineStart()) + m.text.slice(m.caret), lineStart()); return null;
      case 'kill-end': if (!m.text) return { palette: true }; set(m.text.slice(0, m.caret) + m.text.slice(lineEnd()), m.caret); return null;
      case 'kill-word': { const before = m.text.slice(0, m.caret).replace(/\S+\s*$/, ''); set(before + m.text.slice(m.caret), before.length); return null; }
      case 'up': case 'down': {
        const dir = name === 'up' ? -1 : 1;
        if (m.list.length) { m.sel = (m.sel + dir + m.list.length) % m.list.length; return null; }
        // Inside a multi-line entry, move between its lines first.
        const ls = lineStart(), col = m.caret - ls;
        if (dir < 0 && ls > 0) { const ps = m.text.lastIndexOf('\n', ls - 2) + 1; m.caret = Math.min(ps + col, ls - 1); return null; }
        if (dir > 0 && lineEnd() < m.text.length) { const ns = lineEnd() + 1, ne = m.text.indexOf('\n', ns); m.caret = Math.min(ns + col, ne < 0 ? m.text.length : ne); return null; }
        if (!m.history.length) return null;
        if (m.hIndex === m.history.length) m.draft = m.text;
        m.hIndex = Math.max(0, Math.min(m.history.length, m.hIndex + dir));
        m.listOpen = false;
        set(m.hIndex === m.history.length ? m.draft : m.history[m.hIndex]);
        m.listOpen = true;
        return null;
      }
      case 'escape': {
        if (m.list.length) { m.listOpen = false; m.list = []; return null; }
        if (m.lastEsc && now - m.lastEsc < 800 && m.text) { m.lastEsc = 0; set(''); return null; }
        m.lastEsc = now; return null;
      }
      case 'shift-tab': return { mode: true };
      case 'ctrl-c': if (m.text) { set(''); return null; } return { interrupt: true };
      case 'ctrl-d': if (!m.text) return { eof: true }; set(m.text.slice(0, m.caret) + m.text.slice(m.caret + 1), m.caret); return null;
      case 'ctrl-l': return { clear: true };
      case 'meta': if (k.ch === 'b') return press({ name: 'word-left' }); if (k.ch === 'f') return press({ name: 'word-right' }); return null;
      default: return null;
    }
  }
  refresh();
  return { m, press, set, refresh };
}

// ——— drawing ———
// Lays the text out inside the box: returns the visual rows and where the caret sits.
function layout(text, caret, inner, prefix) {
  const rows = [];
  let row = '', rowW = 0, caretAt = null;
  const lead = tui.width(prefix);
  const pushRow = () => { rows.push(row); row = ''; rowW = 0; };
  const chars = [...text];
  let idx = 0;
  for (let n = 0; n <= chars.length; n++) {
    const avail = inner - lead;
    if (idx === caret) caretAt = { row: rows.length, col: rowW };
    if (n === chars.length) break;
    const ch = chars[n];
    idx += ch.length;
    if (ch === '\n') { pushRow(); continue; }
    const w = tui.width(ch);
    if (rowW + w > avail) pushRow();
    row += ch; rowW += w;
  }
  pushRow();
  if (caretAt && caretAt.col >= inner - lead && caretAt.row === rows.length - 1) caretAt = { row: caretAt.row, col: inner - lead - 1 };
  return { rows, caret: caretAt || { row: rows.length - 1, col: tui.width(rows[rows.length - 1]) } };
}

// The composer's lines and the caret position inside them (row index, column).
let carry = null; // keys typed after an Enter, for the next main prompt
function render(model, { c, cols, prompt = '❯ ', placeholder = '', accent = 'blue', status = '', right = '', hint = '', border = null, highlight = null, voiceLine = '' }) {
  const W = tui.frameWidth(cols), inner = W - 4;
  const m = model.m;
  const color = border || c[accent] || c.blue;
  if (m.search) { prompt = 'history ⌕ '; placeholder = 'type to search what you sent · ctrl+r next · enter to use · esc back'; }
  const { rows, caret } = layout(m.text, m.caret, inner, prompt);
  const lines = [color('╭' + '─'.repeat(W - 2) + '╮')];
  rows.forEach((r, i) => {
    const lead = i === 0 ? color(prompt) : ' '.repeat(tui.width(prompt));
    const body = !m.text && i === 0 && voiceLine ? voiceLine : !m.text && i === 0 && placeholder ? c.gray(placeholder) : highlight && !m.search ? highlight(r, i) : r;
    lines.push(color('│') + ' ' + tui.pad(lead + body, inner) + ' ' + color('│'));
  });
  lines.push(color('╰' + '─'.repeat(W - 2) + '╯'));
  const items = [];
  if (m.list.length) {
    const top = Math.max(0, Math.min(m.sel - 3, m.list.length - 8));
    const nameW = Math.min(W < 50 ? 14 : 28, Math.max(...m.list.map(x => tui.width(x.label))) + 2);
    for (const [i, item] of m.list.slice(top, top + 8).entries()) {
      const on = top + i === m.sel;
      const label = item.kind === 'history' ? tui.truncate(item.label, W - 6) : tui.pad(item.label, nameW);
      items.push({ line: lines.length, index: top + i });
      lines.push(tui.truncate('  ' + (on ? c.blue('▸ ' + label) : '  ' + c.bold(label)) + c.gray(item.detail || ''), W));
    }
    if (m.list.length > 8) lines.push(c.gray('    ' + (m.list.length - 8) + ' more · ↑↓ to choose, ' + (m.search ? 'enter to use' : 'tab to complete')));
  } else if (m.search) lines.push(c.gray('    Nothing you sent matches.'));
  else if (hint) lines.push(...(Array.isArray(hint) ? hint : [hint]).map(h => tui.truncate('  ' + h, W)));
  else {
    // status and right come as alternatives, longest first: the widest pair that fits is used.
    // Usage matters more than the mode's description: try every mode line with the long usage, then the short.
    const S = [].concat(status), R = [].concat(right).filter(Boolean);
    const fits = (st, r) => tui.width(st) + tui.width(r) + (r ? 2 : 0) <= W - 2;
    let pick = null;
    for (const r of [...R, '']) { const st = S.find(x => fits(x, r)); if (st !== undefined && (r || !R.length || S.indexOf(st) < S.length)) { pick = [st, r]; break; } }
    if (!pick) pick = [tui.truncate(S[S.length - 1], W - 2), ''];
    lines.push('  ' + pick[0] + ' '.repeat(Math.max(1, W - 2 - tui.width(pick[0]) - tui.width(pick[1]))) + pick[1]);
  }
  return { lines, items, caretRow: 1 + caret.row, caretCol: 2 + tui.width(prompt) + caret.col };
}

// Runs one prompt on a TTY. opts.decorate(model) gives { prompt, accent, status, right, hint, placeholder } per redraw.
// Resolves with the press() result that ended it: { submit }, { interrupt }, { eof }; { mode } and { clear } call
// opts.onMode / opts.onClear and keep reading.
function prompt({ stdin, stdout, c, history, suggest, decorate = () => ({}), onMode = () => {}, onClear = () => {}, onResize = null, now = Date.now, ticker = 0, escCancels = false, palette = false, shake = false, scene = null, aura = 0, voice = null }) {
  return new Promise(resolve => {
    const { m, press } = createModel({ history, suggest });
    let drawn = { rows: 0, caretRow: 0 }, done = false, lastFrame = '', items = [], boxTop = 0, mouseOn = false;
    // Motion (fx.js): an idle, empty box breathes slowly in DualCode's colour; after a wrong command it shakes "no".
    const cap = c.fx, fx = cap?.motion >= 2 ? require('./fx') : null, opened = Date.now();
    let lastKey = Date.now(), lastD = null, drawnLines = null;
    const parse = { paste: null };
    const cols = () => Math.max(20, stdout.columns || 100);
    // Moves from the caret back to the composer's first row and clears everything below.
    const wipe = () => { if (drawn.rows) stdout.write((drawn.caretRow ? '\x1b[' + drawn.caretRow + 'A' : '') + '\r\x1b[J'); };
    function draw(force = true, reuse = false) {
      const base = reuse && lastD ? lastD : decorate(m);
      lastD = base;
      const d = vrec ? { ...base, ...voiceDeco() } : vnote && Date.now() < vnote.until ? { ...base, hint: vnote.text } : base;
      const t = Date.now(), age = t - opened, wobble = fx && shake ? fx.shakeAt(age) : 0;
      let border = null;
      if (fx && shake && age < 340) border = s => fx.paint(cap, fx.mix(fx.RED, [96, 98, 112], age / 340), s);
      else if (fx && (d.accent || 'gray') === 'gray' && !m.text && !m.list.length && t - lastKey > 700) {
        // Breathes from a quiet slate to full periwinkle, with a touch of violet at the peak.
        const k = fx.breath(t - lastKey - 700, 3400), base = cap.light ? [176, 178, 192] : [70, 74, 92];
        // From Main Character up, the box breathes in your aura colour (Infinite Aura drifts through the rainbow).
        const own = aura >= 1000 ? require('./progress').auraColor(aura, t / 1000) : null;
        const peak = own ? (cap.light ? fx.mix(own, [40, 40, 60], 0.35) : own) : cap.light ? [80, 90, 210] : fx.mix(fx.ACCENT, [190, 150, 255], 0.35);
        border = s => fx.paint(cap, fx.mix(base, peak, 0.15 + 0.85 * k), s);
      }
      const live = vrec?.partial ? (m.text && !/\s$/.test(m.text) ? m.text + ' ' : m.text) + vrec.partial : '';
      const r = render(live ? { m: { ...m, text: live, caret: live.length, list: [] } } : { m }, { c, cols: cols(), ...d, ...(live ? { voiceLine: '', hint: d.voiceLine } : {}), border });
      // The vibe strip (vibes.js) sits on top of the box.
      const sc = scene ? scene(t, cols(), { typing: m.text ? lastKey : 0 }) : [];
      if (sc.length) { r.lines = [...sc, ...r.lines]; r.caretRow += sc.length; r.items = r.items.map(it => ({ ...it, line: it.line + sc.length })); }
      const off = Math.min(wobble, Math.max(0, cols() - 1 - tui.frameWidth(cols())));
      if (off) { r.lines = r.lines.map(l => ' '.repeat(off) + l); r.caretCol += off; }
      const frame = r.lines.join('\n') + '|' + r.caretRow + ':' + r.caretCol;
      if (!force && frame === lastFrame) return;
      lastFrame = frame;
      stdout.write('\x1b[?2026h');
      // Same height as before: rewrite only the lines that changed (the scene moves every frame, the box rarely does).
      if (drawnLines && drawn.rows === r.lines.length) {
        let out = (drawn.caretRow ? '\x1b[' + drawn.caretRow + 'A' : '') + '\r';
        r.lines.forEach((l, i) => { if (i) out += '\n'; if (drawnLines[i] !== l) out += '\r\x1b[2K' + l; });
        stdout.write(out);
      } else { wipe(); stdout.write(r.lines.join('\n')); }
      drawnLines = r.lines;
      const up = r.lines.length - 1 - r.caretRow;
      stdout.write((up ? '\x1b[' + up + 'A' : '') + '\r' + (r.caretCol ? '\x1b[' + r.caretCol + 'C' : '') + '\x1b[?2026l');
      drawn = { rows: r.lines.length, caretRow: r.caretRow };
      items = r.items;
      // The mouse is tracked only while a list is open, so selecting text in the terminal works the rest of the time.
      if (items.length && !mouseOn) { stdout.write(mouse.ON); mouseOn = true; }
      else if (!items.length && mouseOn) { stdout.write(mouse.OFF); mouseOn = false; }
      if (items.length) stdout.write(mouse.ASK_POSITION);
    }
    // A resize reflows what is on screen, so positions are no longer known: repaint everything, then the box.
    let resizeTimer = null;
    const onResizeEvent = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (done) return;
        if (onResize) { drawn = { rows: 0, caretRow: 0 }; onResize(); }
        draw();
      }, 60);
    };
    // Redraws now and then so the status bar picks up new usage numbers.
    const tick = ticker ? setInterval(() => { if (!done) draw(false); }, ticker) : null;
    // The animation clock: ~12 frames a second, reusing the last status (no new usage reads), drawn only when it changed.
    const anim = fx ? setInterval(() => { if (!done) draw(false, true); }, 80) : null;
    const finish = result => {
      if (done) return;
      done = true;
      if (tick) clearInterval(tick);
      if (anim) clearInterval(anim);
      clearTimeout(holdTimer); clearTimeout(resizeTimer);
      if (vrec) { vrec.ctl?.abort(); vrec.pctl?.abort(); vrec.s.cancel(); voiceEnd(); }
      wipe();
      drawn = { rows: 0, caretRow: 0 };
      stdin.off('data', onData);
      stdout.off?.('resize', onResizeEvent);
      stdout.write('\x1b[?2004l' + (mouseOn ? mouse.OFF : ''));
      if (stdin.isTTY) stdin.setRawMode(false);
      stdin.pause();
      resolve(result);
    };
    // ——— voice (voice.js): Space in an empty box records while held; a tap records until the next Space or Enter ———
    let vrec = null, vnote = null, vtimer = null;
    const HOLD_GAP = 260, TAP_AFTER = 800;
    function voiceDeco() {
      const t = Date.now(), r = vrec;
      if (r.phase === 'text') return { accent: 'accent', voiceLine: c.accent('◌ ') + c.gray((r.partial ? 'Finishing…' : 'Turning speech into text…') + ' · esc cancels'), hint: '' };
      const secs = Math.floor(r.s.ms() / 1000), clock = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
      const how = r.phase === 'hold' ? 'release Space to stop' : r.phase === 'tap' ? 'Space or Enter to stop' : 'hold Space and talk';
      const dot = Math.floor(t / 500) % 2 ? c.red('●') : c.red('○');
      return { accent: 'red', voiceLine: dot + ' ' + c.red('Recording ' + clock) + '  ' + c.red(require('./voice').meter(r.s.level(), t)) + c.gray('  ' + how + ' · esc cancels'), hint: '' };
    }
    function voiceStart() {
      const s = voice.begin();
      if (!s || s.error) { vnote = { text: c.yellow('! ' + (s?.error || 'Voice is not ready.')) + c.gray(' /voice sets it up'), until: Date.now() + 5000 }; return; }
      const t = Date.now();
      vrec = { s, t0: t, last: t, phase: 'pending' };
      vtimer = setInterval(() => {
        if (!vrec || done) return;
        const n = Date.now();
        if (vrec.phase === 'pending' && n - vrec.t0 > TAP_AFTER) vrec.phase = 'tap';
        if (vrec.phase === 'hold' && n - vrec.last > HOLD_GAP) voiceStop();
        else voicePreview();
        draw(false);
      }, 50);
    }
    // The words so far, redone as soon as the last pass is back (about 3 times a second with whisper-server), each pass
    // on all the audio yet, so words fix themselves as the sentence goes on.
    function voicePreview() {
      const r = vrec;
      if (!r || r.busy || r.phase === 'text' || typeof r.s.pcm !== 'function') return;
      const ms = r.s.ms();
      if (ms < 500 || ms - (r.lastAt || 0) < 250 || (r.s.heard && !r.s.heard())) return;
      const pcm = r.s.pcm();
      r.busy = true; r.lastAt = ms; r.pctl = new AbortController();
      Promise.resolve(voice.transcribe(pcm, r.pctl.signal, r.lang)).then(got => {
        r.busy = false;
        if (vrec !== r || r.phase === 'text') return;
        if (got?.text) { r.partial = got.text; r.partialBytes = pcm.length; if (got.lang && pcm.length > 1.5 * 32000) r.lang = got.lang; }
        if (!done) draw(false);
      }, () => { r.busy = false; });
    }
    async function voiceStop() {
      const r = vrec;
      if (!r || r.phase === 'text') return;
      r.phase = 'text'; r.ctl = new AbortController();
      const pcm = await r.s.stop();
      draw(false);
      r.pctl?.abort();
      // The live words already cover all but the last moment: use them, no wait. Otherwise one last pass on everything.
      let got = r.partial && r.partialBytes >= pcm.length - 0.25 * 32000 ? { text: r.partial }
        : r.s.heard && !r.s.heard() && !r.partial ? { error: 'No speech heard. Check the microphone, then hold Space and talk.' } : await voice.transcribe(pcm, r.ctl.signal, r.lang);
      if (!got?.text && r.partial && got?.error !== 'cancelled') got = { text: r.partial };
      if (vrec !== r) return; // cancelled meanwhile
      voiceEnd();
      if (got?.text) press({ paste: (m.text && !/\s$/.test(m.text) ? ' ' : '') + got.text }, now());
      else if (got?.error && got.error !== 'cancelled') vnote = { text: c.yellow('! ' + got.error), until: Date.now() + 5000 };
      for (const k of r.typed || []) { if (done) return; const res = press(k, now()); if (res && !res.mode && !res.clear && !res.palette) return finish(res); }
      if (!done) draw();
    }
    function voiceEnd() { clearInterval(vtimer); vtimer = null; vrec = null; }
    function voiceCancel() { const r = vrec; if (!r) return; r.ctl?.abort(); r.pctl?.abort(); r.s.cancel(); voiceEnd(); vnote = { text: c.gray('Recording cancelled.'), until: Date.now() + 2500 }; }
    // Keys while recording: Space keeps a hold going (or ends a tap), Enter stops, Esc / Ctrl+C cancel, the rest wait.
    function voiceKey(k) {
      const name = k.name || (k.seq && SEQ[k.seq]) || (k.ch && CTRL[k.ch]) || null, n = Date.now();
      if (name === 'escape' || name === 'ctrl-c') return voiceCancel();
      if (vrec.phase === 'text') { (vrec.typed = vrec.typed || []).push(k); return; } // applied after the text lands
      if (k.ch === ' ' || (k.paste !== undefined && /^ +$/.test(k.paste))) {
        if (vrec.phase === 'tap') return voiceStop();
        if (vrec.phase === 'pending' && n - vrec.t0 <= TAP_AFTER) vrec.phase = 'hold';
        vrec.last = n; return;
      }
      if (name === 'enter') return voiceStop();
    }
    // An escape sequence can arrive split across reads (slow links): hold a trailing piece for a moment.
    let held = '', holdTimer = null, gotData = false;
    // A click on a suggestion picks it: a command runs (like Enter), a file name is completed (like Tab).
    function onMouse(e) {
      if (e.button === 'up' || e.button === 'down') { if (e.press && m.list.length) { m.sel = (m.sel + (e.button === 'up' ? -1 : 1) + m.list.length) % m.list.length; return 'draw'; } return null; }
      if (e.button !== 'left' || !e.press || !boxTop) return null;
      const hit = items.find(it => it.line === e.y - boxTop);
      if (!hit) return null;
      m.sel = hit.index;
      return m.list[hit.index]?.kind === 'command' ? { name: 'enter' } : { name: 'tab' };
    }
    function onData(data) {
      data = held + String(data); held = '';
      // Typed while a command ran: the terminal was in line mode then, which turns Enter into \n. Read in the first
      // moment after the box opens, a \n there is an Enter (two commands typed ahead stay two commands).
      if (!gotData && Date.now() - opened < 120 && data.includes('\n') && !data.includes('\r')) data = data.replace(/\n/g, '\r');
      gotData = true;
      const mp = mouse.parse(data);
      if (mp.rest) lastKey = Date.now();
      if (mp.position) boxTop = mp.position.row - drawn.caretRow;
      for (const e of mp.mouse) {
        const act = onMouse(e);
        if (act === 'draw') draw();
        else if (act) { const r = press(act, now()); if (r && r.submit !== undefined) return finish(r); draw(); }
      }
      data = mp.rest;
      clearTimeout(holdTimer);
      if (!data) return;
      const tail = /\x1b(?:\[[<0-9;]*|O)?$/.exec(data);
      if (tail && parse.paste === null) {
        held = tail[0]; data = data.slice(0, tail.index);
        holdTimer = setTimeout(() => { const h = held; held = ''; if (h) handle(h, true); }, 40);
      }
      handle(data, false);
    }
    function handle(data, flushing) {
      if (!data) return;
      return handleKeys([...keys(data, parse)]);
    }
    function handleKeys(list) {
      for (let i = 0; i < list.length; i++) {
        const k = list[i];
        // A one-line question inside a command: Esc leaves it.
        if (escCancels && k.name === 'escape' && !m.list.length) return finish({ cancel: true });
        if (vrec) { voiceKey(k); continue; }
        if (voice && k.ch === ' ' && !m.text && !m.search && voice.on()) { voiceStart(); continue; }
        const r = press(k, now());
        if (!r) continue;
        if (r.mode) { onMode(); continue; }
        if (r.clear) { wipe(); drawn = { rows: 0, caretRow: 0 }; onClear(); continue; }
        if (r.palette && (escCancels || !palette)) continue; // only the main prompt opens the palette
        // What was typed after this Enter belongs to the next box, not this message.
        if (r.submit !== undefined && i + 1 < list.length && !escCancels) carry = list.slice(i + 1);
        return finish(r);
      }
      draw();
    }
    if (stdin.isTTY) stdin.setRawMode(true);
    stdout.write('\x1b[?2004h');
    stdin.setEncoding?.('utf8');
    stdin.on('data', onData);
    stdout.on?.('resize', onResizeEvent);
    stdin.resume();
    draw();
    if (carry && !escCancels) { const ks = carry; carry = null; handleKeys(ks); if (!done) draw(); }
  });
}

module.exports = { keys, createModel, layout, render, prompt, SEQ };
