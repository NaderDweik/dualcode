'use strict';
// Full-screen mode. DualCode takes the whole window (the alternate screen) and draws it itself from vt.js, the
// way Claude Code and tmux do, so it owns the mouse and knows every character under it:
//   drag to select, copied when you let go · double-click a word or path, triple-click a line
//   wheel or Shift+PgUp/PgDn to scroll back · Esc or any key jumps back to the bottom
//   middle-click pastes the selection · right-click copies the selection or pastes the clipboard
//   click a link, URL or file path to open it · Shift+drag still gives the terminal's own selection
// Clicks without a drag still reach DualCode's lists and the agent panel. When DualCode quits, the whole
// conversation is printed into the normal terminal, so it stays in your scrollback.
// `dualcode --classic` (or "screen": "classic") keeps the old inline mode.
const { StringDecoder } = require('node:string_decoder');
const { VT, parseStyle, styleOf } = require('./vt');

const MOUSE_ON = '\x1b[?1002h\x1b[?1006h', HOVER_ON = '\x1b[?1003h', MOUSE_OFF = '\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1006l';
const WORD = /[\p{L}\p{N}_\-./~:@%+#?=&,\\]/u;
const URL_RE = /\b(?:https?|file):\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)\]}]/g;
const PATH_RE = /(?:~|\.{1,2})?\/?[\w.@-]+(?:\/[\w.@-]+)*\.\w+(?::\d+(?::\d+)?)?|(?:~|\.{1,2})?(?:\/[\w.@-]+){2,}/g;

let current = null;

// Should this session go full screen? Real terminals only; --classic, "screen": "classic", screen readers,
// --json and dumb terminals keep the inline mode.
function wanted({ stdin, stdout, env = process.env, flags = {}, setting }) {
  if (!stdin?.isTTY || !stdout?.isTTY || typeof stdin.setRawMode !== 'function') return false;
  if (flags.classic || flags.json || flags.screenReader || setting === 'classic' || env.DUALCODE_CLASSIC) return false;
  if (env.TERM === 'dumb' || env.DUALCODE_SCREEN_READER || env.CI) return false;
  return true;
}

function start({ stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, env = process.env, cwd = process.cwd(),
  copy = text => require('./clipboard').copy(text), paste = () => require('./clipboard').pasteText(cwd), open = target => openTarget(target, cwd, env),
  history = 10000, now = () => Date.now(), timers = { setTimeout, clearTimeout, setInterval, clearInterval } } = {}) {
  if (current) return current;
  const realWrite = stdout.write.bind(stdout), outWrite = stdout.write, errWrite = stderr.write, emit = stdin.emit;
  const real = s => { try { realWrite(s); } catch {} };
  const inject = s => setImmediate(() => emit.call(stdin, 'data', s));
  const vt = new VT(stdout.columns || 80, stdout.rows || 24, { history, pass: real, reply: inject });

  let view = null; // null: follow the bottom; else the absolute row at the top of the window
  let sel = null; // { a: {abs, col}, b: {abs, col} }
  let press = null, dragging = false, clicks = { n: 0, at: 0, abs: -1, col: -1 }, edge = null;
  let toast = null, toastTimer = null, primary = '', wheelToApp = true, hover = false;
  let prev = [], prevCursor = '', queued = false, last = 0, syncAt = 0, stopped = false, suspended = 0;
  const decoders = new Map();

  // ——— output: the app writes into the emulator; frames are drawn from it ———
  const capture = stream => function (chunk, enc, cb) {
    if (stopped || suspended) return (stream === stdout ? outWrite : errWrite).call(this, chunk, enc, cb);
    let s;
    if (typeof chunk === 'string') s = chunk;
    else { let d = decoders.get(stream); if (!d) decoders.set(stream, d = new StringDecoder('utf8')); s = d.write(chunk); }
    vt.write(s);
    schedule();
    const done = typeof enc === 'function' ? enc : cb;
    if (typeof done === 'function') process.nextTick(done);
    return true;
  };
  stdout.write = capture(stdout); stderr.write = capture(stderr);

  const schedule = () => {
    if (queued || stopped || suspended) return;
    queued = true;
    const wait = Math.max(0, 8 - (now() - last));
    if (wait) timers.setTimeout(frame, wait); else setImmediate(frame);
  };

  const bottomView = () => vt.screenTop;
  const topRow = () => (view === null || vt.alt ? (vt.alt ? vt.screenTop : bottomView()) : view);
  const clampView = () => { if (view === null) return; if (vt.alt) { view = null; return; } view = Math.max(vt.dropped, Math.min(view, bottomView())); if (view === bottomView()) view = null; };

  const selStyle = new Map(), linkStyle = new Map();
  const restyle = (cache, id, change) => { let v = cache.get(id); if (v === undefined) { const a = { ...parseStyle(vt.styles[id]) }; change(a); v = vt.intern(styleOf(a)); cache.set(id, v); } return v; };
  const selected = (abs, col) => {
    if (!sel) return false;
    let { a, b } = sel; if (b.abs < a.abs || (b.abs === a.abs && b.col < a.col)) [a, b] = [b, a];
    if (abs < a.abs || abs > b.abs) return false;
    if (abs === a.abs && col < a.col) return false;
    if (abs === b.abs && col > b.col) return false;
    return true;
  };
  const SEL = a => { delete a.r; a.bg = '48;5;24'; if (!a.fg || a.fg === '34' || a.fg === '94') a.fg = '97'; };
  const LINK = a => { a.u = 1; };

  // A row as the string that draws it. Positions are pinned after non-ASCII characters, so a terminal that
  // measures an emoji differently cannot shift the rest of the row.
  const draw = (cells, C) => {
    let out = '', style = -1;
    for (let x = 0; x < C; x++) {
      const cell = cells[x];
      if (!cell) { // the rest is blank, in the default style
        out += (style !== 0 ? '\x1b[0m' : '') + '\x1b[K';
        return out;
      }
      if (cell.ch === '') continue;
      if (cell.st !== style) { style = cell.st; out += '\x1b[0' + (vt.styles[style] ? ';' + vt.styles[style] : '') + 'm'; }
      out += cell.ch;
      if (cell.ch.charCodeAt(0) > 0x2ff && !(cell.ch.charCodeAt(0) >= 0x2500 && cell.ch.charCodeAt(0) <= 0x25ff)) out += '\x1b[' + (x + cell.w + 1) + 'G';
    }
    return out + '\x1b[0m';
  };
  const cellsOf = (abs, C) => {
    const row = vt.row(abs), cells = [];
    const n = row ? Math.min(row.ch.length, C) : 0;
    let lastUsed = -1;
    for (let x = 0; x < C; x++) {
      const ch = x < n ? row.ch[x] : ' ';
      let st = x < n ? row.st[x] : 0;
      const ln = x < n && row.ln ? row.ln[x] : 0;
      if (ln) st = restyle(linkStyle, st, LINK);
      if (selected(abs, x)) st = restyle(selStyle, st, SEL);
      const w = ch !== '' && x + 1 < n && row.ch[x + 1] === '' ? 2 : 1;
      cells.push({ ch, st, w });
      if (ch !== ' ' || st) lastUsed = x;
    }
    cells.length = lastUsed + 1;
    return cells;
  };
  const overlay = (cells, text, st, at) => { for (let k = 0; k < text.length; k++) cells[at + k] = { ch: text[k], st, w: 1 }; for (let k = 0; k < at; k++) if (!cells[k]) cells[k] = { ch: ' ', st: 0, w: 1 }; };

  function frame() {
    queued = false;
    if (stopped || suspended) return;
    if (vt.sync) { if (!syncAt) syncAt = now(); if (now() - syncAt < 150) { timers.setTimeout(schedule, 16); return; } }
    syncAt = 0; last = now();
    clampView();
    const C = vt.cols, R = vt.rows, top = topRow();
    let out = '';
    for (let r = 0; r < R; r++) {
      const cells = cellsOf(top + r, C);
      if (r === R - 1 && view !== null) {
        const below = bottomView() - view;
        const text = ' ↓ ' + below + ' line' + (below === 1 ? '' : 's') + ' below · scroll down or press Esc to jump back ';
        cells.length = 0; overlay(cells, text.slice(0, C).padEnd(C), vt.intern('1;38;5;16;48;5;79'), 0);
      }
      if (r === 0 && toast) { const t = ' ' + toast + ' '; overlay(cells, t.slice(0, C), vt.intern('1;38;5;16;48;5;79'), Math.max(0, C - t.length - 1)); }
      const s = draw(cells, C);
      if (s !== prev[r]) { out += '\x1b[' + (r + 1) + ';1H' + s; prev[r] = s; }
    }
    const show = view === null && vt.cursorVisible && !dragging;
    const cursor = show ? '\x1b[' + (vt.y + 1) + ';' + (vt.x + 1) + 'H\x1b[?25h' : '\x1b[?25l';
    if (out || cursor !== prevCursor) { real('\x1b[?2026h' + out + cursor + '\x1b[?2026l'); prevCursor = cursor; }
    const wantHover = vt.mouse.has(1003);
    if (wantHover !== hover) { hover = wantHover; real(hover ? HOVER_ON : '\x1b[?1003l' + MOUSE_ON); }
  }
  const redraw = () => { prev = []; prevCursor = ''; real('\x1b[0m\x1b[2J'); schedule(); };

  const say = (text, ms = 1600) => { toast = text; timers.clearTimeout(toastTimer); toastTimer = timers.setTimeout(() => { toast = null; schedule(); }, ms); schedule(); };
  const scrollBy = n => { if (vt.alt) return; view = (view === null ? bottomView() : view) + n; clampView(); schedule(); };
  const follow = () => { if (view !== null) { view = null; schedule(); } };

  // ——— mouse ———
  const at = (x, y) => ({ abs: topRow() + Math.max(0, Math.min(vt.rows - 1, y - 1)), col: Math.max(0, Math.min(vt.cols - 1, x - 1)) });
  const finishCopy = () => {
    if (!sel) return;
    let { a, b } = sel; if (b.abs < a.abs || (b.abs === a.abs && b.col < a.col)) [a, b] = [b, a];
    const text = vt.text(a.abs, a.col, b.abs, b.col);
    if (!text.trim()) { sel = null; schedule(); return; }
    primary = text;
    let ok = false; try { ok = copy(text); } catch {}
    if (!ok || env.SSH_TTY || env.SSH_CONNECTION) real('\x1b]52;c;' + Buffer.from(text).toString('base64') + '\x07');
    say('✓ Copied ' + text.length + ' character' + (text.length === 1 ? '' : 's'));
  };
  const wordAt = (abs, col) => {
    const row = vt.row(abs); if (!row) return null;
    const isWord = k => row.ch[k] !== undefined && (row.ch[k] === '' || WORD.test(row.ch[k]));
    if (!isWord(col)) return null;
    let a = col, b = col;
    while (a > 0 && isWord(a - 1)) a--;
    while (b + 1 < row.ch.length && isWord(b + 1)) b++;
    while (b > a && /[.,:;]/.test(row.ch[b])) b--; // a full stop after a path is not part of it
    return { a: { abs, col: a }, b: { abs, col: b } };
  };
  const lineAt = abs => { let a = abs, b = abs; while (vt.row(a - 1)?.wrapped) a--; while (vt.row(b)?.wrapped) b++; return { a: { abs: a, col: 0 }, b: { abs: b, col: vt.cols - 1 } }; };
  // What a click opens: an OSC 8 link, a URL, or a file path that exists.
  const targetAt = (abs, col) => {
    const row = vt.row(abs); if (!row) return null;
    if (row.ln && row.ln[col]) return vt.links[row.ln[col]];
    const text = vt.lineText(row).replace(/\u0000/g, '');
    const offset = row.ch.slice(0, col).filter(c => c !== '').join('').length;
    for (const re of [URL_RE, PATH_RE]) { re.lastIndex = 0; let m; while ((m = re.exec(text))) if (offset >= m.index && offset < m.index + m[0].length) return re === URL_RE ? m[0] : { path: m[0] }; }
    return null;
  };
  const stopEdge = () => { if (edge) { timers.clearInterval(edge); edge = null; } };

  function onMouse(b, x, y, down, raw) {
    const button = b & 3, motion = b & 32, wheel = b & 64;
    const appMouse = vt.mouse.size > 0 && view === null && !sel;
    if (wheel) {
      if (vt.mouse.size > 0 && view === null && wheelToApp) return raw;
      scrollBy(button === 0 ? -3 : 3); return '';
    }
    if (motion && !press) return vt.mouse.has(1003) && view === null ? raw : '';
    if (motion && press) {
      const p = at(x, y);
      if (!dragging && (p.abs !== press.p.abs || p.col !== press.p.col)) { dragging = true; sel = { a: press.p, b: p }; }
      if (dragging) {
        sel.b = p;
        stopEdge();
        if (y <= 1 || y >= vt.rows) edge = timers.setInterval(() => { scrollBy(y <= 1 ? -1 : 1); if (sel) sel.b = at(x, y); schedule(); }, 60);
        schedule();
      }
      return '';
    }
    if (down) {
      if (button === 0) {
        press = { p: at(x, y), raw, app: appMouse, ctrl: !!(b & 16) };
        const t = now();
        clicks = t - clicks.at < 450 && clicks.abs === press.p.abs && Math.abs(clicks.col - press.p.col) <= 1 ? { n: clicks.n + 1, at: t, abs: press.p.abs, col: press.p.col } : { n: 1, at: t, abs: press.p.abs, col: press.p.col };
        return '';
      }
      if (button === 1) { const t = primary || ''; if (t) inject('\x1b[200~' + t + '\x1b[201~'); return ''; }
      if (button === 2) {
        if (sel) { finishCopy(); sel = null; schedule(); return ''; }
        let t = ''; try { t = paste(); } catch {} if (t) inject('\x1b[200~' + t + '\x1b[201~'); return '';
      }
      return '';
    }
    // release
    stopEdge();
    if (!press) return '';
    const p = press; press = null;
    if (dragging) { dragging = false; finishCopy(); schedule(); return ''; }
    // A menu or the agent panel asked for the mouse: clicks (and double-clicks) are theirs; Ctrl+click still opens links.
    if (p.app && !p.ctrl) { if (sel) { sel = null; schedule(); } return p.raw + raw; }
    if (clicks.n === 2) { sel = wordAt(p.p.abs, p.p.col); if (sel) finishCopy(); schedule(); return ''; }
    if (clicks.n >= 3) { sel = lineAt(p.p.abs); finishCopy(); schedule(); return ''; }
    const hadSel = !!sel; sel = null; schedule();
    if (hadSel) return '';
    const target = targetAt(p.p.abs, p.p.col);
    if (target && (!p.app || p.ctrl)) { const name = typeof target === 'string' ? target : target.path; if (open(target)) say('↗ Opening ' + name.replace(/^file:\/\//, '').slice(-60)); return ''; }
    return p.app ? p.raw + raw : '';
  }

  // ——— keys ———
  let carry = '';
  function onKeys(s) {
    if (s === '\x1b' && (view !== null || sel)) { sel = null; follow(); schedule(); return ''; }
    s = s.replace(/\x1b\[([56]);2~|\x1b\[1;2([HF])/g, (_, pg, he) => {
      if (pg) scrollBy((pg === '5' ? -1 : 1) * Math.max(1, vt.rows - 2)); else if (he === 'H') { view = vt.dropped; clampView(); schedule(); } else follow();
      return '';
    });
    if (vt.mouse.size === 0) s = s.replace(/\x1b\[([56])~/g, (_, pg) => { scrollBy((pg === '5' ? -1 : 1) * Math.max(1, vt.rows - 2)); return ''; });
    if (s && (view !== null || sel) && !/^\x1b\[[IO]$/.test(s)) { sel = null; follow(); }
    return s;
  }
  stdin.emit = function (event, data, ...rest) {
    if (event !== 'data' || stopped || suspended) return emit.call(this, event, data, ...rest);
    let s = carry + String(data); carry = '';
    const cut = /\x1b\[<[\d;]*$/.exec(s); if (cut) { carry = cut[0]; s = s.slice(0, cut.index); }
    s = s.replace(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g, (all, b, x, y, k) => onMouse(Number(b), Number(x), Number(y), k === 'M', all));
    s = onKeys(s);
    if (!s) return true;
    return emit.call(this, 'data', s, ...rest);
  };

  // ——— lifecycle ———
  const onResize = () => { vt.resize(stdout.columns || vt.cols, stdout.rows || vt.rows); clampView(); sel = null; redraw(); };
  stdout.prependListener?.('resize', onResize);
  const enter = () => real('\x1b[?1049h\x1b[?25l\x1b[H\x1b[2J' + MOUSE_ON + (hover ? HOVER_ON : ''));
  const leave = () => real(MOUSE_OFF + '\x1b[?2026l\x1b[0m\x1b[?25h\x1b[?1049l');
  enter();

  // Everything in the conversation, as lines for the normal screen (trailing blank rows left out).
  function transcript() {
    const lines = [], first = vt.dropped, rows = [];
    if (vt.alt && vt.primary) { vt.altScreen(false, true); }
    let end = vt.screenTop + vt.rows - 1;
    while (end >= first && !(vt.row(end)?.ch.some(ch => ch !== ' ' && ch !== ''))) end--;
    for (let abs = first; abs <= end; abs++) rows.push(abs);
    for (const abs of rows) { const row = vt.row(abs); const cells = []; for (let x = 0; x < (row?.ch.length || 0) && x < vt.cols; x++) cells.push({ ch: row.ch[x], st: row.st[x], w: row.ch[x + 1] === '' ? 2 : 1 }); lines.push(draw(cells, vt.cols).replace(/\x1b\[\d+G/g, '').replace(/\x1b\[K$/, '')); }
    return lines;
  }
  function stop({ print = true } = {}) {
    if (stopped) return; stopped = true;
    stopEdge(); timers.clearTimeout(toastTimer);
    stdout.write = outWrite; stderr.write = errWrite; stdin.emit = emit;
    stdout.off?.('resize', onResize);
    leave();
    if (print) { const lines = transcript(); if (lines.length) real(lines.join('\n') + '\x1b[0m\n'); }
    current = null;
    process.off('exit', onExit);
  }
  const onExit = () => stop();
  process.on('exit', onExit);

  // Run a program that needs the real terminal (an editor, a login, `!` commands): back to the normal screen
  // while it runs, then full screen again.
  function around(fn) {
    if (stopped) return fn();
    suspended++;
    if (suspended === 1) { leave(); real('\x1b[0m\x1b[H\x1b[2J'); }
    const back = () => { suspended--; if (!suspended && !stopped) { enter(); hover = false; redraw(); } };
    let r;
    try { r = fn(); } catch (e) { back(); throw e; }
    if (r && typeof r.then === 'function') return r.finally(back);
    back(); return r;
  }

  current = { vt, stop, around, redraw, transcript, setWheelToApp: on => { wheelToApp = on; }, scrollBy, selection: () => sel, onMouse, onKeys, frame, active: () => !stopped };
  return current;
}

// Opens a URL in the browser and a file in the editor (code -g file:line when there is one, else $EDITOR is
// left alone and the system opener is used). Returns false when there is nothing to open.
function openTarget(target, cwd, env = process.env) {
  const cp = require('node:child_process'), fs = require('node:fs'), path = require('node:path');
  const spawn = (bin, args) => { try { const p = cp.spawn(bin, args, { stdio: 'ignore', detached: true }); p.on('error', () => {}); p.unref(); return true; } catch { return false; } };
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open';
  let file = null, line = '';
  if (typeof target === 'string') {
    if (!target.startsWith('file://')) return spawn(opener, [target]);
    const u = target.replace(/^file:\/\//, ''); const [p, frag] = u.split('#'); file = decodeURI(p); line = (frag || '').replace(/^L/, '');
  } else {
    const m = /^(.*?)(?::(\d+))?(?::\d+)?$/.exec(target.path); file = m[1].replace(/^~(?=\/)/, require('node:os').homedir()); line = m[2] || '';
    file = path.resolve(cwd, file);
  }
  if (!file || !fs.existsSync(file)) return false;
  const onPath = b => (env.PATH || '').split(path.delimiter).some(d => { try { return fs.statSync(path.join(d, b)).isFile(); } catch { return false; } });
  const inCursor = !!env.CURSOR_TRACE_ID || /cursor/i.test(env.VSCODE_GIT_ASKPASS_NODE || '');
  const code = (inCursor ? ['cursor', 'code'] : ['code', 'cursor', 'codium', 'windsurf']).find(onPath);
  if (code && !fs.statSync(file).isDirectory()) return spawn(code, ['-r', '-g', file + (line ? ':' + line : '')]);
  return spawn(opener, [file]);
}

// Run fn with the real terminal (see around); just runs it when full screen is off.
const around = fn => (current ? current.around(fn) : fn());
const active = () => !!current;

module.exports = { start, wanted, around, active, current: () => current, openTarget };
