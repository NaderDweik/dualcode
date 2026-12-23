'use strict';
// Your DualCode progress: XP and a rank, a daily streak, and badges. Kept in the global store under 'cli.progress'.
// record() is called after every task, chat and quick reply and says what changed, so the session can celebrate it.

const RANKS = [
  [0, 'Prompt Kid'], [150, 'Vibe Coder'], [500, 'Commit Goblin'], [1200, 'Ship Lord'],
  [2500, 'Merge Wizard'], [5000, 'Multi-Model Menace'], [10000, 'Legend of the Terminal']
];
// Level n needs 40·n^1.6 XP in all; the rank follows total XP.
const levelOf = xp => { let n = 1; while (Math.round(40 * Math.pow(n, 1.6)) <= xp) n++; return n; };
const levelAt = n => (n <= 1 ? 0 : Math.round(40 * Math.pow(n - 1, 1.6)));
const rankOf = xp => RANKS.filter(([at]) => xp >= at).pop()[1];

const day = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const yesterday = d => day(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1));

// [id, name, how to get it, test(stats, event)]
const BADGES = [
  ['first', 'First Blood', 'finish your first task', s => s.tasks >= 1],
  ['ten', 'Double Digits', 'finish 10 tasks', s => s.tasks >= 10],
  ['fifty', 'Ship Shape', 'finish 50 tasks', s => s.tasks >= 50],
  ['hundred', 'Centurion', 'finish 100 tasks', s => s.tasks >= 100],
  ['chatty', 'Chatterbox', 'send 50 messages', s => s.chats + s.quick >= 50],
  ['owl', 'Night Owl', 'ship something between midnight and 5am', (s, e) => e.kind === 'task' && e.hour < 5],
  ['early', 'Early Bird', 'ship something before 7am', (s, e) => e.kind === 'task' && e.hour >= 5 && e.hour < 7],
  ['weekend', 'Weekend Warrior', 'ship on a Saturday or Sunday', (s, e) => e.kind === 'task' && (e.weekday === 0 || e.weekday === 6)],
  ['friday', 'Friday Deployer', 'ship on a Friday after 4pm', (s, e) => e.kind === 'task' && e.weekday === 5 && e.hour >= 16],
  ['streak3', 'On Fire', 'a 3-day streak', s => s.streak >= 3],
  ['streak7', 'Week Streak', 'a 7-day streak', s => s.streak >= 7],
  ['streak30', 'Unstoppable', 'a 30-day streak', s => s.streak >= 30],
  ['big', 'Big Diff Energy', 'change 20 files in one task', (s, e) => e.files >= 20],
  ['files100', 'Touch Grass Later', 'change 100 files in all', s => s.files >= 100],
  ['speed', 'Speedrun', 'finish a task in under a minute', (s, e) => e.kind === 'task' && e.ok && e.ms > 0 && e.ms < 60000],
  ['marathon', 'Marathon', 'a task that runs over 30 minutes', (s, e) => e.kind === 'task' && e.ms >= 1800000],
  ['team', 'Squad Goals', 'a task built by 3 or more models', (s, e) => (e.models || 0) >= 3],
  ['multi', 'Polyglot', 'use 3 different AI accounts', s => Object.keys(s.accounts || {}).length >= 3],
  ['comeback', 'Comeback Kid', 'ship right after a failed task', (s, e) => e.kind === 'task' && e.ok && s.lastFailed],
  ['frugal', 'Token Monk', 'finish a task on under 20k tokens', (s, e) => e.kind === 'task' && e.ok && e.tokens > 0 && e.tokens < 20000],
  ['holiday', 'Holiday Hacker', 'ship on a holiday', (s, e) => e.kind === 'task' && !!e.holiday],
  ['konami', 'Cheat Code', '↑↑↓↓←→←→BA', (s, e) => e.kind === 'konami'],
  ['jackpot', 'Jackpot', 'a task that lands on 777', (s, e) => !!e.jackpot]
];

const fresh = () => ({ xp: 0, tasks: 0, chats: 0, quick: 0, files: 0, ms: 0, tokens: 0, streak: 0, best: 0, lastDay: '', firstDay: '', days: [], hours: Array(24).fill(0), accounts: {}, badges: {}, lastFailed: false, aura: 0 });
function load(store) { const s = { ...fresh(), ...(store?.get?.('cli.progress', null) || {}) }; if (s.hours?.length !== 24) s.hours = Array(24).fill(0); return s; }

// Aura: a second score that only cares about vibes. It can go down.
const AURA = [
  [0, 'NPC', [130, 136, 150]],
  [1000, 'Main Character', [96, 165, 255]],
  [5000, 'Aura Farmer', [176, 124, 255]],
  [15000, 'Unbothered', [250, 204, 96]],
  [40000, 'Infinite Aura', null] // null = rainbow, drawn by the caller
];
const auraOf = n => { let r = AURA[0]; for (const a of AURA) if ((n || 0) >= a[0]) r = a; return { min: r[0], name: r[1], color: r[2], next: (AURA[AURA.indexOf(r) + 1] || [])[0] || 0 }; };
// Rainbow for Infinite Aura: a hue that drifts with time t (seconds).
const auraColor = (n, t = 0) => { const c = auraOf(n).color; if (c) return c; const h = (t * 0.15) % 1, f = k => Math.round(150 + 105 * Math.sin(2 * Math.PI * (h + k / 3))); return [f(0), f(1), f(2)]; };
function auraGain(e, s, streakUp, levelUp, won) {
  let g = 0;
  if (e.kind === 'task') g += e.ok ? 100 : -50;
  if (streakUp) g += Math.min(500, 50 * s.streak);
  g += 250 * won.length;
  if (levelUp) g += 500;
  if (e.jackpot) g += 777;
  return g;
}

// e: { kind: 'task'|'chat'|'quick'|'konami', ok, files, ms, tokens, models, accounts: [], holiday, jackpot, date }
// Returns { xp, gained, level, levelUp, rank, rankUp, streak, streakUp, badges: [[id, name, how]] , stats }.
function record(store, e = {}) {
  const s = load(store), d = e.date || new Date(), today = day(d);
  const before = { level: levelOf(s.xp), rank: rankOf(s.xp), streak: s.streak };
  let streakUp = false;
  if (e.kind !== 'konami') {
    if (s.lastDay !== today) { s.streak = s.lastDay === yesterday(d) ? s.streak + 1 : 1; streakUp = s.streak > 1; s.lastDay = today; if (!s.days.includes(today)) s.days = [...s.days, today].slice(-400); }
    if (!s.firstDay) s.firstDay = today;
    s.best = Math.max(s.best, s.streak);
    s.hours[d.getHours()]++;
  }
  if (e.kind === 'task') { s.tasks++; s.files += e.files || 0; }
  else if (e.kind === 'chat') s.chats++;
  else if (e.kind === 'quick') s.quick++;
  s.ms += e.ms || 0; s.tokens += e.tokens || 0;
  for (const a of e.accounts || []) s.accounts[a] = (s.accounts[a] || 0) + 1;
  let gained = e.kind === 'task' ? (e.ok ? 40 : 10) + Math.min(60, (e.files || 0) * 4) + Math.min(30, (e.models || 0) * 10) : e.kind === 'chat' ? 8 : e.kind === 'quick' ? 3 : 0;
  if (streakUp) gained += Math.min(50, s.streak * 5);
  const ev = { ...e, hour: d.getHours(), weekday: d.getDay() };
  const won = BADGES.filter(([id, , , test]) => !s.badges[id] && test(s, ev)).map(([id, name, how]) => [id, name, how]);
  for (const [id] of won) { s.badges[id] = today; gained += 25; }
  s.xp += gained;
  if (e.kind === 'task') s.lastFailed = !e.ok;
  const level = levelOf(s.xp), rank = rankOf(s.xp);
  const auraBefore = auraOf(s.aura).name, auraGained = auraGain(e, s, streakUp, level > before.level, won);
  s.aura = Math.max(0, (s.aura || 0) + auraGained);
  try { store?.update?.('cli.progress', s); } catch {}
  const auraRank = auraOf(s.aura).name;
  return { aura: s.aura, auraGained, auraRank, auraRankUp: auraRank !== auraBefore, xp: s.xp, gained, level, levelUp: level > before.level, rank, rankUp: rank !== before.rank, streak: s.streak, streakUp, badges: won, stats: s };
}

// The short tag for the status bar: "🔥 3 · Lv 4"
const tag = s => (s.lastDay ? [s.streak > 1 ? '🔥 ' + s.streak : '', 'Lv ' + levelOf(s.xp)].filter(Boolean).join(' · ') : '');
// How far into the current level: 0..1
const into = xp => { const n = levelOf(xp), a = levelAt(n), b = levelAt(n + 1); return b > a ? (xp - a) / (b - a) : 0; };

module.exports = { AURA, auraOf, auraColor, RANKS, BADGES, levelOf, levelAt, rankOf, load, record, tag, into, day };
