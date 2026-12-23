'use strict';
// Motion and colour for the terminal app. What the terminal can show (true colour, 256 colours, images, a light
// background), colour mixing with a 256-colour fallback, easing, and the small effects the UI is built from.
// Every effect means something (who works, what changed, what it costs) and none of them waits on input.
// Motion is off with NO_COLOR, in CI, outside a terminal, or with the setting `motion: off` (`reduced` keeps colour
// and drops movement). Pure functions; the few that draw take the stream to draw on.

const CUBE = [0, 95, 135, 175, 215, 255];

// What this terminal can do. setting: the `motion` setting ('full' | 'reduced' | 'off'); theme: 'auto' | 'dark' | 'light'.
function caps({ env = process.env, stream = process.stderr, setting = 'full', theme = 'auto' } = {}) {
  const tty = !!stream?.isTTY, term = String(env.TERM || ''), prog = String(env.TERM_PROGRAM || '');
  const color = tty && !env.NO_COLOR && term !== 'dumb';
  const truecolor = color && (/^(truecolor|24bit)$/i.test(env.COLORTERM || '') || ['iTerm.app', 'WezTerm', 'ghostty', 'vscode', 'Hyper', 'Tabby', 'rio'].includes(prog)
    || !!env.WT_SESSION || /kitty|direct|alacritty|foot|ghostty/.test(term) || !!env.KONSOLE_VERSION || Number(env.VTE_VERSION) >= 3600);
  const want = String(env.DUALCODE_MOTION || setting || 'full').toLowerCase();
  const motion = !color || env.CI || want === 'off' ? 0 : want === 'reduced' ? 1 : 2;
  // Inline images: kitty's protocol (kitty, Ghostty) or iTerm2's (iTerm2, WezTerm). Not through tmux or screen.
  const images = !tty || env.TMUX || /^screen/.test(term) ? null
    : env.KITTY_WINDOW_ID || term === 'xterm-kitty' || prog === 'ghostty' ? 'kitty'
    : prog === 'iTerm.app' || prog === 'WezTerm' || env.LC_TERMINAL === 'iTerm2' ? 'iterm' : null;
  let light = theme === 'light';
  if (theme === 'auto' && env.COLORFGBG) { const bg = Number(String(env.COLORFGBG).split(';').pop()); light = bg === 7 || bg === 15; }
  // OSC 8 hyperlinks: terminals that open file:// links on click. VS Code's terminal already links path:line itself.
  const links = color && !env.DUALCODE_NO_LINKS && prog !== 'vscode' && (['iTerm.app', 'WezTerm', 'ghostty', 'rio'].includes(prog) || !!env.KITTY_WINDOW_ID || !!env.WT_SESSION || Number(env.VTE_VERSION) >= 5000 || !!env.KONSOLE_VERSION);
  return { color, truecolor, depth: truecolor ? 24 : color ? 8 : 0, motion, images, light, theme, links };
}

// ——— colour ———
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * clamp(t)));
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
function to256([r, g, b]) {
  const near = v => CUBE.reduce((best, x, i) => (Math.abs(x - v) < Math.abs(CUBE[best] - v) ? i : best), 0);
  const ci = 16 + 36 * near(r) + 6 * near(g) + near(b);
  const avg = (r + g + b) / 3, gi = clamp(Math.round((avg - 8) / 10), 0, 23), grey = 8 + gi * 10;
  const cd = (CUBE[near(r)] - r) ** 2 + (CUBE[near(g)] - g) ** 2 + (CUBE[near(b)] - b) ** 2;
  return (grey - r) ** 2 + (grey - g) ** 2 + (grey - b) ** 2 < cd ? 232 + gi : ci;
}
// The escape that sets a colour, in the best form the terminal takes. bg: background instead of foreground.
function code(cap, rgb, bg = false) {
  if (!cap?.color) return '';
  return '\x1b[' + (bg ? '48' : '38') + (cap.truecolor ? ';2;' + rgb.join(';') : ';5;' + to256(rgb)) + 'm';
}
const paint = (cap, rgb, s) => (cap?.color ? code(cap, rgb) + s + '\x1b[39m' : String(s));
const shade = (cap, rgb, s) => (cap?.color ? code(cap, rgb, true) + s + '\x1b[49m' : String(s));

// Each provider's own colour, so you see who did what without reading. The rest share DualCode's periwinkle.
const ACCENT = [135, 175, 255], GREEN = [94, 214, 140], AMBER = [242, 184, 75], RED = [240, 98, 98], WHITE = [250, 250, 255], GREY = [110, 112, 125];
const PROVIDER = {
  claude: [222, 128, 92], codex: [72, 199, 142], gemini: [96, 150, 255], antigravity: [168, 140, 255],
  qwen: [150, 120, 250], lmstudio: [150, 165, 190], ollama: [200, 200, 210]
};
const tintOf = cli => PROVIDER[cli] || ACCENT;

// ——— time ———
const ease = {
  out: t => 1 - (1 - clamp(t)) ** 3,
  back: t => { const s = 1.70158, x = clamp(t) - 1; return 1 + (s + 1) * x ** 3 + s * x ** 2; },
  inOut: t => 0.5 - Math.cos(Math.PI * clamp(t)) / 2
};
// 0..1..0 every period ms: the slow breath of an idle box.
const breath = (now, period = 3600) => 0.5 - Math.cos((2 * Math.PI * (now % period)) / period) / 2;

// ——— effects ———
// A light sweeping across text, with a soft cosine edge. base and hi are colours; now in ms.
function shimmer(cap, text, now, base = ACCENT, hi = WHITE, speed = 42) {
  const chars = [...String(text)];
  if (!cap?.color) return chars.join('');
  if (cap.motion < 2) return paint(cap, base, chars.join(''));
  const span = chars.length + 14, at = ((now / speed) % span) - 5;
  return chars.map((ch, i) => { const d = Math.abs(i - at); return d > 3 ? paint(cap, base, ch) : paint(cap, mix(base, hi, (1 + Math.cos((d / 3) * Math.PI)) / 2), ch); }).join('');
}
// Text tinted along a gradient of colours (left to right).
function gradient(cap, text, stops) {
  const chars = [...String(text)];
  if (!cap?.color) return chars.join('');
  return chars.map((ch, i) => {
    if (ch === ' ') return ch;
    const t = chars.length < 2 ? 0 : (i / (chars.length - 1)) * (stops.length - 1), k = Math.min(stops.length - 2, Math.floor(t));
    return paint(cap, stops.length === 1 ? stops[0] : mix(stops[k], stops[k + 1], t - k), ch);
  }).join('');
}
// A tiny activity graph: the last values (any scale) as ▁▂▃▄▅▆▇█, newest on the right.
const BARS = '▁▂▃▄▅▆▇█';
function sparkline(values, width = 8) {
  const v = values.slice(-width), max = Math.max(1, ...v);
  return ' '.repeat(Math.max(0, width - v.length)) + v.map(x => (x <= 0 ? '▁' : BARS[Math.min(7, Math.max(1, Math.round((x / max) * 7)))])).join('');
}
// The colour of a share of a limit: green, then amber, then red.
const level = pct => (pct < 60 ? mix(GREEN, AMBER, pct / 60) : mix(AMBER, RED, (pct - 60) / 35));
// A fuel gauge for how much of a plan is used: ▰▰▰▱▱ 62%.
// now: over 90% it blinks like a low-fuel light.
function gauge(cap, pct, width = 6, now = 0) {
  const p = clamp(pct / 100), full = Math.round(p * width), col = pct >= 90 && now && cap?.motion >= 2 && Math.floor(now / 420) % 2 ? mix(RED, [70, 30, 34], 0.6) : level(pct);
  if (!cap?.color) return '▰'.repeat(full) + '▱'.repeat(width - full) + ' ' + Math.round(pct) + '%';
  return paint(cap, col, '▰'.repeat(full)) + paint(cap, [70, 72, 84], '▱'.repeat(width - full)) + ' ' + paint(cap, col, Math.round(pct) + '%');
}
// A finished package's check: a spark, a bright check, then it settles to green. age in ms since it finished.
function pop(cap, age) {
  if (!cap?.color || cap.motion < 2 || age > 900) return paint(cap, GREEN, '✓');
  if (age < 90) return paint(cap, WHITE, '✦');
  if (age < 220) return '\x1b[1m' + paint(cap, WHITE, '✓') + '\x1b[22m';
  return '\x1b[1m' + paint(cap, mix(WHITE, GREEN, (age - 220) / 680), '✓') + '\x1b[22m';
}
// The left offset of a box that shakes "no": a quick damped wobble over ~320 ms, 0 when still.
function shakeAt(age) {
  if (age < 0 || age > 320) return 0;
  return Math.max(0, Math.round(3 * Math.sin((age / 320) * Math.PI * 4 + Math.PI / 2) * (1 - age / 320) + 1.5));
}

// A small seeded random, so an animation looks the same every time it is tested.
function rng(seed = 7) { let s = seed >>> 0 || 1; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

// Confetti: frames of a burst over `rows` lines, launched from the middle of the bottom line. colours: [rgb].
function confetti(cap, { rows = 6, cols = 60, colours = [ACCENT, GREEN], frames = 22, seed = 3 } = {}) {
  const r = rng(seed), glyphs = ['✦', '✧', '•', '∙', '⋆', '✶', '▪', '◆', '·'];
  const parts = Array.from({ length: Math.min(70, Math.max(18, Math.round(cols / 1.4))) }, () => {
    const a = Math.PI * (0.15 + 0.7 * r()), sp = 0.9 + 1.7 * r();
    return { x: cols / 2 + (r() - 0.5) * 6, y: rows - 0.5, vx: Math.cos(a) * sp * 2.4 * (r() < 0.5 ? -1 : 1), vy: -Math.sin(a) * sp * 1.15, g: glyphs[Math.floor(r() * glyphs.length)], col: colours[Math.floor(r() * colours.length)], life: 0.6 + 0.4 * r() };
  });
  const out = [];
  for (let f = 0; f < frames; f++) {
    const grid = Array.from({ length: rows }, () => Array(cols).fill(' '));
    const t = f / (frames - 1);
    for (const p of parts) {
      p.x += p.vx; p.y += p.vy; p.vy += 0.16; p.vx *= 0.96;
      const x = Math.round(p.x), y = Math.round(p.y);
      if (t > p.life || x < 0 || x >= cols || y < 0 || y >= rows) continue;
      const fade = clamp((p.life - t) / 0.35);
      grid[y][x] = paint(cap, mix([40, 42, 52], p.col, fade), t > p.life - 0.15 ? '·' : p.g);
    }
    out.push(grid.map(l => l.join('')));
  }
  return out;
}

// Plays frames of `rows` lines in place under the cursor, then wipes them and leaves the cursor where it started.
// Lines are drawn inside synchronized output so a frame never tears. Resolves when done.
const SYNC_ON = '\x1b[?2026h', SYNC_OFF = '\x1b[?2026l';
function play(stream, frames, { fps = 30, keep = false } = {}) {
  return new Promise(resolve => {
    if (!frames.length) return resolve();
    const n = frames[0].length;
    stream.write('\n'.repeat(n) + '\x1b[' + n + 'A\r\x1b[?25l');
    let i = 0;
    const step = () => {
      const f = frames[i++];
      stream.write(SYNC_ON + f.map(l => '\x1b[2K' + l).join('\n') + (n > 1 ? '\x1b[' + (n - 1) + 'A' : '') + '\r' + SYNC_OFF);
      if (i < frames.length) return setTimeout(step, 1000 / fps);
      if (!keep) stream.write('\x1b[J');
      else stream.write('\x1b[' + n + 'B\r');
      stream.write('\x1b[?25h');
      resolve();
    };
    step();
  });
}

// An image shown in the terminal, or '' when it cannot be. cells: width in columns.
function image(cap, bytes, { cells = 48, png = true } = {}) {
  if (!cap?.images || !bytes?.length) return '';
  const b64 = Buffer.from(bytes).toString('base64');
  if (cap.images === 'iterm') return '\x1b]1337;File=inline=1;width=' + cells + ';preserveAspectRatio=1:' + b64 + '\x07';
  if (!png) return '';
  const chunks = b64.match(/.{1,4096}/g) || [];
  return chunks.map((ch, i) => '\x1b_G' + (i === 0 ? 'f=100,a=T,c=' + cells + ',' : '') + 'm=' + (i < chunks.length - 1 ? 1 : 0) + ';' + ch + '\x1b\\').join('');
}

// Asks the terminal for its background colour (OSC 11). Resolves true for a light one, false for dark, null when it
// does not answer within `ms`. The terminal is put in raw mode for the moment it takes.
function askBackground(stdin, stdout, ms = 140) {
  return new Promise(resolve => {
    if (!stdin?.isTTY || typeof stdin.setRawMode !== 'function' || !stdout?.isTTY) return resolve(null);
    let buf = '', done = false;
    const end = v => { if (done) return; done = true; clearTimeout(t); stdin.off('data', on); stdin.setRawMode(false); stdin.pause(); resolve(v); };
    const on = d => {
      buf += String(d);
      const m = /\]11;rgba?:([0-9a-f]+)\/([0-9a-f]+)\/([0-9a-f]+)/i.exec(buf);
      if (m) { const [r, g, b] = [m[1], m[2], m[3]].map(h => parseInt(h, 16) / (16 ** h.length - 1)); end(0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5); }
    };
    const t = setTimeout(() => end(null), ms);
    stdin.setRawMode(true); stdin.resume(); stdin.on('data', on);
    stdout.write('\x1b]11;?\x1b\\');
  });
}

// One row of canvas cells ({ ch, col, bg, bold } or null) as a string, with the fewest colour escapes.
function row(cap, cells) {
  let out = '', cur = '';
  for (const c of cells) {
    const key = cap?.color && c && (c.col || c.bg) ? String(c.col || '') + '|' + String(c.bg || '') + (c.bold ? 'b' : '') : '';
    if (key !== cur) { out += (cur ? '\x1b[39;49;22m' : '') + (key ? (c.bold ? '\x1b[1m' : '') + (c.col ? code(cap, c.col) : '') + (c.bg ? code(cap, c.bg, true) : '') : ''); cur = key; }
    out += c ? c.ch : ' ';
  }
  return (out + (cur ? '\x1b[39;49;22m' : '')).replace(/\s+$/, '');
}
// Pixels to cells: two pixel rows share one text row through half blocks (▀ top in fg, bottom in bg).
// px: rows of rgb or null. Returns rows of cells (null where both pixels are empty).
function pixels(px) {
  const out = [];
  for (let y = 0; y < px.length; y += 2) {
    const a = px[y] || [], b = px[y + 1] || [], n = Math.max(a.length, b.length), r = [];
    for (let x = 0; x < n; x++) {
      const t = a[x] || null, u = b[x] || null;
      r.push(t && u ? (t.join() === u.join() ? { ch: '█', col: t } : { ch: '▀', col: t, bg: u }) : t ? { ch: '▀', col: t } : u ? { ch: '▄', col: u } : null);
    }
    out.push(r);
  }
  return out;
}
module.exports = { row, pixels, caps, code, paint, shade, mix, hex, to256, tintOf, PROVIDER, ACCENT, GREEN, AMBER, RED, WHITE, GREY, ease, breath, shimmer, gradient, sparkline, gauge, level, pop, shakeAt, confetti, play, image, askBackground, rng, SYNC_ON, SYNC_OFF, clamp };
