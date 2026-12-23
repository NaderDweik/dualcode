'use strict';
// /office: the last run as a tiny office. One desk per agent, your desk on the left, and the
// work itself flying desk to desk as each handoff happens. The active screen types and lights
// the desk in front of it; the last hop brings the result back to you.
const fx = require('./fx');
const eggs = require('./eggs');

const DIM = [44, 46, 58], BEZEL = [58, 60, 74], DESK = [74, 76, 92], SCREEN = [26, 28, 38];
const hs = (i, k = 0) => { const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x); };
const clamp = v => Math.max(0, Math.min(1, v));

// Log entries since the last request → { stations, moves }. A move is a handoff from one desk to
// the next; the run starts at your desk and the result (or the block) comes back to it.
function handoffs(log = [], profiles = []) {
  let from = 0;
  for (let i = log.length - 1; i >= 0; i--) if (log[i].kind === 'user') { from = i; break; }
  const byId = id => profiles.find(p => p.id === id) || { id, label: id || 'Agent', cli: id };
  const stations = [{ id: 'you', label: 'You', cli: null, you: true }], moves = [];
  let at = 'you';
  const go = (to, extra) => { if (to === at) return; moves.push({ from: at, to, ...extra }); at = to; };
  for (const e of log.slice(from)) {
    if (e.profile && /^(route|step|warn|agent)$/.test(e.kind)) {
      if (!stations.some(s => s.id === e.profile)) { const p = byId(e.profile); stations.push({ id: p.id, label: p.label || p.id, cli: p.cli }); }
      go(e.profile, { phase: e.phase || 'work' });
    } else if (e.kind === 'result') go('you', { phase: 'done', files: (e.files || []).length });
    else if (e.kind === 'blocked' || e.kind === 'error') go('you', { phase: 'blocked' });
  }
  return { stations, moves };
}

const tintOf = s => s.you ? fx.ACCENT : fx.tintOf(s.cli);
const PHASE = { plan: 'plans it', work: 'builds it', review: 'reviews it', final: 'final pass', direct: 'answers', done: 'shipped', blocked: 'blocked' };

// The office as frames: desks fade in, then each handoff flies along a low arc (≈ 7 s in all).
function officeFrames(cap, cols = 80, office = { stations: [], moves: [] }) {
  const W = Math.max(10, cols - 1);
  const fit = Math.max(2, Math.floor((W - 2) / 9));
  const stations = office.stations.slice(0, fit);
  const ids = stations.map(s => s.id);
  const moves = office.moves.filter(m => ids.includes(m.from) && ids.includes(m.to));
  const n = stations.length, pitch = Math.min(16, Math.floor((W - 2) / n)), mw = Math.min(8, pitch - 3);
  const left = 1 + Math.floor((W - 2 - pitch * n) / 2);
  const cx = i => left + i * pitch + Math.floor(pitch / 2);
  const idx = id => ids.indexOf(id);
  const per = moves.length ? Math.min(1.1, 6.2 / moves.length) : 1, intro = 0.45, fly = per * 0.68;
  const end = intro + moves.length * per + 0.9;
  const last = moves[moves.length - 1];
  const outcome = last && last.to === 'you' ? last.phase : null;

  return eggs.frames(cap, cols, 9, Math.ceil(end * 30), (cv, t, k) => {
    const m = Math.min(moves.length - 1, Math.floor((t - intro) / per));
    const mt = t - intro - m * per, p = clamp(mt / fly), e = fx.ease.inOut(p);
    const cur = moves.length && t >= intro ? moves[m] : null;
    const landed = cur && p >= 1 ? cur.to : cur ? cur.from : 'you';
    const fin = t >= end - 0.9;

    // Title.
    const title = 'The Office';
    cv.text(2, 0, title, fx.WHITE, true);
    cv.text(3 + title.length, 0, '· ' + moves.length + (moves.length === 1 ? ' handoff' : ' handoffs'), fx.GREY);

    stations.forEach((s, i) => {
      const x = cx(i), x0 = x - Math.floor(mw / 2), col = tintOf(s);
      const show = fx.ease.out(clamp((t - i * 0.06) / 0.35));
      const active = landed === s.id && !(fin && !s.you);
      // A desk lights up for a beat when work lands on it.
      const hit = cur && cur.to === s.id && p >= 1 ? 1 - clamp((mt - fly) / 0.35) : 0;
      const done = fin && s.you && outcome;
      const glow = done ? (outcome === 'done' ? fx.GREEN : fx.AMBER) : col;
      const lvl = done ? 0.9 + 0.1 * fx.breath(t * 2) : active ? 0.75 + 0.25 * hit : 0.18;
      const bez = fx.mix(DIM, BEZEL, show);
      // Monitor: two cells tall, four pixel rows (bezel, screen, screen, bezel) via half-blocks.
      for (let j = 0; j < mw; j++) {
        const edge = j === 0 || j === mw - 1;
        if (edge) { cv.put(x0 + j, 3, '█', bez); cv.put(x0 + j, 4, '█', bez); continue; }
        // A typing screen: short rows of code that change a few times a second.
        const row = r => {
          if (!active && !done) return fx.mix(SCREEN, glow, lvl * show);
          const on = done ? 1 : hs(j + r * 13 + i * 7, Math.floor(t * 7) + r) > 0.35 && j < mw - 1 - Math.floor(hs(r + i, Math.floor(t * 3)) * 3);
          return fx.mix(SCREEN, glow, (on ? lvl : lvl * 0.35) * show);
        };
        cv.put(x0 + j, 3, '▄', row(0), false, bez);
        cv.put(x0 + j, 4, '▀', row(1), false, bez);
      }
      // Stand and desk; an active screen spills its light onto the desk in front of it.
      cv.put(x - 1, 5, '▐', bez); cv.put(x, 5, '▌', bez);
      for (let j = -Math.floor(pitch / 2) + 1; j < Math.ceil(pitch / 2) - 1; j++) {
        const near = 1 - Math.min(1, Math.abs(j) / (mw * 0.75));
        cv.put(x + j, 6, '▀', fx.mix(fx.mix(DIM, DESK, show), glow, (active || done ? 0.35 * lvl : 0) * near));
      }
      const label = s.label.length > pitch - 2 ? s.label.slice(0, pitch - 3) + '…' : s.label;
      cv.text(x - Math.floor(label.length / 2), 7, label, fx.mix(DIM, active || done ? glow : fx.mix(fx.GREY, col, 0.5), show), active || done);
    });

    // The work in flight: a diamond on a low arc with a short fading trail.
    if (cur && p < 1) {
      const a = cx(idx(cur.from)), b = cx(idx(cur.to));
      const ca = tintOf(stations[idx(cur.from)]), cb = cur.phase === 'done' ? fx.GREEN : cur.phase === 'blocked' ? fx.AMBER : tintOf(stations[idx(cur.to)]);
      const at = q => ({ x: a + (b - a) * fx.ease.inOut(q), y: 2.4 - Math.sin(Math.PI * q) * 1.4 });
      for (let s = 3; s >= 1; s--) {
        const q = p - s * 0.05;
        if (q > 0) { const pt = at(q); cv.put(pt.x, pt.y, '·', fx.mix(DIM, fx.mix(ca, cb, q), 0.8 - s * 0.2)); }
      }
      const pt = at(p);
      cv.put(pt.x, pt.y, '◆', fx.mix(ca, cb, e), true);
    }

    // Caption: who handed what to whom, or how it ended.
    let cap8 = '', c8 = fx.GREY;
    if (fin && outcome) { cap8 = outcome === 'done' ? '✓ shipped' + (last.files ? ' · ' + last.files + (last.files === 1 ? ' file' : ' files') : '') : '⚠ blocked, back on your desk'; c8 = outcome === 'done' ? fx.GREEN : fx.AMBER; }
    else if (cur) {
      const name = id => stations[idx(id)].label;
      cap8 = cur.to === 'you' ? name(cur.from) + ' → You' : name(cur.from) + ' → ' + name(cur.to) + '  ' + (PHASE[cur.phase] || cur.phase);
    }
    if (cap8) cv.text(2, 8, cap8, fx.mix(DIM, c8, clamp((t - intro) / 0.3)));
  });
}

async function run(ctx) {
  const office = handoffs(ctx.engine?.log?.(ctx.cwd) || [], ctx.cfg?.profiles || []);
  if (office.stations.length < 2) { ctx.print(ctx.c.gray('  No run yet. Ask the team for something, then try /office again.')); return; }
  await eggs.show(ctx, officeFrames(ctx.c?.fx, eggs.width ? eggs.width(ctx) : (ctx.stdout?.columns || 80), office));
}

module.exports = { handoffs, officeFrames, run };
