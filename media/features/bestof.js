// Best of two on a package: who builds, who won and why, and a side-by-side summary.
(function () {
  'use strict';
  const esc = s => DC.api.esc(s);
  const name = s => (s ? esc(s.label) : 'No result');
  const mark = c => (c === 'passed' ? '<span class="bo-ok">passed</span>' : c === 'failed' ? '<span class="bo-bad">failed</span>' : '<span class="bo-no">no check</span>');
  DC.on('package', (p, state) => {
    const x = state.ext?.duel?.packages?.[p.index];
    if (!x) return '';
    const r = x.result, i = x.info;
    if (!i) return '<div class="pk-l">Best of two</div><div class="pk-t">Two models will build this package side by side.</div>';
    const win = r?.winner;
    const side = (t, s, o) => '<span class="bo-s' + (win === t ? ' win' : '') + '"><b>' + t + '</b> · ' + name(s) + '</span>';
    const head = '<div class="bo-vs">' + side('A', i.a) + '<span class="bo-x">vs</span>' + side('B', i.b) + '</div>';
    if (!r) return '<div class="pk-l">Best of two</div>' + head + (p.running ? '<div class="pk-t">Both are building in separate copies of the folder.</div>' : '');
    const row = (t, s) => '<tr class="' + (win === t ? 'win' : '') + '"><th scope="row">' + t + '</th><td>' + (s ? esc(s.files) + ' file' + (s.files === 1 ? '' : 's') : '—') + '</td><td>' + (s ? '<span class="bo-ok">+' + esc(s.add) + '</span> <span class="bo-bad">−' + esc(s.del) + '</span>' : '') + '</td><td>' + (s ? mark(s.check) : '') + '</td></tr>';
    return '<div class="pk-l">Best of two</div>' + head + '<div class="bo-w"><b>Winner: ' + esc(win) + '</b>' + (r.why ? ' — ' + esc(r.why) : '') + '</div>' +
      '<table class="bo-t"><tbody>' + row('A', r.sides[0]) + row('B', r.sides[1]) + '</tbody></table>';
  });
})();
