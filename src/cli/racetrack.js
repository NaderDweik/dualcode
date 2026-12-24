'use strict';
// The live race track for /race (Best of two): two lanes, one per model, on top of the run panel.
// Each car moves with its model's real work (every tool call and command pushes it forward, with a puff of exhaust),
// the road scrolls under it, and its last action rides beside it. When both builds are in, the cars cross the
// checkered line, the reviewer judges, and the winner's lane lights up with a trophy.
const tui = require('./tui');

// How far a lane has got: fast at first, slowing toward the line it only crosses when the build is in.
const target = (n, done) => (done ? 1 : Math.min(0.9, 0.9 * (1 - Math.exp(-n / 28))));

function create() {
  const st = { lanes: new Map(), judging: false, startedAt: 0 };
  const lane = id => { let l = st.lanes.get(id); if (!l) { l = { n: 0, x: 0, last: '', puffAt: 0 }; st.lanes.set(id, l); } return l; };
  return {
    // Every log entry while a run is on: tool calls and commands move the car of the model that made them.
    entry(e, now = Date.now()) {
      if (!e?.profile) { if (e?.kind === 'route' && e.phase === 'review' && !Number.isInteger(e.index) && st.lanes.size) st.judging = true; return; }
      if (e.kind === 'tool' || e.kind === 'command') { const l = lane(e.profile); l.n++; l.last = (e.kind === 'command' ? '$ ' : '') + String(e.text || '').replace(/\s+/g, ' '); l.puffAt = now; }
      if (e.kind === 'route' && e.phase === 'review' && !Number.isInteger(e.index) && st.lanes.size) st.judging = true;
    },
    reset() { st.lanes.clear(); st.judging = false; st.startedAt = 0; },
    // The race in view: the package being raced (duelInfo, no result yet) or the one that just finished.
    find(view) {
      const pk = view?.job?.workflow?.packages || [];
      return pk.find(p => p.duelInfo && !p.duelResult) || [...pk].reverse().find(p => p.duelInfo && p.duelResult) || null;
    },
    lines(view, { c, cols = 100, now = Date.now(), tint = () => s => s, color = true } = {}) {
      const pkg = this.find(view);
      if (!pkg) return [];
      const info = pkg.duelInfo, result = pkg.duelResult, over = !!result?.winner;
      if (!st.startedAt) st.startedAt = now;
      const W = tui.frameWidth(cols), nameW = Math.min(16, Math.max(...[info.a, info.b].map(s => tui.width(s.label || s.profile))) + 1);
      const statW = Math.max(14, Math.min(34, Math.floor(W * 0.28))), road = Math.max(16, W - 8 - nameW - statW);
      const secs = Math.floor((now - st.startedAt) / 1000), clock = Math.floor(secs / 60) + ':' + String(secs % 60).padStart(2, '0');
      const flag = color ? c.bold('🏁') : '#';
      const title = c.bold(' RACE ') + c.gray('· ' + tui.truncate(String(pkg.goal || '').replace(/\s+/g, ' '), Math.max(10, W - 30)));
      const out = ['  ' + flag + title + ' '.repeat(Math.max(1, W - 6 - tui.width(title) - clock.length)) + c.gray(clock)];
      const scroll = Math.floor(now / 90);
      for (const [tag, side] of [['A', info.a], ['B', info.b]]) {
        const tie = over && !!result.tie, l = lane(side.profile), win = over && !tie && result.winner === tag, lose = over && !tie && !win;
        l.x += (target(l.n, st.judging || over) - l.x) * 0.16; // eased, so the car glides instead of jumping
        const paint = tint(side.profile) || (s => s);
        const pos = Math.min(road - 1, Math.round(l.x * (road - 1)));
        let track = '';
        for (let i = 0; i < road; i++) {
          if (i === road - 1) { track += (Math.floor(now / 300) + (tag === 'A' ? 0 : 1)) % 2 ? '▚' : '▞'; continue; } // the checkered line
          if (i < pos) { const age = pos - i; track += age < 4 ? paint('━') : age < 10 ? paint(c.dim ? c.dim('━') : '━') : c.gray('─'); continue; }
          if (i === pos) { track += win ? c.yellow(c.bold('▶')) : paint(c.bold('▶')); continue; }
          track += (i + scroll) % 4 === 0 ? c.gray('·') : ' ';
        }
        // Exhaust: a short puff behind the car right after its model did something.
        const puff = now - l.puffAt < 450 && pos > 2 && !over;
        const name = tui.pad(side.label || side.profile, nameW);
        const stat = over ? (win ? c.yellow(c.bold('★ wins')) + c.gray(' · ' + l.n + ' steps') : tie ? c.bold('= tie') + c.gray(' · ' + l.n + ' steps') : c.gray(l.n + ' steps'))
          : st.judging ? c.gray(l.n + ' steps · in') : c.gray(l.n + ' steps') + (l.last ? c.gray(' · ') + tui.truncate(l.last, Math.max(4, statW - 10)) : '');
        out.push('  ' + c.bold(tag) + ' ' + (win ? c.yellow(c.bold(name)) : lose ? c.gray(name) : paint(name)) + ' ' + (puff ? c.gray('°') : ' ') + track + '  ' + tui.truncate(stat, statW));
      }
      if (over && result.tie) out.push('  ' + c.bold('= Tie') + c.gray(' — both built the same change; it landed once.'));
      else if (over) out.push('  ' + c.yellow('★ ' + (result.winner === 'A' ? info.a.label : info.b.label) + ' wins') + (result.why ? c.gray(' — ' + tui.truncate(result.why, Math.max(10, W - 30))) : ''));
      else if (st.judging) out.push('  ' + c.gray('Both builds are in. The reviewer is judging ' + '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'[Math.floor(now / 80) % 10]));
      return [...out, ''];
    }
  };
}

module.exports = { create, target };
