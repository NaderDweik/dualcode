'use strict';
// Secret Easter eggs: the Konami code, replies to a few special messages (a "wtf", a sudo, a Friday deploy, a thank
// you, 42), and the short animations that go with them. Each animation is a list of frames for fx.play(): every
// frame has the same number of lines and fits the width it was made for. Without colour or motion it is one still frame.

const fx = require('./fx');

// ——— the Konami code: ↑ ↑ ↓ ↓ ← → ← → b a ———
const KONAMI = ['up', 'up', 'down', 'down', 'left', 'right', 'left', 'right', 'b', 'a'];
const ARROW = { A: 'up', B: 'down', C: 'right', D: 'left' };
// Keys in a chunk of raw terminal input, in order. Arrows come as ESC [ A or ESC O A.
function keys(data) {
  const out = [];
  for (const m of String(data).matchAll(/\x1b(?:\[|O)([ABCD])|\x1b\[[0-9;?]*[A-Za-z~]|\x1b.|([\s\S])/g)) {
    if (m[1]) out.push(ARROW[m[1]]);
    else if (m[2] !== undefined) out.push(m[2].toLowerCase());
    else out.push('esc');
  }
  return out;
}
// feed(data) is true on the chunk that completes the code. Chunks may hold several keys or split them anywhere.
function konami() {
  let recent = [], held = '';
  return {
    feed(data) {
      let s = held + String(data);
      held = '';
      // A chunk that ends inside an arrow sequence waits for the rest.
      const tailAt = s.search(/\x1b(?:[\[O])?$/);
      if (tailAt >= 0) { held = s.slice(tailAt); s = s.slice(0, tailAt); }
      let hit = false;
      for (const k of keys(s)) {
        recent.push(k);
        if (recent.length > KONAMI.length) recent.shift();
        if (recent.length === KONAMI.length && recent.every((x, i) => x === KONAMI[i])) { hit = true; recent = []; }
      }
      return hit;
    }
  };
}

// ——— special messages ———
// What to do with a message before it is sent: null for nothing, else { kind, lines, run, text? }.
// run: whether the message still goes on; text: what goes on instead of the message.
function react(text, date = new Date()) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (/^42[.!?]*$/.test(t) || /^what('?s| is) the meaning of life\??$/i.test(t)) return { kind: '42', run: false, lines: ['…the answer. but what was the question?'] };
  if (/^(thank you|thank u|thanks|thx|ty|tysm|thank you so much|thanks a lot|thanks so much)[\s!.♥❤️]*$/iu.test(t)) return { kind: 'thanks', run: false, lines: ['♥ the team appreciates you too.'] };
  const sudo = /^sudo\s+([\s\S]+)$/i.exec(t);
  if (sudo) return { kind: 'sudo', run: true, text: sudo[1].trim(), lines: ['nice try. no root here, running it anyway.'] };
  if (date.getDay() === 5 && date.getHours() >= 16 && /\b(deploy|ship|push|release|merge|prod|production)\b/i.test(t)) return { kind: 'friday', run: true, lines: ['deploying on a Friday after 4? brave. the team will be extra careful.'] };
  const letters = t.replace(/[^a-z]/gi, ''), caps = letters.replace(/[^A-Z]/g, '').length;
  if (/\b(wtf|wth|ffs)\b/i.test(t) || (letters.length >= 8 && caps / letters.length > 0.8) || /[!?]{3,}/.test(t)) return { kind: 'calm', run: true, lines: ["deep breath. the team's on it."] };
  return null;
}

// True when a finished task took 7:07 (to half a second) or read a token count ending in 777.
const jackpot = ({ ms, tokens } = {}) => (Number.isFinite(ms) && Math.abs(ms - 427000) <= 500) || (Number.isFinite(tokens?.read) && tokens.read % 1000 === 777);

// ——— drawing ———
function grid(cols, h) {
  const W = Math.max(10, cols - 1), g = Array.from({ length: h }, () => Array(W).fill(null));
  const cv = {
    W, h,
    put(x, y, ch, col, bold, bg) { x = Math.round(x); y = Math.round(y); if (x >= 0 && x < W && y >= 0 && y < h) g[y][x] = { ch, col, bold, bg }; },
    text(x, y, s, col, bold) { [...String(s)].forEach((ch, i) => { if (ch !== ' ') cv.put(x + i, y, ch, typeof col === 'function' ? col(i) : col, bold); }); },
    sprite(x, y, rows, col, bold) { rows.forEach((r, k) => cv.text(x, y + k, r, col, bold)); },
    lines(cap) { return g.map(row => fx.row(cap, row)); }
  };
  return cv;
}
// Frames from draw(cv, t, k) for `count` frames at 30 fps; one still frame (at `still`) without colour or motion.
function frames(cap, cols, h, count, draw, still = count - 1) {
  const moving = cap?.color && cap.motion >= 2;
  const one = k => { const cv = grid(cols, h); draw(cv, k / 30, k); return cv.lines(cap); };
  if (!moving) return [one(still)];
  return Array.from({ length: count }, (_, k) => one(k));
}
const hs = (i, k = 0) => { const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x); };
const DIM = [44, 46, 58], GOLD = [250, 210, 110], PINK = [255, 120, 160], WHITE = fx.WHITE, ACCENT = fx.ACCENT;

// A circle that breathes in and out once (3 s), with the words to follow.
function calmFrames(cap, cols = 80) {
  return frames(cap, cols, 5, 126, (cv, t) => {
    // In for 1.5 s, out for 1.5 s, then in again and hold, so it ends calm and full.
    const k = fx.ease.inOut(t < 1.5 ? t / 1.5 : t < 3 ? 1 - (t - 1.5) / 1.5 : Math.min(1, (t - 3) / 1.2)), r = 0.5 + 1.9 * k, cx = 9, cy = 2;
    for (let y = 0; y < 5; y++) for (let x = 0; x < 19; x++) {
      const d = Math.hypot((x - cx) / 2, y - cy);
      if (Math.abs(d - r) < 0.45) cv.put(x, y, '●', fx.mix(ACCENT, [190, 150, 255], k));
      else if (d < r - 0.45) cv.put(x, y, '·', fx.mix(DIM, ACCENT, 0.35 + 0.4 * k));
    }
    cv.text(22, 1, t < 1.5 ? 'breathe in…' : t < 3 ? 'breathe out…' : 'better.', fx.mix([150, 160, 190], WHITE, k), true);
    cv.text(22, 3, "the team's on it.", [150, 160, 190]);
  }, 125);
}

// Hearts float up from the team.
function heartsFrames(cap, cols = 80) {
  return frames(cap, cols, 4, 36, (cv, t) => {
    const n = Math.max(6, Math.round(cv.W / 6));
    for (let i = 0; i < n; i++) {
      const start = hs(i, 1) * 0.5, age = t - start;
      if (age < 0) continue;
      const y = 3.5 - age * (2.5 + hs(i, 2) * 2), x = hs(i, 3) * (cv.W - 2) + Math.sin(age * 5 + i) * 1.2;
      if (y < -0.5) continue;
      cv.put(x, y, hs(i, 4) > 0.5 ? '♥' : '♡', fx.mix(DIM, hs(i, 5) > 0.5 ? PINK : [255, 80, 110], Math.min(1, y / 2 + 0.4)), true);
    }
    if (t > 0.5) cv.text(2, 3, '♥ the team appreciates you too.', fx.mix(DIM, PINK, Math.min(1, (t - 0.5) * 2)), true);
  }, 35);
}

// A rubber duck waddles in, listens to what you said, then quacks.
const DUCK = [['   __', ' <(o )___', '  ( ._> /', '   `---´'], ['   __', ' <(o )___', '  ( ._> /', '   `~--´']];
function duckFrames(cap, cols = 80, said = '') {
  const words = String(said || '').replace(/\s+/g, ' ').trim();
  return frames(cap, cols, 4, 66, (cv, t, k) => {
    const x = t < 0.8 ? Math.round(-10 + (t / 0.8) * 13) : 3, sprite = t < 0.8 ? DUCK[Math.floor(k / 4) % 2] : DUCK[0];
    cv.sprite(x, 0, sprite, [255, 214, 70], true);
    if (x >= 0) cv.put(x + 3, 1, '>', [255, 150, 40], true);
    const room = cv.W - 16;
    if (t >= 0.8 && t < 1.6 && room > 6) {
      const heard = words ? '“' + ([...words].length > room - 2 ? [...words].slice(0, room - 3).join('') + '…' : words) + '”' : '…';
      cv.text(14, 1, [...heard].slice(0, Math.max(1, Math.floor((t - 0.8) * 60))).join(''), [150, 160, 190]);
    }
    if (t >= 1.6) cv.text(14, 1, 'quack.', fx.mix(GOLD, WHITE, Math.max(0, 1 - (t - 1.6) * 3)), true);
    if (t >= 1.6 && room > 30) cv.text(14, 2, 'you probably already know the answer.', [130, 136, 160]);
  });
}

// A cup of coffee with curling steam, brewing focus.
function coffeeFrames(cap, cols = 80) {
  return frames(cap, cols, 6, 90, (cv, t) => {
    for (let s = 0; s < 3; s++) for (let y = 0; y < 3; y++) {
      const sway = Math.sin(t * 3 + y * 1.2 + s * 2), x = 4 + s * 2 + Math.round(sway * 0.7);
      const fade = 0.25 + 0.6 * ((y + ((t * 2 + s) % 1)) / 3);
      cv.put(x, y, sway > 0 ? '(' : ')', fx.mix([200, 200, 210], DIM, fade));
    }
    cv.text(2, 3, '|▓▓▓▓▓▓|]', [190, 170, 150]);
    cv.text(3, 3, '▓▓▓▓▓▓', [130, 80, 45]);
    cv.text(2, 4, '\\      /', [190, 170, 150]);
    cv.text(3, 5, '`----´', [190, 170, 150]);
    const pct = Math.min(100, Math.round((t / 2.8) * 100));
    cv.text(15, 3, 'brewing focus' + '.'.repeat(1 + (Math.floor(t * 3) % 3)), [210, 180, 140], true);
    cv.text(15, 4, 'focus ' + pct + '%', fx.mix([150, 160, 190], [94, 214, 140], pct / 100));
  });
}

// A three-reel slot machine that lands on 7 7 7 and flashes.
const REEL = ['7', '♦', '★', '♣', '♥', '◆', '$'];
function slotFrames(cap, cols = 80) {
  return frames(cap, cols, 4, 64, (cv, t, k) => {
    const stopped = j => k >= 20 + j * 10, done = k >= 40, flash = done && Math.floor(k / 3) % 2;
    const frame = done ? (flash ? GOLD : WHITE) : [150, 160, 190];
    cv.text(2, 0, '╭───┬───┬───╮', frame);
    cv.text(2, 1, '│   │   │   │', frame);
    cv.text(2, 2, '╰───┴───┴───╯', frame);
    for (let j = 0; j < 3; j++) cv.put(4 + j * 4, 1, stopped(j) ? '7' : REEL[(k + j * 3) % REEL.length], stopped(j) ? [255, 80, 90] : [200, 200, 220], true);
    cv.text(17, 1, done ? 'JACKPOT · 7 7 7' : 'spinning…', done ? (flash ? GOLD : [255, 120, 150]) : [150, 160, 190], true);
    if (done) for (let i = 0; i < 8; i++) cv.put(17 + hs(i, k % 5) * 20, hs(i, 9) > 0.5 ? 0 : 2, '✦', fx.mix(DIM, GOLD, hs(i, 2)));
    cv.text(2, 3, 'lucky run.', [130, 136, 160]);
  });
}

// The answer, typed out.
function answerFrames(cap, cols = 80) {
  const text = '…the answer. but what was the question?';
  return frames(cap, cols, 1, 60, (cv, t, k) => {
    const shown = [...text].slice(0, Math.min(text.length, k + 1));
    shown.forEach((ch, i) => cv.put(2 + i, 0, ch, fx.mix(ACCENT, [190, 150, 255], i / text.length), i === shown.length - 1 && shown.length < text.length));
    if (shown.length < text.length && Math.floor(k / 3) % 2) cv.put(2 + shown.length, 0, '▌', ACCENT);
  });
}

// Level up: a bar fills to the brim and bursts, then the new level (and rank) lands with a pop.
function levelUpFrames(cap, cols = 80, { level = 2, rank = '', rankUp = false } = {}) {
  return frames(cap, cols, 3, 44, (cv, t) => {
    const W = Math.min(34, cv.W - 30), fill = fx.ease.out(Math.min(1, t / 0.7));
    for (let i = 0; i < W; i++) cv.put(2 + i, 1, i < Math.round(fill * W) ? '█' : '░', i < Math.round(fill * W) ? fx.mix([140, 110, 255], GOLD, i / W) : DIM);
    if (t > 0.7) {
      const a = t - 0.7, pop = fx.ease.back(Math.min(1, a / 0.35));
      for (let i = 0; i < 10; i++) { const r = a * 14 * (0.5 + hs(i, 1)); if (a < 0.9) cv.put(2 + W + Math.cos(i * 0.63) * r, 1 + Math.sin(i * 0.63) * r * 0.4, '✦', fx.mix(GOLD, DIM, a / 0.9)); }
      const msg = 'LEVEL UP · ' + level + (rankUp && rank ? ' · new rank: ' + rank : '');
      [...msg].slice(0, Math.ceil(pop * msg.length)).forEach((ch, i) => cv.put(W + 5 + i, 1, ch, fx.mix(WHITE, GOLD, Math.min(1, a * 2)), true));
    }
  });
}
// A new badge: a medal spins in (◐ ◓ ◑ ◒) and settles, with its name and how you got it.
function badgeFrames(cap, cols = 80, [, name, how] = []) {
  return frames(cap, cols, 1, 26, (cv, t, k) => {
    const settled = t > 0.5;
    cv.put(2, 0, settled ? '✪' : '◐◓◑◒'[k % 4], settled ? GOLD : fx.mix(DIM, GOLD, t * 2), true);
    const msg = 'Badge unlocked · ' + name;
    [...msg].slice(0, Math.max(0, Math.ceil((t - 0.15) * 70))).forEach((ch, i) => cv.put(4 + i, 0, ch, i < 15 ? [150, 160, 190] : fx.mix(GOLD, WHITE, settled ? 0.2 : 0.6), i >= 15));
    if (settled && cv.W > msg.length + 10) cv.text(6 + msg.length, 0, '— ' + how, fx.mix(DIM, [130, 136, 160], Math.min(1, (t - 0.5) * 4)));
  });
}
// God mode: the line goes full rainbow.
function godFrames(cap, cols = 80) {
  const msg = '↑ ↑ ↓ ↓ ← → ← → B A   ·   GOD MODE UNLOCKED   ·   the team now works 0% harder but looks 100% cooler';
  return frames(cap, cols, 1, 60, (cv, t) => {
    [...msg].slice(0, cv.W - 4).forEach((ch, i) => { const h = ((i / 40 - t * 0.8) % 1 + 1) % 1, kk = n => Math.round(255 * (0.5 + 0.5 * Math.cos(2 * Math.PI * (h + n)))); if (i < t * 90) cv.put(2 + i, 0, ch, [kk(0), kk(2 / 3), kk(1 / 3)], true); });
  });
}

// Aura after a task: the number counts up with ease-out, a ring of light pulses out, and a new aura rank lands with sparks.
function auraFrames(cap, cols = 80, { gained = 100, total = 0, name = 'NPC', rankUp = false, color = null } = {}) {
  const prog = require('./progress');
  return frames(cap, cols, rankUp ? 3 : 1, rankUp ? 48 : 30, (cv, t) => {
    const y = rankUp ? 1 : 0, col = color || prog.auraColor(total, t * 2), n = Math.round(gained * fx.ease.out(Math.min(1, t / 0.55)));
    const ring = '·∘○◎◉', k = Math.min(ring.length - 1, Math.floor(fx.ease.out(Math.min(1, t / 0.5)) * ring.length));
    cv.put(2, y, ring[k], fx.mix(DIM, col, Math.min(1, t * 2.5)), true);
    const num = (gained < 0 ? '−' : '+') + Math.abs(n) + ' aura';
    cv.text(4, y, num, fx.mix(WHITE, col, 0.35), true);
    if (t > 0.45) cv.text(5 + num.length, y, '· ' + name + ' · ' + total.toLocaleString('en-US'), fx.mix(DIM, [150, 156, 176], Math.min(1, (t - 0.45) * 4)));
    if (rankUp && t > 0.55) {
      const a = t - 0.55, pop = fx.ease.back(Math.min(1, a / 0.3)), msg = 'AURA RANK UP → ' + name, x0 = 4;
      for (let i = 0; i < 12; i++) { const r = a * 16 * (0.5 + hs(i, 3)); if (a < 0.8) cv.put(2 + Math.cos(i * 0.52) * r * 1.6, 1 + Math.sin(i * 0.52) * r * 0.4, '✦', fx.mix(col, DIM, a / 0.8)); }
      [...msg].slice(0, Math.ceil(pop * msg.length)).forEach((ch, i) => cv.put(x0 + i, 2, ch, fx.mix(WHITE, col, Math.min(1, a * 2.5)), true));
    }
  });
}
// Plays frames on ctx.stdout and keeps the last one; outside a terminal it prints the still frame.
// Keys typed meanwhile are not echoed (they would break the frames); they wait for the input box.
async function show(ctx, list) {
  if (!ctx.stdout?.isTTY || list.length < 2) { ctx.print ? ctx.print(list[list.length - 1]) : ctx.stdout?.write(list[list.length - 1].join('\n') + '\n'); return; }
  const stdin = ctx.stdin || process.stdin, raw = stdin.isTTY && !stdin.isRaw && stdin.setRawMode;
  if (raw) stdin.setRawMode(true);
  try { await fx.play(ctx.stdout, list, { fps: 30, keep: true }); } finally { if (raw) stdin.setRawMode(false); }
  const last = list[list.length - 1];
  ctx.print?.remember?.(() => last); // so a repaint (resize, ctrl+l) keeps it
}
const width = ctx => (typeof ctx.cols === 'function' ? ctx.cols() : ctx.stdout?.columns || 80);
const rubberduck = (ctx, said = '') => show(ctx, duckFrames(ctx.c?.fx, width(ctx), said));
const coffee = ctx => show(ctx, coffeeFrames(ctx.c?.fx, width(ctx)));

module.exports = { auraFrames, levelUpFrames, badgeFrames, godFrames, frames, grid, konami, keys, react, jackpot, calmFrames, heartsFrames, duckFrames, coffeeFrames, slotFrames, answerFrames, rubberduck, coffee, show, KONAMI };
