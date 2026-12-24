'use strict';
// /race: two models build the same task in their own git worktrees (the engine's "Best of two"),
// then the result is shown side by side and the winner goes on a leaderboard kept in the global store.

const KEY = 'cli.race';

// Every finished duel in a job: { goal, a, b, winner: 'A'|'B', why, by, sides: [sideA, sideB] }.
function results(job) {
  return (job?.workflow?.packages || []).filter(p => p.duelResult && p.duelResult.winner)
    .map(p => ({ goal: String(p.goal || ''), ...p.duelResult }));
}

const name = (r, tag) => (tag === 'A' ? r.a : r.b)?.label || (tag === 'A' ? r.a : r.b)?.profile || tag;

// Adds a set of results to the board and returns the new board.
function record(store, list) {
  const board = { races: 0, models: {}, ...(store.get(KEY, {}) || {}) };
  board.models = { ...board.models };
  for (const r of list) {
    board.races++;
    for (const tag of ['A', 'B']) {
      const m = name(r, tag), row = { w: 0, l: 0, t: 0, ...board.models[m] };
      // The same change from both sides is a tie: nobody won or lost it.
      if (r.tie) row.t++; else if (r.winner === tag) row.w++; else row.l++;
      board.models[m] = row;
    }
  }
  if (list.length) store.update(KEY, board);
  return board;
}

// Rows sorted by wins, then by win rate.
function standings(board) {
  return Object.entries(board?.models || {}).map(([model, r]) => ({ model, w: r.w || 0, l: r.l || 0, t: r.t || 0, rate: (r.w || 0) / Math.max(1, (r.w || 0) + (r.l || 0)) }))
    .sort((x, y) => y.w - x.w || y.rate - x.rate || x.model.localeCompare(y.model));
}

function leaderboard(c, board) {
  const rows = standings(board);
  if (!rows.length) return [c.gray('  No races yet. ') + 'Try ' + c.bold('/race add a dark mode toggle') + c.gray(' — two models build it, the better one lands.')];
  const wide = Math.max(...rows.map(r => r.model.length), 5);
  const out = [c.bold('  Leaderboard') + c.gray('  ·  ' + board.races + ' race' + (board.races === 1 ? '' : 's')), ''];
  rows.forEach((r, i) => {
    const medal = ['🥇', '🥈', '🥉'][i] || '  ';
    const bar = '█'.repeat(Math.round(r.rate * 12)).padEnd(12, '·');
    out.push('  ' + medal + ' ' + r.model.padEnd(wide) + '  ' + (i === 0 ? c.yellow(bar) : c.gray(bar)) + '  ' + c.bold(String(r.w)) + c.gray(' won · ' + r.l + ' lost · ' + (r.t ? r.t + ' tied · ' : '') + Math.round(r.rate * 100) + '%'));
  });
  return out;
}

// One finished race as two cards side by side.
function card(c, r, cols = 80) {
  const w = Math.max(24, Math.min(38, Math.floor((cols - 6) / 2)));
  const side = tag => {
    const s = r.sides?.[tag === 'A' ? 0 : 1], win = !r.tie && r.winner === tag;
    const head = (win ? '★ ' : '  ') + tag + ' · ' + name(r, tag);
    const body = s ? [s.files + ' file' + (s.files === 1 ? '' : 's') + '  +' + (s.add || 0) + ' −' + (s.del || 0), 'check ' + s.check] : ['did not finish', ''];
    return [head, ...body].map(t => t.slice(0, w - 2).padEnd(w - 2)).map((t, i) => i === 0 ? (win ? c.yellow(c.bold(t)) : c.bold(t)) : c.gray(t));
  };
  const A = side('A'), B = side('B'), line = '─'.repeat(w);
  const out = [c.gray('  ' + line + '   ' + line)];
  for (let i = 0; i < A.length; i++) out.push('  ' + A[i] + '  ' + c.gray(' │ ') + ' ' + B[i]);
  out.push(c.gray('  ' + line + '   ' + line));
  out.push(r.tie ? '  ' + c.bold('= Tie') + c.gray(' — both built the same change; it landed once.') : '  ' + c.yellow('★ ' + name(r, r.winner) + ' wins') + (r.why ? c.gray(' — ' + r.why.slice(0, cols - 20)) : ''));
  return out;
}

async function run(ctx, arg) {
  const { c, print, store } = ctx;
  const task = String(arg || '').trim();
  if (!task || task === 'board') { print(['', ...leaderboard(c, store.get(KEY, {})), '']); return; }
  if (task === 'reset') { store.update(KEY, { races: 0, models: {} }); print([c.gray('  Leaderboard cleared.')]); return; }
  print(['', c.bold('  🏁 Race') + c.gray('  ·  two models build this in separate worktrees; the better build lands.'),
    c.yellow('  ! A race uses about twice the tokens of a normal run.'), '']);
  const before = ctx.engine.view(ctx.cwd).job?.startedAt;
  await ctx.exec('run', task, { duel: true });
  // Nothing started (you kept the open task, or cancelled): no race to report.
  if (ctx.engine.view(ctx.cwd).job?.startedAt === before) return;
  let list = [];
  try { list = results(ctx.engine.view(ctx.cwd).job); } catch {}
  if (!list.length) { print([c.gray('  No race happened — the task had no code package to build twice, or only one provider is set up.')]); return; }
  const cols = (typeof ctx.cols === 'function' ? ctx.cols() : ctx.cols) || 80;
  for (const r of list) print(['', c.gray('  ' + r.goal.slice(0, cols - 4)), ...card(c, r, cols)]);
  const board = record(store, list);
  print(['', ...leaderboard(c, board), '']);
}

module.exports = { KEY, results, record, standings, leaderboard, card, run };
