'use strict';
// A full-width list picker for the terminal: grouped rows, ↑↓ to move, ←→ to change a row's effort, typing filters,
// Enter picks, Esc cancels. Responsive: notes and effort hints drop away as the window narrows; a resize redraws it.
//
//   Model for chat                                          ↑↓ choose · ←→ effort · type to filter · ⏎ pick · esc
//   ❯ Auto                DualCode chooses: small talk on the cheapest model, questions on the lead
//   Claude Code
//     ✓ Opus              Deep reasoning for hard problems                          effort ‹ high ›
//   Codex
//       GPT-6.3-Astra     …

const tui = require('./tui');
const mouse = require('./mouse');
const { keys } = require('./editor');

// rows: [{ group?, label, note?, efforts?: [], effort?, current?, value }]. Resolves { row, effort } or null.
// verbs: words for the key hint, { value: 'effort', enter: 'pick' }. A row may set tone ('red', 'green', …) for its label.
// start: the row to begin on. onValue(row, value): called as ←→ changes a row's value (for menus that save at once).
// preview(row, effort): lines shown under the title, drawn again 12 times a second (a live preview of the chosen row).
function pick({ stdin, stdout, c, title, rows, hint = '', maxRows, verbs = {}, start, onValue, labelMax = 0, preview = null }) {
  const vWord = verbs.value || 'effort', eWord = verbs.enter || 'pick', hasValues = rows.some(r => r.efforts?.length > 1);
  return new Promise(resolve => {
    let sel = Number.isInteger(start) ? start : Math.max(0, rows.findIndex(r => r.current)), query = '', drawn = 0, done = false;
    // Where the picker sits on screen (from the cursor-position reply) and which list row each line shows.
    let top = 0, lineMap = [], effortCol = [];
    const twice = mouse.clicker();
    // Motion (fx.js): the chosen row sits on a soft band that fades in as you move, and the row under the mouse lights up.
    const cap = c.fx, fx = cap?.color ? require('./fx') : null;
    let hover = -1, shownSel = null, selAt = 0, animT = null;
    const BASE = cap?.light ? [246, 247, 251] : [28, 29, 38], SEL = cap?.light ? [220, 226, 252] : [46, 52, 88], HOV = cap?.light ? [236, 238, 247] : [36, 38, 52];
    const banded = (text, i, W) => {
      if (!fx) return text;
      if (i === sel) return fx.shade(cap, cap.motion >= 2 ? fx.mix(BASE, SEL, fx.ease.out((Date.now() - selAt) / 150)) : SEL, tui.pad(text, W - 1));
      if (i === hover) return fx.shade(cap, HOV, tui.pad(text, W - 1));
      return text;
    };
    const effortOf = new Map(rows.map(r => [r, r.effort || r.efforts?.[0] || '']));
    const cols = () => Math.max(20, stdout.columns || 100);
    const visible = () => {
      const q = query.toLowerCase();
      return q ? rows.filter(r => (r.label + ' ' + (r.group || '') + ' ' + (r.note || '') + ' ' + (r.value?.model || '')).toLowerCase().includes(q)) : rows;
    };
    function render() {
      const W = tui.frameWidth(cols()), list = visible();
      if (sel >= list.length) sel = Math.max(0, list.length - 1);
      const keys = W >= 90 ? '↑↓ choose' + (hasValues ? ' · ←→ ' + vWord : '') + ' · type to filter · ⏎ ' + eWord + ' · esc' : W >= 50 ? (hasValues ? '↑↓ ←→' : '↑↓') + ' · ⏎ ' + eWord + ' · esc' : '⏎ · esc';
      const head = c.bold(title) + (query ? c.accent('  /' + query) : '');
      const map = [], eff = [];
      const out = ['', tui.truncate(' ' + head + ' '.repeat(Math.max(2, W - 1 - tui.width(head) - tui.width(keys))) + c.gray(keys), W)];
      out.push(c.gray(' ' + '─'.repeat(W - 2)));
      if (preview) { const r = visible()[sel]; try { out.push(...preview(r, r ? effortOf.get(r) : '', W), c.gray(' ' + '─'.repeat(W - 2))); } catch {} }
      const labelW = Math.min(labelMax ? Math.max(20, Math.min(labelMax, W - 30)) : W >= 90 ? 34 : 26, Math.max(10, ...list.map(r => tui.width(r.label) + 2)));
      // Show a window of rows around the selection when the list is taller than the screen.
      const room = Math.max(4, (maxRows || (stdout.rows || 30)) - 8);
      const lines = [];
      let lastGroup = null;
      list.forEach((r, i) => {
        if (r.group !== lastGroup) { lastGroup = r.group; if (r.group) lines.push({ text: ' ' + c.gray(r.group), i: -1 }); }
        const on = i === sel, eff = effortOf.get(r);
        const effTxt = r.efforts?.length > 1 ? (on ? c.accent('‹ ') + c.bold(eff) + c.accent(' ›') : c.gray(eff)) : eff ? c.gray(eff) : '';
        const left = (on ? c.accent(' ❯ ') : '   ') + (r.current ? c.green('✓ ') : '  ') + (r.tone ? c[r.tone] : (x => x))((on ? c.bold : (x => x))(tui.pad(tui.truncate(r.label, labelW - 1), labelW)));
        const rightW = effTxt ? tui.width(effTxt) + 2 : 0;
        const noteW = W - 1 - tui.width(left) - rightW;
        const note = r.note && noteW >= 16 ? c.gray(tui.truncate(r.note, noteW - 1)) : '';
        lines.push({ text: banded(left + note + ' '.repeat(Math.max(1, W - 1 - tui.width(left) - tui.width(note) - tui.width(effTxt))) + effTxt, i, W), i, eff: effTxt ? W - tui.width(effTxt) : 0 });
      });
      if (!list.length) lines.push({ text: c.gray('   Nothing matches "' + query + '".'), i: -1 });
      const at = Math.max(0, lines.findIndex(l => l.i === sel));
      let from = Math.max(0, Math.min(at - Math.floor(room / 2), lines.length - room));
      const slice = lines.slice(from, from + room);
      out.forEach(() => { map.push(-1); eff.push(0); });
      if (from > 0) { out.push(c.gray('   ↑ ' + from + ' more')); map.push('up'); eff.push(0); }
      for (const l of slice) { out.push(l.text); map.push(l.i); eff.push(l.eff); }
      if (from + room < lines.length) { out.push(c.gray('   ↓ ' + (lines.length - from - room) + ' more')); map.push('down'); eff.push(0); }
      lineMap = map; effortCol = eff;
      // In a narrow window the notes get cut: the chosen row's note is shown whole under the list.
      const full = list[sel]?.note;
      if (full && W < 90) out.push(c.gray(' ' + '─'.repeat(W - 2)), ...tui.wrap(full, W - 4, ' ' + c.accent('› '), '   ').map(l => c.gray(l)));
      if (hint) out.push(c.gray(' ' + '─'.repeat(W - 2)), ...tui.wrap(hint, W - 2, ' ', ' ').map(l => c.gray(l)));
      return out;
    }
    function draw(tick = false) {
      if (fx && sel !== shownSel) {
        shownSel = sel; selAt = Date.now();
        if (cap.motion >= 2 && !animT) animT = setInterval(() => { if (done || Date.now() - selAt > 170) { clearInterval(animT); animT = null; } if (!done) draw(); }, 30);
      }
      const out = render();
      stdout.write('\x1b[?2026h' + (drawn ? '\x1b[' + drawn + 'A\r' : '\r') + '\x1b[J' + out.join('\n') + '\n' + '\x1b[?2026l' + (animT || tick ? '' : mouse.ASK_POSITION));
      drawn = out.length;
    }
    const previewT = preview && cap?.motion >= 2 ? setInterval(() => { if (!done) draw(true); }, 80) : null;
    let rt = null;
    const onResize = () => { clearTimeout(rt); rt = setTimeout(() => { stdout.write('\x1b[2J\x1b[H'); drawn = 0; draw(); }, 60); };
    const finish = result => {
      if (done) return;
      done = true;
      clearTimeout(rt); if (animT) { clearInterval(animT); animT = null; } if (previewT) clearInterval(previewT);
      stdout.write((drawn ? '\x1b[' + drawn + 'A\r' : '\r') + '\x1b[J');
      stdin.off('data', onData); stdout.off?.('resize', onResize);
      stdout.write('\x1b[?25h' + mouse.OFF);
      if (stdin.isTTY) stdin.setRawMode(false);
      stdin.pause();
      resolve(result);
    };
    const moveEffort = (r, dir) => {
      const i = r.efforts.indexOf(effortOf.get(r)), next = r.efforts[Math.max(0, Math.min(r.efforts.length - 1, i + dir))];
      if (next === effortOf.get(r)) return;
      effortOf.set(r, next);
      try { onValue?.(r, next); } catch {}
    };
    // Click: highlight a row; click it again (or double-click) to pick it. ‹ › change the effort. The wheel scrolls.
    function onMouse(e) {
      const list = visible();
      if (e.button === 'up' || e.button === 'down') { if (!e.press) return false; sel = Math.max(0, Math.min(list.length - 1, sel + (e.button === 'up' ? -1 : 1))); return true; }
      if (e.button === 'move') { const h = top ? lineMap[e.y - top] : -1, next = typeof h === 'number' ? h : -1; if (next === hover) return false; hover = next; return true; }
      if (e.button !== 'left' || !e.press || !top) return false;
      const line = e.y - top, at = lineMap[line];
      if (at === 'up') { sel = Math.max(0, sel - 5); return true; }
      if (at === 'down') { sel = Math.min(list.length - 1, sel + 5); return true; }
      if (typeof at !== 'number' || at < 0) return false;
      const r = list[at];
      if (effortCol[line] && e.x >= effortCol[line] && r.efforts?.length > 1) { sel = at; moveEffort(r, e.x < effortCol[line] + 3 ? -1 : 1); return true; }
      if (twice(at) || at === sel) { finish({ row: r, effort: effortOf.get(r) }); return null; }
      sel = at;
      return true;
    }
    function onData(d) {
      const parsed = mouse.parse(d);
      if (parsed.position) top = parsed.position.row - drawn;
      let changed = false;
      for (const e of parsed.mouse) { const r = onMouse(e); if (r === null) return; changed = changed || r; }
      if (!parsed.rest) { if (changed) draw(); return; }
      // Keys can arrive several in one chunk (key repeat, a fast typist, a paste): handle each one.
      for (const k of keys(parsed.rest)) {
        const s = k.seq || (k.name === 'escape' ? '\x1b' : k.name === 'newline' ? '\n' : k.paste != null ? k.paste.replace(/[\r\n\t]+/g, ' ') : k.ch || '');
        if (key(s) === 'done') return;
      }
      draw();
    }
    function key(s) {
      const list = visible(), r = list[sel];
      if (s === '\x1b' || s === '\x03') { finish(null); return 'done'; }
      if (s === '\r' || s === '\n') { finish(r ? { row: r, effort: effortOf.get(r) } : null); return 'done'; }
      if (s === '\x1b[A' || s === '\x1bOA' || s === '\x10') sel = (sel - 1 + list.length) % Math.max(1, list.length);
      else if (s === '\x1b[B' || s === '\x1bOB' || s === '\x0e' || s === '\t') sel = (sel + 1) % Math.max(1, list.length);
      else if (s === '\x1b[5~') sel = Math.max(0, sel - 8);
      else if (s === '\x1b[6~') sel = Math.min(list.length - 1, sel + 8);
      else if (s === '\x1b[H' || s === '\x1bOH') sel = 0;
      else if (s === '\x1b[F' || s === '\x1bOF') sel = Math.max(0, list.length - 1);
      else if ((s === '\x1b[C' || s === '\x1b[D' || s === '\x1bOC' || s === '\x1bOD') && r?.efforts?.length > 1) moveEffort(r, s.endsWith('C') ? 1 : -1);
      else if (s === '\x7f' || s === '\b') { query = query.slice(0, -1); sel = 0; }
      else if (s === '\x15') { query = ''; sel = 0; }
      else if (s && !s.startsWith('\x1b') && !/[\x00-\x1f]/.test(s)) { query += s; sel = 0; }
    }
    if (stdin.isTTY) stdin.setRawMode(true);
    stdout.write('\x1b[?25l' + mouse.ON + (fx && cap.motion >= 1 ? mouse.MOVE_ON : ''));
    stdin.setEncoding?.('utf8');
    stdin.on('data', onData);
    stdout.on?.('resize', onResize);
    stdin.resume();
    draw();
  });
}

module.exports = { pick };
