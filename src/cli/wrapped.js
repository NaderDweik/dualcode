'use strict';
// DualCode Wrapped: your year (or all time) as a short full-screen story, then a card you can share.
// slides(stats) is pure; play() runs them on the alternate screen; card() draws the share card as SVG.

const fx = require('./fx');
const progress = require('./progress');

const HOUR_NAME = h => (h < 5 ? 'a 3am goblin' : h < 9 ? 'an early bird' : h < 12 ? 'a morning shipper' : h < 17 ? 'a daylight builder' : h < 21 ? 'a golden-hour coder' : 'a night owl');
const fmtNum = n => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e4 ? Math.round(n / 1e3) + 'k' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n));
const hours = ms => (ms >= 3600000 ? (ms / 3600000).toFixed(1) + ' hours' : Math.max(1, Math.round(ms / 60000)) + ' minutes');

function facts(s) {
  const peak = s.hours.indexOf(Math.max(...s.hours)), top = Object.entries(s.accounts || {}).sort((a, b) => b[1] - a[1]);
  return { peak, top, badges: Object.keys(s.badges || {}).length, level: progress.levelOf(s.xp), rank: progress.rankOf(s.xp) };
}

// Each slide: { kicker, big, sub, color } — big counts up from 0 when it is a number.
function slides(s, { year = new Date().getFullYear(), name = '' } = {}) {
  const f = facts(s);
  return [
    { kicker: 'DUALCODE WRAPPED ' + year, big: name ? name + "'s year" : 'your year', sub: 'in the terminal. press any key ›', color: [168, 140, 255] },
    { kicker: 'you shipped', big: s.tasks, sub: s.tasks === 1 ? 'task. the first of many.' : 'tasks with your AI team', color: [72, 199, 142] },
    { kicker: 'and touched', big: s.files, sub: 'files · ' + fmtNum(s.tokens) + ' tokens read', color: [96, 150, 255] },
    { kicker: 'you talked to the team', big: s.chats + s.quick, sub: 'times · ' + hours(s.ms) + ' of agents working for you', color: [222, 128, 92] },
    { kicker: 'you are', big: HOUR_NAME(f.peak), sub: 'most of your work lands around ' + String(f.peak).padStart(2, '0') + ':00', color: [250, 210, 110] },
    ...(f.top.length ? [{ kicker: 'your main teammate', big: f.top[0][0], sub: f.top.slice(1, 3).map(([a]) => a).join(' · ') || 'loyal.', color: [72, 199, 142] }] : []),
    { kicker: 'longest streak', big: s.best, sub: (s.best === 1 ? 'day' : 'days in a row') + ' · ' + f.badges + ' badge' + (f.badges === 1 ? '' : 's'), color: [255, 120, 90] },
    { kicker: 'final rank', big: f.rank, sub: 'level ' + f.level + ' · ' + fmtNum(s.xp) + ' XP', color: [200, 160, 255] }
  ];
}

// One frame of a slide at age a (seconds): centred lines for a W×H screen.
function frame(cap, slide, a, W, H, index, total) {
  const paint = (col, txt, bold) => (cap?.color ? (bold ? '\x1b[1m' : '') + fx.code(cap, col) + txt + '\x1b[39;22m' : txt);
  const centre = txt => ' '.repeat(Math.max(0, Math.floor((W - [...txt].length) / 2)));
  const k = fx.ease.out(Math.min(1, a / 0.6));
  const big = typeof slide.big === 'number' ? String(Math.round(slide.big * k)) : [...String(slide.big)].slice(0, Math.ceil(k * String(slide.big).length)).join('');
  const bigText = typeof slide.big === 'number' ? spaced(big) : String(big).toUpperCase();
  const dots = Array.from({ length: total }, (_, i) => (i === index ? '━━' : '──')).join(' ');
  const rows = Array(H).fill('');
  const mid = Math.floor(H / 2);
  rows[1] = centre(dots) + paint(fx.mix([44, 46, 58], slide.color, 0.6), dots);
  rows[mid - 2] = centre(slide.kicker) + paint([150, 160, 190], slide.kicker);
  rows[mid] = centre(bigText) + (cap?.color ? fx.gradient(cap, bigText, [fx.mix(slide.color, [255, 255, 255], 0.3), slide.color]) : bigText);
  if (a > 0.5) rows[mid + 2] = centre(slide.sub) + paint(fx.mix([44, 46, 58], [190, 195, 215], Math.min(1, (a - 0.5) * 3)), slide.sub);
  // A few drifting sparks in the slide's colour.
  for (let i = 0; i < Math.min(12, Math.floor(W / 8)); i++) {
    const y = 3 + Math.floor(((i * 7.3 + a * (1 + i % 3)) % (H - 5))), x = Math.floor((i * 37.7) % W);
    if (y !== mid && y !== mid - 2 && y !== mid + 2 && rows[y] === '') rows[y] = ' '.repeat(x) + paint(fx.mix([44, 46, 58], slide.color, 0.5), i % 2 ? '·' : '✦');
  }
  return rows;
}
const spaced = s => [...s].join(' ');

// Runs the story on the alternate screen. Any key: next slide; esc or q: leave. Resolves when done.
async function play({ stdin, stdout, cap }, list) {
  const W = stdout.columns || 80, H = Math.max(12, stdout.rows || 24);
  stdout.write('\x1b[?1049h\x1b[?25l');
  const raw = stdin.isTTY && !stdin.isRaw;
  if (raw) stdin.setRawMode(true);
  stdin.resume();
  let next = null, quit = false;
  const onKey = d => { const s = String(d); if (s === '\x1b' || s === 'q' || s === '\x03') quit = true; next?.(); };
  stdin.on('data', onKey);
  try {
    for (let i = 0; i < list.length && !quit; i++) {
      const t0 = Date.now();
      let wake = false;
      next = () => { wake = true; };
      while (!wake && !quit && Date.now() - t0 < 3800) {
        const rows = frame(cap, list[i], cap?.motion >= 2 ? (Date.now() - t0) / 1000 : 9, W, H, i, list.length);
        stdout.write(fx.SYNC_ON + '\x1b[H' + rows.map(r => r + '\x1b[K').join('\r\n') + fx.SYNC_OFF);
        await new Promise(r => setTimeout(r, 40));
      }
    }
  } finally {
    stdin.off('data', onKey);
    if (raw) stdin.setRawMode(false);
    stdin.pause();
    stdout.write('\x1b[?25h\x1b[?1049l');
  }
  return !quit;
}

// The share card as SVG (1200×630): the rank, three numbers, the streak, the badges.
function card(s, { year = new Date().getFullYear(), name = '' } = {}) {
  const f = facts(s), esc = t => String(t).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const stat = (x, n, label) => `<text x="${x}" y="360" class="n">${esc(n)}</text><text x="${x}" y="400" class="l">${esc(label)}</text>`;
  const medals = Object.keys(s.badges || {}).slice(0, 14).map((id, i) => `<circle cx="${92 + i * 46}" cy="520" r="16" fill="url(#g)" opacity="0.9"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#6096ff"/><stop offset=".5" stop-color="#a88cff"/><stop offset="1" stop-color="#de805c"/></linearGradient>
<radialGradient id="glow" cx=".85" cy=".1" r=".7"><stop offset="0" stop-color="#a88cff" stop-opacity=".35"/><stop offset="1" stop-color="#a88cff" stop-opacity="0"/></radialGradient>
<style>text{font-family:'JetBrains Mono','SF Mono',Menlo,monospace;fill:#e6e8f0}.k{font-size:22px;fill:#8a90a8;letter-spacing:4px}.r{font-size:64px;font-weight:700}.n{font-size:56px;font-weight:700}.l{font-size:20px;fill:#8a90a8}.s{font-size:22px;fill:#de805c}</style></defs>
<rect width="1200" height="630" rx="28" fill="#0e1016"/><rect width="1200" height="630" rx="28" fill="url(#glow)"/>
<rect x="2" y="2" width="1196" height="626" rx="27" fill="none" stroke="url(#g)" stroke-width="3"/>
<text x="72" y="104" class="k">DUALCODE WRAPPED ${year}${name ? ' · ' + esc(name.toUpperCase()) : ''}</text>
<text x="72" y="200" class="r" fill="url(#g)" style="fill:url(#g)">${esc(f.rank)}</text>
<text x="72" y="244" class="l">level ${f.level} · ${fmtNum(s.xp)} XP · ${esc(HOUR_NAME(f.peak))}</text>
${stat(72, s.tasks, 'tasks shipped')}${stat(372, s.files, 'files changed')}${stat(672, fmtNum(s.tokens), 'tokens read')}${stat(972, s.best, 'day streak')}
${medals}<text x="${Math.max(92 + Math.min(14, f.badges) * 46, 92)}" y="527" class="l">${f.badges} badge${f.badges === 1 ? '' : 's'}</text>
<text x="1128" y="590" class="s" text-anchor="end">dualcode · claude + codex + friends, one team</text>
</svg>`;
}

module.exports = { slides, frame, play, card, facts, HOUR_NAME };
