'use strict';
// /map: the codebase as a galaxy. Every tracked file is a star; each top-level folder is a star
// system, sized by how many files it holds; the biggest sits at the core and the rest wind out
// along a spiral arm. Files the last run touched burn bright. /map src zooms into one folder.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const fx = require('./fx');
const eggs = require('./eggs');

const HUES = [[135, 175, 255], [190, 150, 255], [94, 214, 200], [242, 184, 75], [255, 130, 170], [150, 220, 110], [120, 200, 255], [230, 160, 120], [175, 175, 200]];
const SPACE = [16, 17, 24];
const hs = (i, k = 0) => { const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x); };
const clamp = v => Math.max(0, Math.min(1, v));
const hash = s => { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return h >>> 0; };
const MAX_SYSTEMS = 9, MAX_STARS = 90;

// Tracked files (git), or a shallow walk when this is not a repo.
function files(cwd) {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20, timeout: 4000 });
    // Tool folders (.claude, .vscode, .dualcode, .husky…) are not part of the codebase's shape; .github is.
    const list = out.split('\0').filter(f => f && !/^\.(?!github\/)[^/]+\//.test(f));
    if (list.length) return list;
  } catch { /* not a repo: walk instead */ }
  const list = [], skip = /^(node_modules|\.git|dist|build|out|coverage|\.next|target|vendor)$/;
  const walk = (dir, rel, depth) => {
    if (depth > 6 || list.length > 5000) return;
    let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith('.') && e.name !== '.github') continue;
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { if (!skip.test(e.name)) walk(path.join(dir, e.name), r, depth + 1); } else if (e.isFile()) list.push(r);
    }
  };
  walk(cwd, '', 0);
  return list;
}

// Files the last finished run touched, relative to cwd.
function touched(log = [], cwd = '.') {
  for (let i = log.length - 1; i >= 0; i--) {
    const e = log[i];
    if (e.kind === 'result' && e.files && e.files.length) {
      return new Set(e.files.map(f => String(f.path || f)).map(f => path.isAbsolute(f) ? path.relative(cwd, f) : f).map(f => f.split(path.sep).join('/').replace(/^\.\//, '')));
    }
  }
  return new Set();
}

// Files → systems. With `focus`, only files under that folder, grouped by the next segment.
function systems(list, hot = new Set(), focus = '') {
  const pre = focus ? focus.replace(/^\.?\/+|\/+$/g, '') + '/' : '';
  const groups = new Map();
  for (const f of list) {
    if (pre && !f.startsWith(pre)) continue;
    const rest = f.slice(pre.length), cut = rest.indexOf('/');
    const name = cut < 0 ? '·' : rest.slice(0, cut);
    if (!groups.has(name)) groups.set(name, { name, files: [], hot: 0 });
    const g = groups.get(name); g.files.push(f); if (hot.has(f)) g.hot++;
  }
  let out = [...groups.values()].sort((a, b) => b.files.length - a.files.length || a.name.localeCompare(b.name));
  if (out.length > MAX_SYSTEMS) {
    const rest = out.slice(MAX_SYSTEMS - 1);
    out = out.slice(0, MAX_SYSTEMS - 1).concat({ name: '+' + rest.length, files: rest.flatMap(g => g.files), hot: rest.reduce((n, g) => n + g.hot, 0) });
  }
  return out;
}

// A file's place inside its system: stable (hashed from the path), denser toward the centre.
function star(s, f) {
  const h = hash(f), u = (h & 0xffff) / 65536, v = (h >>> 16) / 65536;
  const d = Math.pow(v, 0.7) * s.spread, ang = u * Math.PI * 2;
  return { f, x: s.x + Math.cos(ang) * d * 2, y: s.y + Math.sin(ang) * d, hue: s.hue, seed: h % 997 };
}

// Systems → positions on a terminal field (cells are about twice as tall as wide, so x is doubled).
function layout(sys, W, H) {
  const cx = W / 2, cy = H / 2, rx = Math.min(W * 0.4, H * 3.6), ry = H * 0.36;
  const total = sys.reduce((n, s) => n + s.files.length, 0) || 1;
  return sys.map((s, i) => {
    // Golden-angle spiral: the biggest system is the core, each next one further out and round.
    const a = i * 2.39996 + 0.9, r = i ? 0.38 + 0.62 * Math.sqrt(i / Math.max(1, sys.length - 1)) : 0;
    const spread = Math.max(1, Math.min(H * 0.3, Math.sqrt(s.files.length / total) * H * 0.5));
    const x = cx + Math.cos(a) * r * rx, y = cy + Math.sin(a) * r * ry;
    const hue = HUES[i % HUES.length];
    const out = { ...s, x, y, spread, hue };
    out.stars = s.files.slice(0, MAX_STARS).map(f => star(out, f));
    return out;
  });
}

function galaxy(cap, cols = 80, { list = [], hot = new Set(), focus = '' } = {}) {
  const H = 15, FIELD = 12, top = 1;
  const W = Math.max(10, cols - 1);
  const sys = systems(list, hot, focus);
  const placed = layout(sys, W, FIELD);
  const hotStars = [];
  for (const s of placed) for (const f of s.files) if (hot.has(f)) hotStars.push(star(s, f));
  const count = list.filter(f => !focus || f.startsWith(focus.replace(/\/+$/, '') + '/')).length;
  const gcx = W / 2, gcy = FIELD / 2;

  return eggs.frames(cap, cols, H, 130, (cv, t) => {
    // Title.
    const title = focus ? 'Galaxy · ' + focus.replace(/\/+$/, '') : 'Galaxy';
    cv.text(2, 0, title, fx.WHITE, true);
    const meta = '· ' + count + (count === 1 ? ' file' : ' files') + ' · ' + sys.length + (sys.length === 1 ? ' system' : ' systems') + (hotStars.length ? ' · ' + hotStars.length + ' touched last run' : '');
    cv.text(3 + title.length, 0, meta, fx.GREY);

    // Background dust: a faint, fixed scatter so the field reads as space, not a blank screen.
    for (let i = 0; i < W * FIELD / 40; i++) {
      const x = Math.floor(hs(i, 1) * W), y = top + Math.floor(hs(i, 2) * FIELD);
      cv.put(x, y, '·', fx.mix(SPACE, [58, 60, 78], 0.5 + 0.5 * fx.breath(t * 0.6 + hs(i, 3) * 6)));
    }

    // Stars: each one spirals in from the core to its place, easing out, with a small stagger.
    const density = new Map();
    placed.forEach((s, si) => s.stars.forEach(st => {
      const delay = 0.15 + hs(st.seed, si) * 0.7, p = clamp((t - delay) / 1.4), e = fx.ease.out(p);
      if (p <= 0) return;
      const dx = st.x - gcx, dy = (st.y - gcy) * 2, rr = Math.hypot(dx, dy), a0 = Math.atan2(dy, dx);
      const a = a0 - (1 - e) * 2.6, r = rr * e;
      const x = Math.round(gcx + Math.cos(a) * r), y = Math.round(top + gcy + Math.sin(a) * r / 2);
      const key = x + ',' + y, cell = density.get(key) || { n: 0, hue: s.hue, tw: 0, x, y };
      cell.n++; cell.tw = Math.max(cell.tw, fx.breath(t * (0.8 + hs(st.seed) * 1.4) + st.seed)); density.set(key, cell);
    }));
    for (const c of density.values()) {
      const lvl = Math.min(1, 0.38 + c.n * 0.16) * (0.72 + 0.28 * c.tw);
      cv.put(c.x, c.y, c.n >= 4 ? '●' : c.n >= 2 ? '•' : '·', fx.mix(SPACE, c.hue, lvl), c.n >= 4);
    }

    // Touched files: burn in after the galaxy settles, then pulse; a faint halo shows them at a glance.
    const lit = fx.ease.out(clamp((t - 1.7) / 0.6));
    if (lit > 0) hotStars.forEach(st => {
      const x = Math.round(st.x), y = Math.round(top + st.y), pulse = 0.75 + 0.25 * fx.breath(t * 1.6 + st.seed);
      for (const [hx, hy] of [[-1, 0], [1, 0]]) cv.put(x + hx, y + hy, '·', fx.mix(SPACE, fx.WHITE, 0.35 * lit * pulse));
      cv.put(x, y, '✦', fx.mix(st.hue, fx.WHITE, 0.55 * pulse * lit + 0.2), true);
    });

    // Labels: biggest systems first, never on top of each other; they fade in once stars land.
    const show = fx.ease.out(clamp((t - 1.3) / 0.5));
    if (show > 0) {
      const taken = [];
      for (const s of placed) {
        const label = (s.name === '·' ? 'top level' : s.name + '/') + ' ' + s.files.length + (s.hot ? ' ✦' + s.hot : '');
        const y = Math.round(top + Math.min(FIELD - 1, s.y + s.spread * 0.75 + 1));
        const x = Math.max(0, Math.min(W - label.length, Math.round(s.x - label.length / 2)));
        if (taken.some(r => r.y === y && x < r.b + 2 && x + label.length > r.a - 2)) continue;
        taken.push({ y, a: x, b: x + label.length });
        cv.text(x, y, label, i => fx.mix(SPACE, i < s.name.length + (s.name === '·' ? 1 : 0) ? s.hue : fx.GREY, show * (i < s.name.length ? 1 : 0.8)));
      }
    }

    // Legend.
    const legend = hot.size ? '✦ touched by the last run   · one star per file' : '· one star per file   ✦ appears after a run';
    cv.text(2, H - 1, legend, fx.mix(SPACE, fx.GREY, clamp((t - 1.5) / 0.6) * 0.9 + 0.1));
  });
}

async function run(ctx, arg = '') {
  const focus = String(arg || '').trim();
  const list = files(ctx.cwd);
  if (!list.length) { ctx.print(ctx.c.gray('  No files here to map.')); return; }
  if (focus && !list.some(f => f.startsWith(focus.replace(/^\.?\/+|\/+$/g, '') + '/'))) { ctx.print(ctx.c.gray('  Nothing tracked under ' + focus + '. Try /map with no folder.')); return; }
  const hot = touched(ctx.engine?.log?.(ctx.cwd) || [], ctx.cwd);
  const cols = eggs.width ? eggs.width(ctx) : (ctx.stdout?.columns || 80);
  await eggs.show(ctx, galaxy(ctx.c?.fx, cols, { list, hot, focus: focus.replace(/^\.?\/+/, '') }));
}

module.exports = { files, touched, systems, layout, galaxy, run };
