'use strict';
// Vibes: the living strip above the input box. On a normal day it follows the clock (birds at dawn, clouds by day, a
// sunset, then the night sky with the real moon phase and shooting stars, and a cat that walks along the box). On a
// holiday it becomes that holiday, with a greeting: Christmas snow and a sleigh, Eid lanterns, Día de Muertos papel
// picado, Diwali lamps, Hanukkah candles lit night by night, and more. Lunar dates come from the calendars built into
// Intl (Islamic, Hebrew, Chinese, Persian), so they move with the years by themselves.
// Every frame is a pure function of the time, so nothing is stored and a frame can be tested.

const fx = require('./fx');
const petMod = require('./pet');
const HEIGHT = 3;

// ——— the calendar ———
const pad2 = n => String(n).padStart(2, '0');
const md = d => pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
function cal(d, kind, fields = ['month', 'day']) {
  try {
    const parts = new Intl.DateTimeFormat('en-u-ca-' + kind, { year: 'numeric', month: kind === 'hebrew' ? 'long' : 'numeric', day: 'numeric' }).formatToParts(d);
    const get = t => parts.find(p => p.type === t)?.value;
    return { month: kind === 'hebrew' ? get('month') : Number(get('month')), day: Number(get('day')), year: Number(get('year') || get('relatedYear')), related: Number(get('relatedYear')) };
  } catch { return null; }
}
// Western Easter (anonymous Gregorian computus) and Orthodox Easter (Julian computus, +13 days for 1900–2099).
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(y, month - 1, day);
}
function orthodoxEaster(y) {
  const a = y % 4, b = y % 7, c = y % 19, d = (19 * c + 15) % 30, e = (2 * a + 4 * b - d + 34) % 7;
  const month = Math.floor((d + e + 114) / 31), day = ((d + e + 114) % 31) + 1;
  return addDays(new Date(y, month - 1, day), 13);
}
const thanksgiving = y => { const first = new Date(y, 10, 1), off = (4 - first.getDay() + 7) % 7; return new Date(y, 10, 1 + off + 21); };
// Hindu festivals follow a lunisolar calendar Intl does not have: a table, and nothing shown past it.
const DIWALI = { 2025: '10-20', 2026: '11-08', 2027: '10-29', 2028: '10-17', 2029: '11-05', 2030: '10-26', 2031: '11-14', 2032: '11-02' };
const HOLI = { 2026: '03-04', 2027: '03-22', 2028: '03-11' };
const ZODIAC = ['Rat', 'Ox', 'Tiger', 'Rabbit', 'Dragon', 'Snake', 'Horse', 'Goat', 'Monkey', 'Rooster', 'Dog', 'Pig'];
const near = (d, target, before = 0, after = 0) => { for (let k = -after; k <= before; k++) if (same(addDays(d, k), target)) return true; return false; };

// The holiday on this date, or null: { id, detail } (detail: the Hanukkah night, the zodiac animal, the year…).
function holiday(d = new Date(), { birthday } = {}) {
  const m = md(d), y = d.getFullYear(), dayOfYear = Math.round((new Date(y, d.getMonth(), d.getDate()) - new Date(y, 0, 0)) / 864e5);
  if (birthday && m === birthday) return { id: 'birthday' };
  if (m === '12-21' && y > 2026) return { id: 'dcbday', detail: y - 2026 };
  const isl = cal(d, 'islamic-umalqura');
  if (isl?.month === 10 && isl.day <= 3) return { id: 'eid' };
  if (isl?.month === 12 && isl.day >= 9 && isl.day <= 13) return { id: 'adha' };
  if (isl?.month === 1 && isl.day <= 2) return { id: 'hijri', detail: isl.year };
  if (m === '12-31' || m === '01-01') return { id: 'newyear', detail: m === '12-31' ? y + 1 : y };
  if (m >= '12-18' && m <= '12-26') return { id: 'christmas' };
  for (let k = 0; k < 8; k++) { const h = cal(addDays(d, -k), 'hebrew'); if (h?.month === 'Kislev' && h.day === 25) return { id: 'hanukkah', detail: k + 1 }; }
  const ch = cal(d, 'chinese');
  if (ch?.month === 1 && ch.day <= 7) return { id: 'lunar', detail: ZODIAC[(((ch.related || y) - 4) % 12 + 12) % 12] };
  const fa = cal(d, 'persian');
  if (fa?.month === 1 && fa.day <= 4) return { id: 'nowruz' };
  if (near(d, easter(y), 1, 1)) return { id: 'easter' };
  if (near(d, orthodoxEaster(y), 1, 1)) return { id: 'easter' };
  if (DIWALI[y] && near(d, new Date(y + '-' + DIWALI[y] + 'T12:00'), 1, 1)) return { id: 'diwali' };
  if (HOLI[y] && near(d, new Date(y + '-' + HOLI[y] + 'T12:00'), 0, 1)) return { id: 'holi' };
  if (isl?.month === 9) return { id: 'ramadan' };
  if (near(d, thanksgiving(y), 0, 1)) return { id: 'thanksgiving' };
  const fixed = { '02-14': 'valentine', '03-14': 'pi', '03-17': 'stpatrick', '04-22': 'earth', '05-05': 'cinco', '07-04': 'july4', '09-15': 'mexico', '09-16': 'mexico', '10-29': 'halloween', '10-30': 'halloween', '10-31': 'halloween', '11-01': 'muertos', '11-02': 'muertos' };
  if (fixed[m]) return { id: fixed[m] };
  if (dayOfYear === 256) return { id: 'programmers' };
  return null;
}
// The time of day's scene.
const sky = (d = new Date()) => { const h = d.getHours(); return h >= 5 && h < 11 ? 'dawn' : h >= 11 && h < 17 ? 'day' : h >= 17 && h < 20 ? 'dusk' : 'night'; };
// The moon tonight: 0 new … 0.5 full … 1 new (from a known new moon, 6 Jan 2000 18:14 UTC).
const moonAge = d => { const days = (d.getTime() - Date.UTC(2000, 0, 6, 18, 14)) / 864e5; return (((days % 29.530588853) + 29.530588853) % 29.530588853) / 29.530588853; };
const MOON = ['●', '◗', '◑', '◐', '○', '◒', '◑', '◖'];
const MOON_NAME = ['new moon', 'waxing crescent', 'first quarter', 'waxing gibbous', 'full moon', 'waning gibbous', 'last quarter', 'waning crescent'];
const moonIndex = d => Math.round(moonAge(d) * 8) % 8;

// The scene to show: the `vibe` setting ('auto', 'off' or a scene id) and the date. { id, detail } or null for off.
function pick(setting = 'auto', d = new Date(), opts = {}) {
  if (setting === 'off') return null;
  if (setting && setting !== 'auto' && SCENES[setting]) return { id: setting, detail: setting === 'hanukkah' ? 8 : setting === 'lunar' ? ZODIAC[(((cal(d, 'chinese')?.related || d.getFullYear()) - 4) % 12 + 12) % 12] : setting === 'newyear' ? d.getFullYear() + 1 : setting === 'dcbday' ? Math.max(1, d.getFullYear() - 2026) : null, forced: true };
  return holiday(d, opts) || { id: sky(d) };
}

// ——— drawing ———
const hs = (i, k = 0) => { const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x); };
const wrapX = (x, W) => ((x % W) + W) % W;
function canvas(W, h = HEIGHT) {
  const g = Array.from({ length: h }, () => Array(W).fill(null));
  const cv = {
    W, h, g,
    put(x, y, ch, col, bold, bg) { x = Math.round(x); y = Math.round(y); if (x >= 0 && x < W && y >= 0 && y < h) g[y][x] = { ch, col, bold, bg }; },
    text(x, y, s, col, bold) { [...s].forEach((ch, i) => { if (ch !== ' ' || col === 'clear') cv.put(x + i, y, ch === ' ' ? ' ' : ch, typeof col === 'function' ? col(i) : col, bold); }); },
    clear(x, y, n) { for (let i = 0; i < n; i++) if (x + i >= 0 && x + i < W && y >= 0 && y < h) g[y][x + i] = null; },
    sprite(x, y, rows, col, bold) { rows.forEach((r, k) => [...r].forEach((ch, i) => { if (ch !== ' ') cv.put(x + i, y + k, ch, col, bold); })); }
  };
  return cv;
}
function lines(cv, cap) { return cv.g.map(row => fx.row(cap, row)); }
const DIM = [44, 46, 58];
const depth = (col, k) => fx.mix(DIM, col, 0.35 + 0.65 * k);

// Things that fall (snow, petals, leaves) or rise (hearts). speed in rows per second.
function fall(cv, t, { n, glyphs, colors, speed = [0.5, 1.2], sway = 1.5, wind = 0, up = false, big = null }) {
  for (let i = 0; i < n; i++) {
    const k = hs(i, 6), sp = speed[0] + (speed[1] - speed[0]) * k, span = cv.h + 1;
    const ph = (t * sp / span + hs(i, 2)) % 1, y = up ? cv.h - ph * span : ph * span - 0.5;
    const x = wrapX(hs(i, 3) * cv.W + wind * t * (0.5 + k) + Math.sin(t * (0.6 + hs(i, 7)) + i) * sway, cv.W);
    const g = big && k > 0.75 ? big : glyphs[Math.floor(hs(i, 4) * glyphs.length)];
    cv.put(x, y, g, depth(colors[Math.floor(hs(i, 5) * colors.length)], k));
  }
}
function stars(cv, t, { n, colors = [[235, 235, 255]], glyphs = ['·', '·', '⋆', '✦', '+'], rows = cv.h }) {
  for (let i = 0; i < n; i++) {
    const tw = Math.max(0, Math.sin(t * (0.7 + hs(i, 1) * 1.6) + hs(i, 2) * 6.3));
    if (tw < 0.15) continue;
    cv.put(hs(i, 3) * cv.W, hs(i, 4) * rows, tw > 0.85 ? glyphs[3 + (i % 2)] : glyphs[Math.floor(hs(i, 5) * 3)], fx.mix(DIM, colors[i % colors.length], tw));
  }
}
function shootingStar(cv, t, every = 9) {
  const k = Math.floor(t / every), age = t - k * every - hs(k, 1) * 3;
  if (age < 0 || age > 1.2) return;
  const x0 = cv.W * (0.55 + 0.4 * hs(k, 2)), x = x0 - age * cv.W * 0.45, y = age * 1.6;
  for (let j = 0; j < 9; j++) cv.put(x + j * 1.5, y - j * 0.12, j === 0 ? '✦' : '━', fx.mix([255, 255, 255], DIM, j / 9 + age * 0.3));
}
function fireworks(cv, t, { every = 1.4, colors, ring = 14 }) {
  const k = Math.floor(t / every);
  for (const b of [k - 1, k]) {
    const t0 = b * every + hs(b, 1) * 0.5, age = t - t0;
    if (age < 0 || age > 1.7) continue;
    const cx = 4 + hs(b, 2) * (cv.W - 8), cy = 0.4 + hs(b, 3) * 0.8, col = colors[Math.floor(hs(b, 4) * colors.length)];
    if (age < 0.35) { cv.put(cx, cv.h - (age / 0.35) * (cv.h - cy), '╵', [255, 220, 160]); continue; }
    const r = (age - 0.35) * 6.5, fade = 1 - (age - 0.35) / 1.35;
    for (let j = 0; j < ring; j++) {
      const a = (j / ring) * Math.PI * 2;
      cv.put(cx + Math.cos(a) * r * 2.1, cy + Math.sin(a) * r * 0.5, fade > 0.55 ? '✦' : fade > 0.25 ? '•' : '·', fx.mix(DIM, fx.mix(col, [255, 255, 255], fade * 0.4), fade));
    }
    if (age < 0.6) cv.put(cx, cy, '✺', [255, 250, 230]);
  }
}
// A garland: a dim wire with bulbs that chase in turn.
function garland(cv, t, y, colors, step = 4) {
  for (let x = 0; x < cv.W; x++) {
    if (x % step) { cv.put(x, y, '╌', [52, 78, 58]); continue; }
    const j = x / step, on = (j + Math.floor(t * 2.5)) % colors.length, glow = 0.55 + 0.45 * Math.sin(t * 5 + j);
    cv.put(x, y, '●', fx.mix(DIM, colors[on], glow), glow > 0.8);
  }
}
// Papel picado: a string of cut-paper flags that flutter.
function picado(cv, t, colors, y = 0) {
  for (let x = 0; x < cv.W; x++) {
    if (x % 3 === 2) { cv.put(x, y, '─', [90, 90, 100]); continue; }
    const j = Math.floor(x / 3), flutter = Math.sin(t * 3 + j * 0.9) > 0.6;
    cv.put(x, y, flutter ? '▾' : '▼', colors[j % colors.length]);
  }
}
// Hanging lanterns that glow and flicker. glyph: the lantern; tassel under it.
function lanterns(cv, t, { colors, every = 14, glyph = '◆', from = 3 }) {
  for (let x = from, j = 0; x < cv.W - 2; x += every, j++) {
    const flick = 0.7 + 0.3 * Math.sin(t * 7 + j * 2.1) * Math.sin(t * 3.3 + j);
    cv.put(x, 0, '┆', [110, 96, 70]);
    cv.put(x, 1, glyph, fx.mix(DIM, colors[j % colors.length], flick), true);
    cv.put(x, 2, '╵', fx.mix(DIM, [230, 190, 90], flick * 0.8));
  }
}
// A sprite that walks across: frames alternate, it moves at `speed` columns a second over a lap of `lap` seconds.
function walker(cv, t, frames, { y, speed = 4, col, lap = 0, dir = 1 }) {
  const width = Math.max(...frames.map(f => Math.max(...f.map(r => [...r].length))));
  const total = cv.W + width * 2, L = lap || total / speed, ph = (t % L) / L;
  const x = dir > 0 ? ph * total - width : cv.W + width - ph * total;
  cv.sprite(x, y, frames[Math.floor(t * 4) % frames.length], col);
}

// The cat's name for a project: the same name every time for the same folder.
const CAT_NAMES = ['Mochi', 'Pixel', 'Byte', 'Nugget', 'Biscuit', 'Ziggy', 'Tofu', 'Noodle', 'Miso', 'Luna', 'Kernel', 'Bug'];
const catName = key => { let h = 7; for (const ch of String(key)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return CAT_NAMES[h % CAT_NAMES.length]; };

// Weather over the sky scenes (opt-in): rain, snow, storm or fog.
function weather(cv, t, kind) {
  if (kind === 'fog') { for (let y = 0; y < cv.h; y++) for (let x = 0; x < cv.W; x++) if (hs(x, y + Math.floor(t * 2)) > 0.86) cv.put(x, y, '░', fx.mix(DIM, [170, 175, 190], 0.35)); return; }
  if (kind === 'snow') return fall(cv, t, { n: Math.round(cv.W / 6), glyphs: ['·', '*', '❄'], colors: [[230, 235, 255], [190, 200, 230]], speed: [0.6, 1.2], sway: 1 });
  fall(cv, t, { n: Math.round(cv.W / (kind === 'storm' ? 3 : 5)), glyphs: ['╱', '/', '\''], colors: [[110, 150, 220], [140, 170, 230]], speed: [3, 5], sway: 0 });
  if (kind === 'storm' && (t % 7) < 0.15) for (let x = 0; x < cv.W; x++) if (hs(x, 3) > 0.7) cv.put(x, 0, '▔', [250, 250, 200]);
}

const P = {
  christmas: [[230, 70, 70], [80, 200, 120], [250, 210, 110], [120, 170, 255]],
  eid: [[240, 200, 100], [70, 200, 150], [255, 240, 200]],
  mexico: [[0, 160, 90], [245, 245, 245], [220, 50, 60]],
  fiesta: [[255, 80, 160], [255, 160, 40], [255, 220, 60], [140, 90, 255], [40, 200, 160], [70, 160, 255]],
  usa: [[230, 60, 70], [245, 245, 255], [80, 130, 255]],
  autumn: [[230, 120, 40], [200, 70, 40], [240, 180, 60], [150, 90, 50]],
  love: [[255, 90, 130], [255, 150, 180], [230, 60, 90]],
  green: [[60, 190, 90], [120, 220, 110], [240, 200, 80]],
  lunar: [[230, 50, 50], [250, 190, 70], [255, 120, 60]],
  holi: [[255, 70, 160], [255, 220, 50], [60, 210, 110], [60, 150, 255], [170, 90, 255], [255, 130, 40]],
  spring: [[255, 170, 200], [250, 250, 255], [140, 220, 140]],
  night: [[200, 210, 255], [160, 180, 255]],
  halloween: [[255, 140, 30], [160, 80, 220], [120, 220, 90]]
};

// Each scene: its colours (also the logo's on that day), its greeting, and how it draws. g(detail, date) → text.
// A cake with flickering candles.
function cake(cv, t, x) {
  for (let i = 0; i < 3; i++) cv.put(x + 1 + i * 2, 0, Math.floor(t * 8 + i) % 3 ? '♦' : '◆', fx.mix([255, 170, 60], [255, 240, 150], hs(i, Math.floor(t * 8))), true);
  cv.text(x, 1, '▐╹╹╹▌', [250, 240, 230]); cv.text(x - 1, 2, '▐█████▌', [255, 140, 190]);
}
const rainbow = h => { h = ((h % 1) + 1) % 1; const k = n => Math.round(255 * (0.5 + 0.5 * Math.cos(2 * Math.PI * (h + n)))); return [k(0), k(2 / 3), k(1 / 3)]; };
const SCENES = {
  christmas: { name: 'Christmas', colors: [[230, 70, 70], [250, 210, 110], [80, 200, 120]], g: () => '❄ Merry Christmas',
    draw(cv, t) {
      fall(cv, t, { n: Math.round(cv.W / 3.2), glyphs: ['·', '•', '*', '·'], big: '❄', colors: [[235, 240, 255], [200, 215, 255]], speed: [0.45, 1.1], wind: -0.8 });
      // The sleigh crosses every 18 s, a trail of sparkles behind it.
      const lap = 18, ph = (t % lap) / lap;
      if (ph < 0.55) {
        const x = cv.W + 4 - (ph / 0.55) * (cv.W + 30), y = Math.sin(ph * 14) > 0.3 ? 0 : 1;
        cv.text(x, y, '•', [255, 60, 60], true);
        cv.text(x + 1, y, 'Ψ Ψ Ψ', [190, 140, 90]);
        cv.text(x + 6, y, '━╗', [160, 120, 80]);
        cv.text(x + 8, y, '▙▄▟', [220, 50, 60], true);
        for (let j = 0; j < 6; j++) cv.put(x + 12 + j * 2, y + (j % 2 ? 1 : 0), j < 2 ? '✦' : '·', fx.mix([255, 230, 150], DIM, j / 6));
      }
      garland(cv, t, 2, P.christmas, 4);
    } },
  newyear: { name: 'New Year', colors: [[250, 210, 110], [255, 120, 180], [120, 170, 255]],
    g: (year, d) => { if (d.getMonth() === 11) { const ms = new Date(year, 0, 1) - d, h = Math.floor(ms / 36e5), m = Math.floor((ms % 36e5) / 6e4); return '✦ ' + year + ' in ' + (h ? h + 'h ' : '') + m + 'm'; } return '✦ Happy New Year ' + year; },
    draw(cv, t) { stars(cv, t, { n: Math.round(cv.W / 10) }); fireworks(cv, t, { every: 1.1, colors: [[250, 210, 110], [255, 100, 170], [100, 180, 255], [130, 255, 180]] }); } },
  ramadan: { name: 'Ramadan', colors: [[240, 200, 100], [255, 230, 170], [70, 190, 150]], g: () => '☾ Ramadan Kareem',
    draw(cv, t) { stars(cv, t, { n: Math.round(cv.W / 9), colors: [[255, 240, 200]] }); lanterns(cv, t, { colors: P.eid, every: 16 }); cv.put(cv.W - 4, 0, '☾', [255, 225, 140], true); } },
  eid: { name: 'Eid al-Fitr', colors: [[240, 200, 100], [70, 200, 150], [255, 240, 200]], g: () => '☾ Eid Mubarak',
    draw(cv, t) { lanterns(cv, t, { colors: P.eid, every: 18 }); fireworks(cv, t, { every: 1.6, colors: [[240, 200, 100], [70, 210, 150], [255, 245, 220]] }); stars(cv, t, { n: Math.round(cv.W / 12), colors: [[255, 235, 180]] }); } },
  adha: { name: 'Eid al-Adha', colors: [[240, 200, 100], [70, 200, 150], [255, 240, 200]], g: () => '☾ Eid al-Adha Mubarak',
    draw(cv, t) { lanterns(cv, t, { colors: P.eid, every: 18 }); fireworks(cv, t, { every: 1.7, colors: [[240, 200, 100], [70, 210, 150]] }); stars(cv, t, { n: Math.round(cv.W / 12), colors: [[255, 235, 180]] }); } },
  hijri: { name: 'Islamic New Year', colors: [[240, 200, 100], [70, 190, 150]], g: year => '☾ Happy New Hijri Year' + (year ? ' ' + year : ''),
    draw(cv, t) { stars(cv, t, { n: Math.round(cv.W / 6), colors: [[255, 240, 200], [200, 230, 220]] }); shootingStar(cv, t, 6); cv.put(cv.W - 4, 0, '☾', [255, 225, 140], true); } },
  easter: { name: 'Easter', colors: [[255, 180, 200], [180, 220, 140], [170, 190, 255]], g: () => '✿ Happy Easter',
    draw(cv, t) {
      const eggs = [[255, 180, 200], [180, 220, 140], [170, 190, 255], [255, 220, 130], [210, 170, 255]];
      for (let x = 6, j = 0; x < cv.W - 4; x += 11, j++) cv.put(x, 2, '●', eggs[j % eggs.length]);
      fall(cv, t, { n: Math.round(cv.W / 9), glyphs: ['✿', '·', '❀'], colors: [[255, 200, 220], [250, 250, 255], [200, 240, 190]], speed: [0.3, 0.7] });
      const lap = 22, ph = (t % lap) / lap, x = ph * (cv.W + 12) - 6, hop = Math.abs(Math.sin(t * 3.2)) > 0.6 ? 0 : 1;
      cv.sprite(x, hop - 1 < 0 ? 0 : hop, ['(\\_/)', '(•.•)'], [245, 240, 235]);
    } },
  halloween: { name: 'Halloween', colors: [[255, 140, 30], [170, 90, 230]], g: () => '☾ Happy Halloween',
    draw(cv, t) {
      for (let x = 0; x < cv.W; x++) { const f = 0.5 + 0.5 * Math.sin(x * 0.21 + t * 0.9); if (f > 0.55) cv.put(x, 2, '░', fx.mix(DIM, [110, 60, 150], f * 0.7)); }
      for (let i = 0; i < Math.max(3, Math.round(cv.W / 22)); i++) {
        const x = wrapX(hs(i, 1) * cv.W + t * (3 + hs(i, 2) * 4), cv.W), y = 0.5 + Math.sin(t * 2 + i) * 0.6;
        cv.text(x, y, Math.floor(t * 6 + i) % 2 ? '^v^' : '-v-', [150, 120, 200]);
      }
      for (let x = 8, j = 0; x < cv.W - 8; x += 19, j++) { const flick = 0.75 + 0.25 * Math.sin(t * 9 + j * 3); cv.text(x, 2, '(▴▴)', fx.mix(DIM, [255, 140, 30], flick), true); }
      cv.put(cv.W - 4, 0, '☾', [240, 230, 190]);
    } },
  muertos: { name: 'Día de Muertos', colors: [[255, 150, 30], [255, 80, 160], [140, 90, 255]], g: () => '✿ Feliz Día de Muertos',
    draw(cv, t) { picado(cv, t, P.fiesta); fall(cv, t, { n: Math.round(cv.W / 5), glyphs: ['✿', '❀', '·'], colors: [[255, 160, 30], [255, 200, 50], [255, 120, 40]], speed: [0.4, 0.9], wind: 0.6 }); } },
  mexico: { name: 'Mexican Independence', colors: [[0, 170, 95], [245, 245, 245], [225, 55, 65]], g: () => '¡Viva México!',
    draw(cv, t) { picado(cv, t, P.mexico); fireworks(cv, t, { every: 1.3, colors: P.mexico }); } },
  cinco: { name: 'Cinco de Mayo', colors: [[255, 80, 160], [255, 200, 50], [40, 200, 160]], g: () => '¡Feliz Cinco de Mayo!',
    draw(cv, t) { picado(cv, t, P.fiesta); fall(cv, t, { n: Math.round(cv.W / 7), glyphs: ['▪', '·', '▴'], colors: P.fiesta, speed: [0.5, 1] }); } },
  july4: { name: 'Fourth of July', colors: [[230, 60, 70], [245, 245, 255], [80, 130, 255]], g: () => '★ Happy 4th of July',
    draw(cv, t) { stars(cv, t, { n: Math.round(cv.W / 12) }); fireworks(cv, t, { every: 1.0, colors: P.usa }); } },
  thanksgiving: { name: 'Thanksgiving', colors: [[230, 120, 40], [240, 180, 60], [200, 70, 40]], g: () => '❦ Happy Thanksgiving',
    draw(cv, t) { fall(cv, t, { n: Math.round(cv.W / 5), glyphs: ['❦', '❧', '·', '✾'], colors: P.autumn, speed: [0.35, 0.8], sway: 2.5, wind: 1.2 }); } },
  valentine: { name: "Valentine's Day", colors: [[255, 90, 130], [255, 160, 190]], g: () => "♥ Happy Valentine's Day",
    draw(cv, t) { fall(cv, t, { n: Math.round(cv.W / 6), glyphs: ['♥', '♡', '·'], colors: P.love, speed: [0.4, 0.9], up: true, sway: 1 }); } },
  stpatrick: { name: "St. Patrick's Day", colors: [[60, 190, 90], [240, 200, 80]], g: () => "♣ Happy St. Patrick's Day",
    draw(cv, t) { fall(cv, t, { n: Math.round(cv.W / 6), glyphs: ['♣', '♣', '·', '●'], colors: P.green, speed: [0.4, 0.9] }); } },
  lunar: { name: 'Lunar New Year', colors: [[230, 50, 50], [250, 190, 70]], g: animal => '✦ Happy Lunar New Year' + (animal ? ' · Year of the ' + animal : ''),
    draw(cv, t) { lanterns(cv, t, { colors: [[230, 50, 50], [240, 70, 50]], every: 13, glyph: '◉' }); fireworks(cv, t, { every: 1.5, colors: P.lunar }); } },
  diwali: { name: 'Diwali', colors: [[255, 170, 40], [255, 90, 140], [250, 220, 120]], g: () => '✦ Happy Diwali',
    draw(cv, t) {
      for (let x = 5, j = 0; x < cv.W - 3; x += 9, j++) {
        const f = Math.sin(t * 11 + j * 1.7) * Math.sin(t * 4.3 + j);
        cv.put(x, 1, f > 0.3 ? '▲' : f > -0.3 ? '▴' : '◆', fx.mix([255, 120, 20], [255, 240, 150], 0.5 + f / 2), true);
        cv.text(x - 1, 2, '◡◡◡', [170, 100, 60]);
      }
      fall(cv, t, { n: Math.round(cv.W / 10), glyphs: ['✦', '·', '⋆'], colors: [[255, 210, 120], [255, 140, 190]], speed: [0.4, 0.8], up: true });
    } },
  holi: { name: 'Holi', colors: P.holi.slice(0, 3), g: () => '✺ Happy Holi',
    draw(cv, t) { fireworks(cv, t, { every: 0.8, colors: P.holi, ring: 18 }); fall(cv, t, { n: Math.round(cv.W / 6), glyphs: ['░', '▒', '·'], colors: P.holi, speed: [0.3, 0.7] }); } },
  hanukkah: { name: 'Hanukkah', colors: [[90, 150, 255], [250, 210, 110], [230, 235, 255]], g: night => '✡ Happy Hanukkah' + (night ? ' · night ' + night : ''),
    draw(cv, t, night = 8) {
      const mid = Math.floor(cv.W / 3), lit = Math.min(8, Math.max(1, night || 8));
      for (let j = 0; j < 9; j++) {
        const x = mid - 8 + j * 2, shamash = j === 4, n = j < 4 ? j : j - 1, on = shamash || n >= 8 - lit;
        cv.put(x, shamash ? 1 : 2, '│', [120, 160, 255]);
        if (on) { const f = Math.sin(t * 10 + j * 1.3); cv.put(x, shamash ? 0 : 1, f > 0.2 ? '▴' : '•', fx.mix([255, 170, 40], [255, 245, 190], 0.5 + f / 2), true); }
      }
      stars(cv, t, { n: Math.round(cv.W / 12), colors: [[200, 215, 255]] });
    } },
  nowruz: { name: 'Nowruz', colors: [[140, 220, 140], [255, 170, 200]], g: () => '✿ Nowruz Mubarak',
    draw(cv, t) { fall(cv, t, { n: Math.round(cv.W / 5), glyphs: ['✿', '❀', '·'], colors: P.spring, speed: [0.3, 0.7], wind: 0.8 }); for (let x = 2; x < cv.W; x += 3) cv.put(x, 2, Math.sin(x + t) > 0 ? '╹' : '╿', [90, 190, 100]); } },
  earth: { name: 'Earth Day', colors: [[60, 190, 120], [80, 150, 255]], g: () => '◍ Happy Earth Day',
    draw(cv, t) { fall(cv, t, { n: Math.round(cv.W / 6), glyphs: ['❦', '·', '✿'], colors: P.green, speed: [0.3, 0.7], sway: 2 }); } },
  pi: { name: 'Pi Day', colors: [[120, 170, 255], [200, 140, 255]], g: () => 'π Happy Pi Day',
    draw(cv, t) {
      const D = '3.14159265358979323846264338327950288419716939937510582097494459230781640628620899862803482534211706798214808651';
      for (let x = 0; x < cv.W; x++) { const k = Math.floor(x + t * 6) % D.length; cv.put(x, 1, D[k], fx.mix(DIM, [140, 170, 255], 0.4 + 0.6 * Math.abs(Math.sin(x * 0.15 - t)))); }
    } },
  programmers: { name: "Programmers' Day", colors: [[90, 230, 140], [120, 180, 255]], g: () => "{ } Happy Programmers' Day · 2⁸",
    draw(cv, t) { fall(cv, t, { n: Math.round(cv.W / 2.5), glyphs: ['0', '1', '0', '1', '{', '}', ';', '<', '>'], colors: [[90, 230, 140], [60, 170, 100]], speed: [1.2, 2.6], sway: 0 }); } },
  birthday: { name: 'Your birthday', colors: [[255, 140, 190], [250, 210, 110], [140, 190, 255]], g: () => '✦ happy birthday · the team baked you a cake',
    draw(cv, t) { cake(cv, t, Math.round(cv.W * 0.12)); fall(cv, t, { n: Math.round(cv.W / 8), glyphs: ['•', '▪', '◆', '✦'], colors: P.fiesta, speed: [0.8, 1.6], sway: 1 }); } },
  dcbday: { name: 'DualCode birthday', colors: [[96, 150, 255], [168, 140, 255], [222, 128, 92]], g: n => '✦ DualCode turns ' + (n || 1) + ' · thanks for building with us',
    draw(cv, t) { cake(cv, t, Math.round(cv.W * 0.12)); fireworks(cv, t, { colors: [[96, 150, 255], [168, 140, 255], [222, 128, 92], [72, 199, 142]] }); } },
  god: { name: 'God mode', colors: [[255, 90, 90], [255, 200, 60], [90, 230, 140], [90, 170, 255], [200, 120, 255]], g: () => '↑↑↓↓←→←→BA · god mode unlocked',
    draw(cv, t) { for (let y = 0; y < cv.h; y++) for (let x = 0; x < cv.W; x++) { const k = Math.sin(x * 0.09 - t * 2.2 + y * 0.6); if (k > 0.55) cv.put(x, y, k > 0.85 ? '█' : '▓', fx.mix(DIM, rainbow(x / cv.W + t * 0.15), 0.35 + 0.3 * k)); } } },
  // ——— the sky, by the hour ———
  dawn: { name: 'Morning', colors: [[255, 190, 120], [255, 140, 150], [150, 170, 255]], g: () => '✺ good morning · fresh coffee, fresh commits', sky: true,
    draw(cv, t) {
      for (let x = 0; x < cv.W; x++) { const k = 1 - Math.abs(x / cv.W - 0.7) * 1.6; if (k > 0.2) cv.put(x, 1, '─', fx.mix(DIM, [255, 170, 110], k * 0.6)); }
      cv.put(Math.round(cv.W * 0.7), 0, '◠', [255, 200, 120], true);
      for (let i = 0; i < 4; i++) { const x = wrapX(hs(i, 1) * cv.W + t * (2 + i), cv.W); cv.put(x, hs(i, 2) * 1.2, Math.floor(t * 5 + i) % 2 ? 'v' : '‿', [140, 140, 160]); }
    } },
  day: { name: 'Afternoon', colors: [[120, 190, 255], [150, 220, 255], [255, 230, 150]], g: () => 'good afternoon · stay hydrated, ship often', sky: true,
    draw(cv, t) {
      for (let i = 0; i < Math.max(2, Math.round(cv.W / 40)); i++) {
        const x = wrapX(hs(i, 1) * cv.W + t * (0.8 + hs(i, 2)), cv.W + 12) - 8;
        cv.sprite(x, hs(i, 3) > 0.5 ? 0 : 1 - 1, hs(i, 4) > 0.5 ? [' ▁▂▃▂▁ ', '▀▀▀▀▀▀▀'] : ['  ▂▃▂  ', '▀▀▀▀▀▀▀▀▀'], fx.mix(DIM, [200, 210, 225], 0.55));
      }
    } },
  dusk: { name: 'Golden hour', colors: [[255, 150, 90], [240, 100, 150], [150, 110, 230]], g: () => 'golden hour · one more task?', sky: true,
    draw(cv, t) {
      for (let x = 0; x < cv.W; x++) cv.put(x, 1, '─', fx.mix(DIM, fx.mix([255, 150, 80], [150, 100, 230], x / cv.W), 0.55));
      cv.put(Math.round(cv.W * 0.25), 0, '◓', [255, 170, 90], true);
      stars(cv, t, { n: Math.round(cv.W / 24), rows: 1 });
    } },
  night: { name: 'Night', colors: [[150, 170, 255], [200, 160, 255], [255, 255, 255]],
    g: (_, d) => (d.getHours() < 5 ? '☾ late-night shipping hits different' : '☾ good evening · ' + MOON_NAME[moonIndex(d)]), sky: true,
    draw(cv, t, _, d) { stars(cv, t, { n: Math.round(cv.W / 5) }); shootingStar(cv, t, 8); cv.put(cv.W - 4, 0, MOON[moonIndex(d)], [245, 240, 220], true); } }
};

// The strip: HEIGHT lines `cols` wide for scene { id, detail } at time now (ms). The greeting sits on the middle row,
// with a light passing over it. reduced: a still frame.
function render(scene, now, cols, cap, { reduced = false, date = new Date(now), pet = null, weather: wx = null, typing = 0 } = {}) {
  const s = scene && SCENES[scene.id], W = Math.max(20, cols);
  // The pet (pet.js) gets the right end of the strip and one more row above, for jumps, hearts and z's.
  const withPet = !!(pet && pet.on !== false && W >= 50), zone = withPet ? Math.min(34, Math.max(20, Math.round(W * 0.34))) : 0;
  if ((!s && !withPet) || !cap?.color) return [];
  const t = reduced ? 3.7 : now / 1000, cv = canvas(W);
  if (s) {
    try { s.draw(cv, t, scene.detail, date); if (wx && s.sky && !reduced) weather(cv, t, wx); } catch {}
    const msg = s.g(scene.detail, date), room = W - zone;
    if (msg && room >= 40 && !(withPet && petMod.talking(pet, now))) {
      const text = [...msg].length > room - 10 ? msg.split(' · ')[0] : msg, n = [...text].length, x = Math.max(2, room - n - 3), y = 1;
      if (n <= room - 6) {
        cv.clear(x - 2, y, n + 4);
        const stops = s.colors, sweep = reduced ? -99 : ((t * 14) % (n + 30)) - 10;
        [...text].forEach((ch, i) => {
          const base = fx.mix(stops[0], stops[Math.min(stops.length - 1, 1)], n < 2 ? 0 : i / (n - 1)), lit = Math.max(0, 1 - Math.abs(i - sweep) / 3);
          if (ch !== ' ') cv.put(x + i, y, ch, fx.mix(base, [255, 255, 255], lit * 0.7), true);
        });
      }
    }
  }
  if (!withPet) return lines(cv, cap);
  const big = canvas(W, HEIGHT + 1);
  cv.g.forEach((row, i) => { big.g[i + 1] = row; });
  try { petMod.draw(big, now, { hat: scene?.id, ...pet }, { x0: W - zone, x1: W - 1, light: !!cap.light, reduced, typing, pixel: !!cap.color }); } catch {}
  return lines(big, cap);
}

const greeting = (scene, date = new Date()) => (scene && SCENES[scene.id] ? SCENES[scene.id].g(scene.detail, date) : '');
const colors = scene => (scene && SCENES[scene.id] ? SCENES[scene.id].colors : null);
const LIST = Object.entries(SCENES).map(([id, s]) => ({ id, name: s.name, sky: !!s.sky }));

module.exports = { catName, rainbow, render, pick, holiday, sky, greeting, colors, LIST, SCENES, HEIGHT, easter, orthodoxEaster, thanksgiving, moonIndex, MOON_NAME };
