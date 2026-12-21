// Eco dial in the composer, plan estimate, and the saving line on final reports.
(function () {
  const esc = v => DC.api.esc(v);
  const OPTS = [
    ['max', 'Max', 'Best quality. Every step uses the model and effort you set.'],
    ['balanced', 'Balanced', 'Easy work runs on lighter effort and tiny packages are merged. Hard work keeps full strength.'],
    ['eco', 'Eco', 'Fewest tokens. The cheapest suitable model goes first and is upgraded only if a reviewer rejects its work.']
  ];
  const NAME = { max: 'Max', balanced: 'Balanced', eco: 'Eco' };
  const eco = s => s?.ext?.eco;

  DC.on('composer', state => {
    const e = eco(state);
    if (!e) return '';
    return '<div class="eco" role="radiogroup" aria-label="Spend per task"><span class="eco-l">Spend</span><span class="eco-seg">' +
      OPTS.map(([id, label, tip]) => '<button type="button" role="radio" class="eco-o" aria-checked="' + (e.dial === id) + '" data-dc="eco-set" data-v="' + id + '" title="' + esc(tip) + '">' + label + '</button>').join('') + '</span></div>';
  });

  DC.on('action:eco-set', el => { DC.api.post({ type: 'eco:set', value: el.dataset.v }); return true; });

  const line = (label, x) => '<span><b>' + esc(label) + '</b> ' + x.packages + ' package' + (x.packages === 1 ? '' : 's') + ' · ≈ ' + x.minutes + ' min' + '</span>';
  const pct = x => x.accounts.filter(a => a.pct != null).map(a => esc(a.account) + ' ≈ ' + a.pct + '% session').join(' · ');
  const brief = x => '≈ ' + x.minutes + ' min' + (pct(x) ? ' · ' + pct(x) : '');

  DC.on('plan', (entry, state) => {
    const e = eco(state), est = e?.estimate;
    if (!est) return '';
    const plans = DC.api.entries.filter(x => x.kind === 'plan');
    if (plans.at(-1) !== entry) return '';
    const c = est.current;
    const main = c.packages + ' package' + (c.packages === 1 ? '' : 's') + ' · ≈ ' + c.minutes + ' min' + (pct(c) ? ' · ' + pct(c) : '');
    const cmp = e.dial === 'max' ? 'Eco: ' + brief(est.eco) : e.dial === 'eco' ? 'Max: ' + brief(est.max) : 'Max: ' + brief(est.max) + ' · Eco: ' + brief(est.eco);
    return '<div class="eco-est" title="A rough guess from this folder\'s past tasks."><div>' + esc(main) + ' <span class="eco-tag">estimate</span></div><div class="eco-cmp">' + esc(cmp) + '</div></div>';
  });

  DC.on('report', (entry, state) => {
    const e = eco(state);
    if (!e?.runs?.length || !entry.t) return '';
    const run = e.runs.filter(r => r.at <= entry.t + 2000).at(-1);
    if (!run || entry.t - run.at > 120000 || run.dial === 'max' || !run.per) return '';
    const base = e.savings?.base, pct = base ? Math.round((1 - run.per / base) * 100) : 0;
    // Measured against this folder's own Max tasks; without that baseline only the dial is named.
    return '<div class="eco-line">' + NAME[run.dial] + (pct > 0 ? ' · ' + pct + '% fewer tokens per package than your Max tasks (' + e.savings.baseTasks + ')' : pct < 0 ? ' · ' + (-pct) + '% more tokens per package than your Max tasks' : '') + '</div>';
  });
})();
