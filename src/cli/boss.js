'use strict';
// Boss fight: a run that fixes tests or bugs, told as a fight. The boss has one heart per work package;
// each verified review lands a hit, each rejected review or warning is the boss striking back, and the
// finished run is the final blow, with loot. Pure frames, so it is tested like the other animations.
const fx = require('./fx');
const eggs = require('./eggs');

const DIM = [44, 46, 58], GOLD = [250, 210, 110], SOFT = [150, 160, 190], FLASH = [255, 250, 240];
const WORDS = /\b(tests?|failing|fail(s|ed)?|fix(es|ed)?|bugs?|broken|crash(es|ed)?|regressions?|flaky)\b|\/fix-tests/i;

// The boss is named after what the user asked to fix.
function nameFor(text = '') {
  if (/flaky/i.test(text)) return 'THE FLAKY TEST';
  if (/tests?|\/fix-tests/i.test(text)) return 'THE RED SUITE';
  if (/crash/i.test(text)) return 'THE CRASH';
  if (/regression/i.test(text)) return 'THE REGRESSION';
  return 'THE BUG';
}

// The last run as a fight: { boss, hp, heroes, events: [{ type: 'hit'|'strike'|'ko'|'flee', who, text }], loot }.
// null when the last run was not about fixing something.
function fight(log = [], profiles = [], { force = false } = {}) {
  let from = -1;
  for (let i = log.length - 1; i >= 0; i--) if (log[i].kind === 'user') { from = i; break; }
  if (from < 0) return null;
  const run = log.slice(from), ask = run[0].text || '';
  const reviews = run.filter(e => e.kind === 'step' && e.phase === 'review').map(e => e.text || '').join(' ');
  if (!force && !WORDS.test(ask) && !/\btests?\b/i.test(reviews)) return null;
  const byId = id => profiles.find(p => p.id === id) || { id, label: id || 'Agent', cli: id };
  const pk = new Set(run.filter(e => Number.isInteger(e.index) && e.phase !== 'plan' && e.phase !== 'final').map(e => e.index));
  const planned = run.map(e => /(\d+)\s+(work )?packages?/i.exec(e.kind === 'step' && e.phase === 'plan' ? e.text || '' : '')).find(Boolean);
  const hp = Math.max(1, Math.min(12, pk.size || (planned ? +planned[1] : 0) || run.filter(e => e.kind === 'step' && e.phase === 'work').length));
  const heroes = [], seen = new Set(), builderOf = new Map();
  const hero = id => { const p = byId(id); if (!seen.has(p.id)) { seen.add(p.id); heroes.push({ id: p.id, label: p.label, cli: p.cli }); } return heroes.find(h => h.id === p.id); };
  let lastBuilder = null;
  const events = [];
  for (const e of run) {
    if (e.kind === 'route' && e.profile && e.phase !== 'review') hero(e.profile);
    if (e.kind === 'step' && e.phase === 'work' && e.profile) { lastBuilder = hero(e.profile); if (Number.isInteger(e.index)) builderOf.set(e.index, lastBuilder); }
    if (e.kind === 'step' && e.phase === 'review') {
      const by = e.profile ? hero(e.profile) : null, target = (Number.isInteger(e.index) && builderOf.get(e.index)) || lastBuilder || by;
      if (/^verified\b/i.test(e.text || '')) events.push({ type: 'hit', who: target, by, text: e.text });
      else if (/review found problems|rejected|not verified/i.test(e.text || '')) events.push({ type: 'strike', who: target, by, text: e.text });
    }
    if (e.kind === 'warn') events.push({ type: 'strike', who: e.profile ? hero(e.profile) : lastBuilder, text: e.text });
    if (e.kind === 'result') { events.push({ type: 'ko', who: lastBuilder || heroes[0], text: e.text }); break; }
    if (e.kind === 'blocked' || e.kind === 'error') { events.push({ type: 'flee', who: lastBuilder || heroes[0], text: e.text }); break; }
  }
  if (!heroes.length) hero('');
  const res = run.find(e => e.kind === 'result');
  const strikes = events.filter(e => e.type === 'strike').length, won = events.some(e => e.type === 'ko');
  const tier = !won ? null : strikes === 0 ? 'LEGENDARY' : strikes === 1 ? 'EPIC' : 'RARE';
  const files = res?.files?.length || 0;
  const loot = won ? [tier + ' drop', files ? files + ' file' + (files === 1 ? '' : 's') + ' patched' : 'nothing broken', strikes ? strikes + ' hit' + (strikes === 1 ? '' : 's') + ' taken' : 'flawless'] : [];
  return { boss: nameFor(ask), hp, heroes: heroes.slice(0, 3), events: events.slice(-10), loot, won, tier };
}

const BOSS = [
  ' ╲       ╱ ',
  '  ▄█████▄  ',
  ' █▀ ◉ ◉ ▀█ ',
  ' █▄▀▀▀▀▀▄█ ',
  '  ╱╱   ╲╲  '
];
const RED = fx.RED, BOSS_COL = [235, 90, 110];

// Frames of the fight. Each event gets a beat: a shot flies (eased), lands, the bar drains with a lagging
// ghost segment like a fighting game; strikes fly back and shake the hero. The KO crumbles the boss and drops loot.
function bossFrames(cap, cols = 80, f) {
  const H = 9, beat = f.events.length > 6 ? 16 : 21, n = f.events.length, end = n * beat, total = end + 54;
  let hp = f.hp;
  // HP after each event: hits take one heart, the KO takes whatever is left.
  const after = [];
  for (const e of f.events) { if (e.type === 'hit') hp = Math.max(1, hp - 1); if (e.type === 'ko') hp = 0; after.push(hp); }
  const hpAt = i => (i < 0 ? f.hp : after[i]);
  return eggs.frames(cap, cols, H, total, (cv, t, k) => {
    const W = Math.min(cv.W, 68), bx = W - 13, by = 2, hx = 2;
    const i = Math.min(n - 1, Math.floor(k / beat)), p = Math.min(1, (k - i * beat) / beat), ev = f.events[i] || {};
    const ko = k >= end && f.won, q = ko ? Math.min(1, (k - end) / 24) : 0;
    // title and HP bar
    const name = '☠ ' + f.boss;
    cv.text(hx, 0, name, BOSS_COL, true);
    const barW = Math.max(6, Math.min(24, W - name.length - 14)), bar0 = W - barW - 7;
    const from = hpAt(i - 1), to = k >= end ? hpAt(n - 1) : hpAt(i);
    const land = ev.type === 'hit' || ev.type === 'ko' ? Math.max(0, (p - 0.45) / 0.55) : 1;
    const now = from + (to - from) * fx.ease.out(Math.min(1, land * 1.6)), ghost = from + (to - from) * fx.ease.inOut(Math.max(0, land * 1.4 - 0.4));
    const shown = k >= end ? hpAt(n - 1) : now, shownGhost = k >= end ? hpAt(n - 1) : ghost;
    for (let x = 0; x < barW; x++) {
      const v = (x + 0.5) / barW * f.hp;
      cv.put(bar0 + x, 0, v <= shown ? '█' : v <= shownGhost ? '▓' : '░', v <= shown ? fx.mix(RED, GOLD, x / barW * 0.5) : v <= shownGhost ? FLASH : DIM);
    }
    cv.text(bar0 + barW + 1, 0, Math.ceil(shown) + '/' + f.hp, SOFT);
    // heroes on the left
    f.heroes.forEach((h, r) => {
      const struck = ev.type === 'strike' && ev.who?.id === h.id && p > 0.55 && k < end;
      const dx = struck ? fx.shakeAt((p - 0.55) * beat * 33) : 0;
      const active = ev.who?.id === h.id && k < end;
      cv.text(hx + dx, by + 1 + r, (active ? '▸ ' : '  ') + h.label, struck ? RED : active ? fx.tintOf(h.cli) : fx.mix(DIM, fx.tintOf(h.cli), 0.6), active);
    });
    // the boss: flashes white when hit, leans in to strike, crumbles on KO
    const hitFlash = (ev.type === 'hit' || ev.type === 'ko') && p > 0.45 && p < 0.62 && k < end;
    const lean = ev.type === 'strike' && k < end ? -Math.round(2 * Math.sin(Math.min(1, p / 0.5) * Math.PI)) : 0;
    const recoil = (ev.type === 'hit' || ev.type === 'ko') && p > 0.45 && k < end ? Math.round(2 * (1 - fx.ease.out((p - 0.45) / 0.55))) : 0;
    BOSS.forEach((row, ry) => [...row].forEach((ch, rx) => {
      if (ch === ' ') return;
      if (ko) {
        // each block falls on its own delay, with gravity, and fades into the floor
        const d = ((rx * 7 + ry * 13) % 11) / 22, u = Math.max(0, q * 1.4 - d), y = by + ry + u * u * 6;
        if (y > H - 1 || u >= 1) return;
        cv.put(bx + rx + (rx < 5 ? -u * 2 : u * 2), y, u > 0.2 ? '▪' : ch, fx.mix(BOSS_COL, DIM, Math.min(1, u * 1.2)));
        return;
      }
      cv.put(bx + rx + lean + recoil, by + ry, ch, hitFlash ? FLASH : ch === '◉' ? GOLD : BOSS_COL, ch === '◉');
    }));
    // the shot: a hero's fix flies right; a strike flies left
    if (k < end && (ev.type === 'hit' || ev.type === 'ko' || ev.type === 'strike')) {
      const row = by + 1 + Math.max(0, f.heroes.findIndex(h => h.id === ev.who?.id));
      const x0 = hx + 2 + (ev.who?.label || '').length + 1, x1 = bx - 1;
      if (ev.type === 'strike' && p < 0.55) {
        const s = fx.ease.inOut(p / 0.55), x = x1 - (x1 - x0) * s;
        for (let tr = 0; tr < 4; tr++) cv.put(x + tr, by + 2 + (row - by - 2) * s, tr ? '·' : '◀', fx.mix(RED, DIM, tr / 4));
      } else if (ev.type !== 'strike' && p < 0.45) {
        const s = fx.ease.inOut(p / 0.45), x = x0 + (x1 - x0) * s, col = ev.who ? fx.tintOf(ev.who.cli) : fx.ACCENT;
        for (let tr = 0; tr < 5; tr++) cv.put(x - tr, row + (by + 2 - row) * s, tr ? '━' : '▶', fx.mix(col, DIM, tr / 5));
      } else if (ev.type !== 'strike' && p < 0.9) {
        // the damage number floats up off the boss
        const u = (p - 0.45) / 0.45;
        cv.text(bx + 4, by - 1 - Math.round(u), ev.type === 'ko' ? 'K.O.' : '-1', fx.mix(ev.type === 'ko' ? GOLD : FLASH, DIM, u * u), true);
      }
    }
    // the caption under the fight
    const cap1 = k >= end
      ? (f.won ? '' : '✗ ' + f.boss.toLowerCase().replace(/^the /, 'the ') + ' got away. ' + (ev.text || ''))
      : ev.type === 'hit' ? '✓ ' + (ev.who?.label || 'The team') + "'s fix lands" + (ev.by && ev.by.id !== ev.who?.id ? ' · verified by ' + ev.by.label : '')
        : ev.type === 'strike' ? '✗ ' + f.boss.toLowerCase() + ' strikes back · ' + (ev.text || '')
          : ev.type === 'ko' ? '✦ final blow · ' + (ev.who?.label || 'The team') : '✗ ' + (ev.text || 'blocked');
    const room = cv.W - hx - 1, fit = t => t.length <= room ? t : t.split(' · ')[0].length <= room ? t.split(' · ')[0] : t.slice(0, room - 1) + '…';
    if (cap1) cv.text(hx, H - 2, fit(cap1), ev.type === 'strike' || !f.won && k >= end ? fx.mix(RED, SOFT, 0.3) : SOFT);
    // KO and loot
    if (ko) {
      const a = fx.ease.back(Math.min(1, (k - end) / 14)), title = 'K.O.', tx = Math.max(hx, bx + 3);
      if (a > 0.1) cv.text(tx, by + 2, title, fx.mix(DIM, GOLD, Math.min(1, a)), true);
      const tierCol = f.tier === 'LEGENDARY' ? GOLD : f.tier === 'EPIC' ? [190, 150, 255] : fx.ACCENT;
      let x = hx;
      f.loot.forEach((item, li) => {
        const u = Math.max(0, Math.min(1, (k - end - 16 - li * 6) / 10));
        const s = (li ? '· ' : '◆ ') + item + ' ';
        if (u <= 0 || x + s.length - 1 > cv.W - 1) { x = cv.W; return; }
        cv.text(x, H - 2 + Math.round((1 - fx.ease.out(u)) * 1), s, li ? fx.mix(DIM, SOFT, u) : fx.mix(DIM, tierCol, u), !li);
        x += s.length;
      });
    }
  });
}

async function run(ctx, { force = true } = {}) {
  const f = fight(ctx.engine?.log?.(ctx.cwd) || [], ctx.cfg?.profiles || [], { force });
  if (!f || !f.events.length) { ctx.print(ctx.c.gray('  No fight yet. Ask the team to fix something, then try /boss again.')); return; }
  await eggs.show(ctx, bossFrames(ctx.c?.fx, Math.min(ctx.stdout?.columns || 80, 90), f));
}

module.exports = { fight, bossFrames, run, nameFor, WORDS };
