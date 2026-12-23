'use strict';
// /groupchat: the last run retold as the team's group chat. Each agent talks in its own voice,
// reviewers react to the work they approved, and the bubbles slide in one after another.
const fx = require('./fx');
const eggs = require('./eggs');

const DIM = [44, 46, 58];
// One line per CLI and phase, in the voice that CLI tends to have.
const VOICE = {
  claude: { plan: 'Let me think this through first.', work: "On it. I'll be careful with this one.", review: "I'll take a close look.", final: 'Doing one last pass.', direct: 'Good question. Thinking.' },
  codex: { plan: 'ok. planning.', work: 'ok.', review: 'checking.', final: 'final pass.', direct: 'on it.' },
  gemini: { plan: 'Plan coming right up!', work: "Let's build this!", review: 'Ooh, review time.', final: 'Last lap!', direct: 'Love this one!' },
  antigravity: { plan: 'Mapping the orbit.', work: 'Launching.', review: 'Scanning the hull.', final: 'Final approach.', direct: 'Liftoff.' },
  qwen: { plan: 'Happy to plan this.', work: 'Happy to help.', review: "I'll review it kindly.", final: 'One final check.', direct: 'Happy to help.' }
};
const voice = (cli, phase) => (VOICE[cli] || {})[phase] || VOICE.claude[phase] || 'On it.';
const clip = (s, n = 220) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// Log entries since the last request → chat messages {who, cli, side, text, react?}.
function thread(log = [], profiles = []) {
  let from = 0;
  for (let i = log.length - 1; i >= 0; i--) if (log[i].kind === 'user') { from = i; break; }
  const byId = id => profiles.find(p => p.id === id) || { id, label: id || 'Agent', cli: id };
  const name = p => p.label || p.id || 'Agent';
  const msgs = [], greeted = new Set();
  const say = (p, text, extra = {}) => msgs.push({ who: name(p), cli: p.cli, side: 'left', text: clip(text), ...extra });
  for (const e of log.slice(from)) {
    const p = byId(e.profile);
    if (e.kind === 'user') msgs.push({ who: 'You', cli: null, side: 'right', text: clip(e.text) });
    else if (e.kind === 'route') {
      // Each agent says hello once, in its own voice; the work itself comes with its step.
      if (greeted.has(e.profile)) continue;
      greeted.add(e.profile);
      say(p, voice(p.cli, e.phase || 'work'));
    } else if (e.kind === 'step' && e.phase === 'review' && /Verified/.test(e.text || '')) {
      // An approval is a reaction on the work it approved, not another bubble.
      const target = [...msgs].reverse().find(m => m.side === 'left' && m.who !== name(p) && !m.react);
      if (target) target.react = { who: name(p), cli: p.cli, ok: true };
      else say(p, e.text, { react: { who: name(p), cli: p.cli, ok: true } });
    } else if (e.kind === 'step') say(p, e.text);
    else if (e.kind === 'warn') say(p, e.text, { react: { who: 'check', cli: null, ok: false } });
    else if (e.kind === 'agent') say(p, e.text);
    else if (e.kind === 'result') msgs.push({ who: 'DualCode', cli: null, side: 'left', text: clip('✓ ' + (e.text || 'Done.')), done: true });
    else if (e.kind === 'blocked') msgs.push({ who: 'DualCode', cli: null, side: 'left', text: clip('⚠ ' + (e.text || 'Blocked.')), blocked: true });
    else if (e.kind === 'error') msgs.push({ who: 'DualCode', cli: null, side: 'left', text: clip(e.text), blocked: true });
  }
  return msgs;
}

function wrap(text, w) {
  const out = [];
  let line = '';
  for (let word of String(text).split(' ')) {
    while (word.length > w) { if (line) { out.push(line); line = ''; } out.push(word.slice(0, w)); word = word.slice(w); }
    if (!word) continue;
    if (!line) line = word;
    else if (line.length + 1 + word.length <= w) line += ' ' + word;
    else { out.push(line); line = word; }
  }
  if (line) out.push(line);
  return out.length ? out : [''];
}
const tint = m => m.side === 'right' ? fx.ACCENT : m.done ? fx.GREEN : m.blocked ? fx.AMBER : fx.tintOf(m.cli);

// Bubbles that fit in `rows`, newest at the bottom, sliding in one after another (≤ 6 s in all).
function chatFrames(cap, cols = 80, msgs = [], rows = 24) {
  const W = Math.max(10, cols - 1), maxW = Math.max(20, Math.min(W - 4, W < 64 ? W - 8 : Math.round(W * 0.6)));
  const boxes = msgs.map(m => {
    const body = wrap(m.text, maxW - 4).slice(0, 5);
    if (wrap(m.text, maxW - 4).length > 5) body[4] = body[4].slice(0, maxW - 5) + '…';
    const chip = m.react ? (m.react.ok ? '✓ ' : '✗ ') + m.react.who : '';
    const bw = Math.min(maxW, Math.max(m.who.length + 7, chip.length + 6, ...body.map(l => l.length + 4)));
    return { m, body, chip, bw, h: body.length + 2 };
  });
  // Keep the newest that fit, with one row between bubbles and one for "… N earlier".
  const room = Math.max(4, rows - 4);
  let used = 0, first = boxes.length;
  while (first > 0 && used + boxes[first - 1].h + (used ? 1 : 0) <= room - (first > 1 ? 1 : 0)) used += boxes[--first].h + (used ? 1 : 0);
  const shown = boxes.slice(first), skipped = first, top = skipped ? 1 : 0, h = top + used;
  const n = shown.length, gap = n > 1 ? Math.min(0.35, 4.6 / n) : 0, slide = 0.4;
  const end = (n - 1) * gap + slide + 0.5;
  return eggs.frames(cap, cols, Math.max(1, h), Math.ceil(end * 30), (cv, t) => {
    if (skipped) cv.text(2, 0, '… ' + skipped + ' earlier', fx.GREY);
    let y = top;
    shown.forEach((b, i) => {
      const start = i * gap, p = Math.max(0, Math.min(1, (t - start) / slide)), e = fx.ease.out(p);
      const left = b.m.side === 'left', col = tint(b.m);
      const x0 = left ? 2 : W - 2 - b.bw;
      if (p <= 0) {
        // The typing dots just before an agent speaks.
        if (left && t > start - 0.3) cv.text(x0, y, '● ● ●', (k) => fx.mix(DIM, col, 0.4 + 0.6 * fx.breath(t * 3 + k)));
        y += b.h + 1; return;
      }
      const x = x0 + Math.round((1 - e) * 10 * (left ? -1 : 1)), c = fx.mix(DIM, col, e), body = fx.mix(DIM, fx.WHITE, e);
      const head = '╭─ ' + b.m.who + ' ';
      cv.text(x, y, head + '─'.repeat(Math.max(0, b.bw - head.length - 1)) + '╮', c);
      cv.text(x + 3, y, b.m.who, c, true);
      b.body.forEach((l, k) => { cv.put(x, y + 1 + k, '│', c); cv.text(x + 2, y + 1 + k, l, body); cv.put(x + b.bw - 1, y + 1 + k, '│', c); });
      const by = y + b.h - 1;
      cv.text(x, by, '╰' + '─'.repeat(b.bw - 2) + '╯', c);
      // The reaction lands a beat after the bubble, with a small pop.
      const rp = Math.max(0, Math.min(1, (t - start - slide - 0.15) / 0.3));
      if (b.chip && rp > 0) {
        const rc = b.m.react.ok ? fx.GREEN : fx.RED, who = b.m.react.cli ? fx.tintOf(b.m.react.cli) : rc;
        const cx = x + b.bw - 2 - b.chip.length - 1;
        const cc = fx.mix(DIM, who, Math.min(1, fx.ease.back(rp)));
        [...(' ' + b.chip + ' ')].forEach((ch, k) => cv.put(cx - 1 + k, by, ch, cc));
        cv.put(cx, by, b.chip[0], fx.mix(DIM, rc, rp), true);
      }
      y += b.h + 1;
    });
  });
}

async function run(ctx) {
  const msgs = thread(ctx.engine?.log?.(ctx.cwd) || [], ctx.cfg?.profiles || []);
  if (!msgs.some(m => m.side === 'left')) { ctx.print(ctx.c.gray('  No run yet. Ask the team for something, then try /groupchat again.')); return; }
  await eggs.show(ctx, chatFrames(ctx.c?.fx, eggs.width ? eggs.width(ctx) : (ctx.stdout?.columns || 80), msgs, ctx.stdout?.rows || 24));
}

module.exports = { thread, chatFrames, run, VOICE };
