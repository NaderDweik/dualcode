'use strict';
// A small terminal emulator. In full-screen mode everything DualCode writes goes into it instead of straight to
// the terminal, so screen.js knows every character on screen, its colour and its link, and can draw, scroll,
// select and copy them itself (the way Claude Code and tmux do). Handles what DualCode and common CLIs write:
// text with wide characters, SGR colours, cursor moves, erases, scroll regions, insert/delete, the alternate
// screen, OSC 8 links and cursor-position reports. Lines that scroll off the top go into the scrollback, and a
// resize re-wraps long lines the way VTE does.

// Cell width, the same rule as tui.width (so layouts drawn by the app line up), plus zero-width joiners,
// variation selectors and combining marks, which join the cell before them.
function cellWidth(cp) {
  if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0x1f3fb && cp <= 0x1f3ff) || (cp >= 0xe0020 && cp <= 0xe007f)) return 0;
  return cp >= 0x1100 && (cp <= 0x115f || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0x1f300 && cp <= 0x1faff)) ? 2 : 1;
}

// One row: characters ('' marks the right half of a wide character), style ids and link ids. Shorter arrays mean
// the rest of the row is blank. wrapped: the text goes on in the next row (a soft wrap, not a newline).
const blank = () => ({ ch: [], st: [], ln: null, wrapped: false });

const MOUSE_MODES = new Set([9, 1000, 1002, 1003, 1005, 1006, 1015]);

class VT {
  constructor(cols, rows, { history = 10000, pass = () => {}, reply = () => {} } = {}) {
    this.cols = Math.max(2, cols | 0); this.rows = Math.max(2, rows | 0);
    this.maxHistory = history; this.pass = pass; this.reply = reply;
    this.styles = ['']; this.styleIds = new Map([['', 0]]); this.attrs = [{}];
    this.links = ['']; this.linkIds = new Map([['', 0]]);
    this.history = []; this.dropped = 0; this.pending = '';
    this.mouse = new Set(); this.sync = false; this.version = 0;
    this.reset();
  }
  reset() {
    this.screen = Array.from({ length: this.rows }, blank);
    this.primary = null; this.alt = false;
    this.x = 0; this.y = 0; this.wrapPending = false; this.top = 0; this.bottom = this.rows - 1;
    this.a = {}; this.style = 0; this.link = 0; this.saved = null; this.autowrap = true; this.cursorVisible = true;
  }

  // ——— styles and links, interned so each cell holds a small number ———
  intern(s) { let id = this.styleIds.get(s); if (id === undefined) { id = this.styles.length; this.styles.push(s); this.styleIds.set(s, id); this.attrs.push(parseStyle(s)); } return id; }
  internLink(u) { let id = this.linkIds.get(u); if (id === undefined) { id = this.links.length; this.links.push(u); this.linkIds.set(u, id); } return id; }
  eraseStyle() { return this.a.bg ? this.intern(this.a.bg) : 0; }

  // ——— input ———
  write(data) {
    const s = this.pending + data; this.pending = ''; this.version++;
    let i = 0;
    while (i < s.length) {
      const c = s.charCodeAt(i);
      if (c === 0x1b) {
        if (i + 1 >= s.length) { this.pending = s.slice(i); break; }
        const n = s[i + 1];
        if (n === '[') {
          let j = i + 2;
          while (j < s.length) { const d = s.charCodeAt(j); if (d >= 0x40 && d <= 0x7e) break; j++; }
          if (j >= s.length) { this.pending = s.slice(i); break; }
          this.csi(s.slice(i + 2, j), s[j], s.slice(i, j + 1)); i = j + 1; continue;
        }
        if (n === ']' || n === '_' || n === 'P' || n === '^' || n === 'X') {
          let j = i + 2, end = -1, len = 0;
          for (; j < s.length; j++) {
            if (s[j] === '\x07') { end = j; len = 1; break; }
            if (s[j] === '\x1b') { if (j + 1 >= s.length) break; if (s[j + 1] === '\\') { end = j; len = 2; break; } }
          }
          if (end < 0) { if (s.length - i < 1 << 20) this.pending = s.slice(i); break; }
          this.str(n, s.slice(i + 2, end), s.slice(i, end + len)); i = end + len; continue;
        }
        if ('()*+-./#%'.includes(n)) { if (i + 2 >= s.length) { this.pending = s.slice(i); break; } i += 3; continue; }
        this.esc(n); i += 2; continue;
      }
      if (c < 0x20 || c === 0x7f) { this.control(c); i++; continue; }
      let j = i + 1;
      while (j < s.length) { const d = s.charCodeAt(j); if (d < 0x20 || d === 0x7f || d === 0x1b) break; j++; }
      this.print(s.slice(i, j)); i = j;
    }
  }

  print(text) {
    for (const chr of text) {
      const w = cellWidth(chr.codePointAt(0));
      if (w === 0) { // joins the character before it
        const row = this.screen[this.y], px = this.wrapPending ? this.x : this.x - 1;
        let k = px; while (k > 0 && row.ch[k] === '') k--;
        if (k >= 0 && k < row.ch.length) row.ch[k] += chr;
        continue;
      }
      if (this.wrapPending && this.autowrap) { this.screen[this.y].wrapped = true; this.x = 0; this.index(); }
      this.wrapPending = false;
      if (w === 2 && this.x === this.cols - 1) {
        if (this.autowrap) { this.put(this.x, ' ', 1); this.screen[this.y].wrapped = true; this.x = 0; this.index(); } else continue;
      }
      this.put(this.x, chr, w);
      if (this.x + w >= this.cols) { this.x = this.cols - 1; this.wrapPending = true; } else this.x += w;
    }
  }
  put(x, chr, w) {
    const row = this.screen[this.y];
    while (row.ch.length < x + w) { row.ch.push(' '); row.st.push(0); if (row.ln) row.ln.push(0); }
    if (row.ch[x] === '' && x > 0) row.ch[x - 1] = ' ';
    if (row.ch[x + w] === '') row.ch[x + w] = ' ';
    if (this.link && !row.ln) row.ln = new Array(row.ch.length).fill(0);
    for (let k = 0; k < w; k++) { row.ch[x + k] = k ? '' : chr; row.st[x + k] = this.style; if (row.ln) row.ln[x + k] = this.link; }
  }

  control(c) {
    if (c === 0x0a || c === 0x0b || c === 0x0c) { this.x = 0; this.wrapPending = false; this.index(); } // the tty turns \n into \r\n
    else if (c === 0x0d) { this.x = 0; this.wrapPending = false; }
    else if (c === 0x08) { if (this.x > 0) this.x--; this.wrapPending = false; }
    else if (c === 0x09) { this.x = Math.min(this.cols - 1, (Math.floor(this.x / 8) + 1) * 8); this.wrapPending = false; }
    else if (c === 0x07) this.pass('\x07');
  }
  index() { if (this.y === this.bottom) this.scrollUp(1); else if (this.y < this.rows - 1) this.y++; }
  reverseIndex() { if (this.y === this.top) this.scrollDown(1); else if (this.y > 0) this.y--; }
  scrollUp(n) {
    for (let k = 0; k < n; k++) {
      const [gone] = this.screen.splice(this.top, 1);
      if (this.top === 0 && !this.alt) this.keep(gone);
      this.screen.splice(this.bottom, 0, this.blankRow());
    }
  }
  scrollDown(n) { for (let k = 0; k < n; k++) { this.screen.splice(this.bottom, 1); this.screen.splice(this.top, 0, this.blankRow()); } }
  blankRow() { const r = blank(), e = this.eraseStyle(); if (e) { r.ch = new Array(this.cols).fill(' '); r.st = new Array(this.cols).fill(e); } return r; }
  keep(row) {
    this.history.push(row);
    if (this.history.length > this.maxHistory + 256) { const cut = this.history.length - this.maxHistory; this.history.splice(0, cut); this.dropped += cut; }
  }

  // Erase cells [from, to) of row y.
  erase(y, from, to) {
    const row = this.screen[y], e = this.eraseStyle();
    if (!e && to >= row.ch.length) { row.ch.length = Math.min(row.ch.length, from); row.st.length = row.ch.length; if (row.ln) row.ln.length = row.ch.length; }
    else {
      while (row.ch.length < to) { row.ch.push(' '); row.st.push(0); if (row.ln) row.ln.push(0); }
      for (let k = from; k < to; k++) { row.ch[k] = ' '; row.st[k] = e; if (row.ln) row.ln[k] = 0; }
    }
    if (row.ch[from] === '' && from > 0) row.ch[from - 1] = ' ';
    if (to >= this.cols) row.wrapped = false;
  }

  csi(params, final, raw) {
    const prefix = /^[?<>=]/.test(params) ? params[0] : '';
    const body = prefix ? params.slice(1) : params;
    if (/[ $"'!]$/.test(body)) { if (final === 'q' || final === 'p') this.pass(raw); return; } // cursor shape, mode queries
    const ps = body.split(';'), n = (k, d = 1) => { const v = parseInt(ps[k], 10); return Number.isFinite(v) && v > 0 ? v : d; };
    const C = this.cols, R = this.rows, clampX = v => Math.max(0, Math.min(C - 1, v)), clampY = v => Math.max(0, Math.min(R - 1, v));
    if (prefix === '?' && (final === 'h' || final === 'l')) { for (const m of ps) this.mode(Number(m), final === 'h', raw); return; }
    if (prefix) { this.pass(raw); return; } // kitty keyboard (>1u, <u, ?u), modifyOtherKeys (>4;0m), secondary DA …
    if (final !== 'm') this.wrapPending = false;
    switch (final) {
      case 'm': this.sgr(ps); break;
      case 'A': this.y = Math.max(this.y >= this.top ? this.top : 0, this.y - n(0)); break;
      case 'B': case 'e': this.y = Math.min(this.y <= this.bottom ? this.bottom : R - 1, this.y + n(0)); break;
      case 'C': case 'a': this.x = clampX(this.x + n(0)); break;
      case 'D': this.x = clampX(this.x - n(0)); break;
      case 'E': this.x = 0; this.y = clampY(this.y + n(0)); break;
      case 'F': this.x = 0; this.y = clampY(this.y - n(0)); break;
      case 'G': case '`': this.x = clampX(n(0) - 1); break;
      case 'd': this.y = clampY(n(0) - 1); break;
      case 'H': case 'f': this.y = clampY(n(0) - 1); this.x = clampX(n(1) - 1); break;
      case 'J': {
        const m = parseInt(ps[0], 10) || 0;
        if (m === 0) { this.erase(this.y, this.x, C); for (let y = this.y + 1; y < R; y++) this.erase(y, 0, C); }
        else if (m === 1) { for (let y = 0; y < this.y; y++) this.erase(y, 0, C); this.erase(this.y, 0, this.x + 1); }
        else if (m === 2) for (let y = 0; y < R; y++) this.erase(y, 0, C);
        else if (m === 3 && !this.alt) { this.dropped += this.history.length; this.history = []; }
        break;
      }
      case 'K': { const m = parseInt(ps[0], 10) || 0; if (m === 0) this.erase(this.y, this.x, C); else if (m === 1) this.erase(this.y, 0, this.x + 1); else this.erase(this.y, 0, C); break; }
      case 'L': if (this.y >= this.top && this.y <= this.bottom) for (let k = 0; k < n(0); k++) { this.screen.splice(this.bottom, 1); this.screen.splice(this.y, 0, this.blankRow()); } this.x = 0; break;
      case 'M': if (this.y >= this.top && this.y <= this.bottom) for (let k = 0; k < n(0); k++) { this.screen.splice(this.y, 1); this.screen.splice(this.bottom, 0, this.blankRow()); } this.x = 0; break;
      case '@': { const row = this.screen[this.y]; if (this.x < row.ch.length) { const k = n(0); row.ch.splice(this.x, 0, ...Array(k).fill(' ')); row.st.splice(this.x, 0, ...Array(k).fill(0)); if (row.ln) row.ln.splice(this.x, 0, ...Array(k).fill(0)); for (const a of [row.ch, row.st, row.ln]) if (a && a.length > C) a.length = C; } break; }
      case 'P': { const row = this.screen[this.y]; const k = n(0); row.ch.splice(this.x, k); row.st.splice(this.x, k); if (row.ln) row.ln.splice(this.x, k); if (row.ch[this.x] === '') row.ch[this.x] = ' '; break; }
      case 'X': this.erase(this.y, this.x, Math.min(C, this.x + n(0))); break;
      case 'S': this.scrollUp(n(0)); break;
      case 'T': this.scrollDown(n(0)); break;
      case 'r': { const t = n(0) - 1, b = n(1, R) - 1; if (t < b && b < R) { this.top = t; this.bottom = b; } else { this.top = 0; this.bottom = R - 1; } this.x = 0; this.y = 0; break; }
      case 's': this.save(); break;
      case 'u': this.restore(); break;
      case 'n': if (ps[0] === '6') this.reply('\x1b[' + (this.y + 1) + ';' + (this.x + 1) + 'R'); else if (ps[0] === '5') this.reply('\x1b[0n'); break;
      case 'c': this.pass(raw); break;
      default: break; // window ops, insert mode, …: nothing to draw
    }
  }
  mode(m, on, raw) {
    if (m === 25) this.cursorVisible = on;
    else if (m === 7) this.autowrap = on;
    else if (m === 2026) this.sync = on;
    else if (m === 1049 || m === 1047 || m === 47) this.altScreen(on, m === 1049);
    else if (MOUSE_MODES.has(m)) { if (on) this.mouse.add(m); else this.mouse.delete(m); }
    else if (m === 2004 || m === 1004 || m === 1036 || m === 1007) this.pass('\x1b[?' + m + (on ? 'h' : 'l'));
    void raw;
  }
  altScreen(on, cursor) {
    if (on === this.alt) return;
    if (on) {
      if (cursor) this.save();
      this.primary = { screen: this.screen, top: this.top, bottom: this.bottom };
      this.screen = Array.from({ length: this.rows }, blank); this.alt = true; this.top = 0; this.bottom = this.rows - 1;
    } else {
      Object.assign(this, this.primary); this.primary = null; this.alt = false;
      if (cursor) this.restore();
    }
  }
  save() { this.saved = { x: this.x, y: this.y, a: { ...this.a }, style: this.style, link: this.link }; }
  restore() { if (!this.saved) { this.x = 0; this.y = 0; return; } Object.assign(this, { x: this.saved.x, y: this.saved.y, a: { ...this.saved.a }, style: this.saved.style, link: this.saved.link }); this.wrapPending = false; this.x = Math.min(this.x, this.cols - 1); this.y = Math.min(this.y, this.rows - 1); }

  esc(n) {
    if (n === '7') this.save();
    else if (n === '8') this.restore();
    else if (n === 'M') { this.wrapPending = false; this.reverseIndex(); }
    else if (n === 'D') { this.wrapPending = false; this.index(); }
    else if (n === 'E') { this.x = 0; this.wrapPending = false; this.index(); }
    else if (n === 'c') { this.reset(); this.mouse.clear(); }
  }
  str(kind, body, raw) {
    if (kind === ']') {
      const semi = body.indexOf(';'), num = semi < 0 ? body : body.slice(0, semi);
      if (num === '8') { const rest = body.slice(semi + 1), url = rest.slice(rest.indexOf(';') + 1); this.link = url ? this.internLink(url) : 0; return; }
      if (num === '1337') return; // inline images: not in full screen
      this.pass(raw); return; // title, clipboard, notifications, colour queries
    }
    if (kind === '_' && /(^|,)a=q(,|;|$)/.test(body)) { this.pass(raw); return; } // kitty graphics query
    if (kind === 'P' && /^[+$]q/.test(body)) this.pass(raw); // capability queries
  }

  sgr(ps) {
    const a = this.a;
    const color = (n, v) => { if (n === 38) a.fg = '38;' + v; else if (n === 48) a.bg = '48;' + v; else a.uc = '58;' + v; };
    for (let k = 0; k < ps.length; k++) {
      const p = ps[k];
      if (p.includes(':')) {
        const sub = p.split(':'), n = Number(sub[0]);
        if (n === 4) a.u = Number(sub[1]) || 0;
        else if (n === 38 || n === 48 || n === 58) {
          if (sub[1] === '5') color(n, '5;' + (Number(sub[2]) || 0));
          else if (sub[1] === '2') color(n, '2;' + (sub.length >= 6 ? sub.slice(3, 6) : sub.slice(2, 5)).map(x => Number(x) || 0).join(';'));
        }
        continue;
      }
      const n = p === '' ? 0 : Number(p);
      if (n === 38 || n === 48 || n === 58) {
        if (ps[k + 1] === '5') { color(n, '5;' + (Number(ps[k + 2]) || 0)); k += 2; }
        else if (ps[k + 1] === '2') { color(n, '2;' + [ps[k + 2], ps[k + 3], ps[k + 4]].map(x => Number(x) || 0).join(';')); k += 4; }
        continue;
      }
      if (n === 0) { for (const key of Object.keys(a)) delete a[key]; }
      else if (n === 1) a.b = 1; else if (n === 2) a.d = 1; else if (n === 3) a.i = 1; else if (n === 4) a.u = 1;
      else if (n === 5 || n === 6) a.k = 1; else if (n === 7) a.r = 1; else if (n === 8) a.h = 1; else if (n === 9) a.s = 1;
      else if (n === 21) a.u = 2; else if (n === 22) { delete a.b; delete a.d; } else if (n === 23) delete a.i; else if (n === 24) delete a.u;
      else if (n === 25) delete a.k; else if (n === 27) delete a.r; else if (n === 28) delete a.h; else if (n === 29) delete a.s;
      else if ((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) a.fg = String(n); else if (n === 39) delete a.fg;
      else if ((n >= 40 && n <= 47) || (n >= 100 && n <= 107)) a.bg = String(n); else if (n === 49) delete a.bg;
      else if (n === 53) a.o = 1; else if (n === 55) delete a.o; else if (n === 59) delete a.uc;
    }
    this.style = this.intern(styleOf(a));
  }

  // ——— reading, for the screen ———
  get size() { return this.history.length + this.rows; }
  // Row by absolute index: dropped… is history, then the screen. Stays stable while new lines arrive.
  row(abs) { const k = abs - this.dropped; if (this.alt) return k >= this.history.length ? this.screen[k - this.history.length] : undefined; return k < 0 ? undefined : k < this.history.length ? this.history[k] : this.screen[k - this.history.length]; }
  get screenTop() { return this.dropped + this.history.length; }

  // Text from (abs1, col1) to (abs2, col2), both included. Soft-wrapped rows join without a newline.
  text(a1, c1, a2, c2) {
    const out = [];
    for (let abs = a1; abs <= a2; abs++) {
      const row = this.row(abs); if (!row) continue;
      const from = abs === a1 ? c1 : 0, to = abs === a2 ? c2 : this.cols - 1;
      let s = '';
      for (let k = from; k <= to && k < row.ch.length; k++) if (row.ch[k] !== '') s += row.ch[k];
      if (!(row.wrapped && abs !== a2)) s = s.replace(/\s+$/, '');
      out.push(s + (abs !== a2 && !row.wrapped ? '\n' : ''));
    }
    return out.join('');
  }
  lineText(row) { return row ? row.ch.map(ch => ch === '' ? '\u0000' : ch).join('') : ''; }

  // Resize. The primary screen re-wraps long lines (soft wraps join and split again) and keeps the cursor on its
  // character; the alternate screen is cut or padded, since full-screen apps draw it again.
  resize(cols, rows) {
    cols = Math.max(2, cols | 0); rows = Math.max(2, rows | 0);
    if (cols === this.cols && rows === this.rows) return;
    this.version++;
    const fit = this.fit;

    const cut = row => { for (const a of [row.ch, row.st, row.ln]) if (a && a.length > cols) a.length = cols; if (row.ch[cols - 1] !== undefined && cellWidth((row.ch[cols - 1] || ' ').codePointAt(0)) === 2) row.ch[cols - 1] = ' '; row.wrapped = false; return row; };
    if (this.alt) {
      this.screen = fit(this.screen.map(cut), rows);
      if (this.primary) { this.primary.screen = fit(this.primary.screen.map(cut), rows); this.primary.top = 0; this.primary.bottom = rows - 1; }
      this.cols = cols; this.rows = rows; this.top = 0; this.bottom = rows - 1;
      this.x = Math.min(this.x, cols - 1); this.y = Math.min(this.y, rows - 1); this.wrapPending = false;
      return;
    }
    const r = this.reflow(this.screen, cols, rows, { x: this.x, y: this.y });
    this.screen = r.screen; this.x = r.x; this.y = r.y;
    this.cols = cols; this.rows = rows; this.top = 0; this.bottom = rows - 1; this.wrapPending = false;
  }
  fit(screen, n) { while (screen.length > n) screen.shift(); while (screen.length < n) screen.push(blank()); return screen; }
  reflow(screen, cols, rows, cur) {
    const fit = this.fit;
    // Drop empty rows under the cursor: they were never written.
    let last = screen.length - 1;
    while (last > cur.y && !screen[last].ch.length) last--;
    const all = this.history.concat(screen.slice(0, last + 1)), curAbs = this.history.length + cur.y;
    const out = []; let nx = 0, ny = -1;
    for (let k = 0; k < all.length;) {
      // One logical line: rows joined by soft wraps.
      const ch = [], st = [], ln = []; let any = false, curAt = -1;
      for (;;) {
        const row = all[k];
        if (k === curAbs) curAt = ch.length + cur.x;
        const len = row.wrapped ? Math.max(row.ch.length, this.cols) : row.ch.length;
        for (let i = 0; i < len; i++) { ch.push(row.ch[i] ?? ' '); st.push(row.st[i] ?? 0); ln.push(row.ln ? row.ln[i] || 0 : 0); }
        if (row.ln) any = true;
        k++;
        if (!row.wrapped || k >= all.length) break;
      }
      const start = out.length;
      let row = blank(), col = 0;
      for (let i = 0; i <= ch.length; i++) {
        if (i === curAt) { nx = col; ny = out.length; }
        if (i === ch.length) break;
        if (ch[i] === '') continue;
        const w = i + 1 < ch.length && ch[i + 1] === '' ? 2 : 1;
        if (col + w > cols) { row.wrapped = true; out.push(row); row = blank(); col = 0; if (i === curAt) { nx = 0; ny = out.length; } }
        row.ch.push(ch[i]); row.st.push(st[i]); if (any) (row.ln = row.ln || []).push(ln[i]);
        if (w === 2) { row.ch.push(''); row.st.push(st[i]); if (any) row.ln.push(ln[i]); }
        col += w;
      }
      out.push(row);
      if (curAt >= ch.length && ny < start) { nx = Math.min(cols - 1, col + (curAt - ch.length)); ny = out.length - 1; }
      // trailing blanks of a cut row are not content
      for (let r = start; r < out.length; r++) if (!out[r].wrapped) { const o = out[r]; while (o.ch.length && o.ch[o.ch.length - 1] === ' ' && !o.st[o.st.length - 1]) { o.ch.pop(); o.st.pop(); if (o.ln) o.ln.pop(); } }
    }
    if (ny < 0) { ny = out.length; out.push(blank()); nx = 0; }
    let screenStart = Math.max(0, out.length - rows);
    if (ny < screenStart) screenStart = ny;
    this.history = out.slice(0, screenStart);
    const next = fit(out.slice(screenStart, screenStart + rows), rows);
    return { screen: next, x: Math.min(nx, cols - 1), y: ny - screenStart };
  }
}

function styleOf(a) {
  const p = [];
  if (a.b) p.push('1'); if (a.d) p.push('2'); if (a.i) p.push('3');
  if (a.u) p.push(a.u === 1 ? '4' : '4:' + a.u);
  if (a.k) p.push('5'); if (a.r) p.push('7'); if (a.h) p.push('8'); if (a.s) p.push('9'); if (a.o) p.push('53');
  if (a.fg) p.push(a.fg); if (a.bg) p.push(a.bg); if (a.uc) p.push(a.uc);
  return p.join(';');
}
function parseStyle(s) {
  const a = {};
  if (!s) return a;
  const ps = s.split(';');
  for (let k = 0; k < ps.length; k++) {
    const p = ps[k];
    if (p === '38' || p === '48' || p === '58') { const len = ps[k + 1] === '5' ? 2 : 4, v = p + ';' + ps.slice(k + 1, k + 1 + len).join(';'); if (p === '38') a.fg = v; else if (p === '48') a.bg = v; else a.uc = v; k += len; continue; }
    if (p === '1') a.b = 1; else if (p === '2') a.d = 1; else if (p === '3') a.i = 1; else if (p === '4') a.u = 1; else if (p.startsWith('4:')) a.u = Number(p.slice(2));
    else if (p === '5') a.k = 1; else if (p === '7') a.r = 1; else if (p === '8') a.h = 1; else if (p === '9') a.s = 1; else if (p === '53') a.o = 1;
    else if (/^(3|9)\d$/.test(p)) a.fg = p; else if (/^(4|10)\d$/.test(p)) a.bg = p;
  }
  return a;
}

module.exports = { VT, cellWidth, styleOf, parseStyle };
