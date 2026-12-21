// Tokens: breakdown in reports, budget chip and live meter, usage forecast, team scorecard.
(function () {
  'use strict';
  const esc = s => DC.api.esc(s), post = m => DC.api.post(m); // DC.api is filled after feature scripts load
  const ext = () => DC.api.state?.ext?.tokens;
  const fmt = n => n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k' : String(Math.round(n || 0));
  const SEG = [['fresh', 'Fresh input', 'tk-c1'], ['cacheRead', 'Cache reads', 'tk-c2'], ['cacheWrite', 'Cache writes', 'tk-c3'], ['output', 'Output', 'tk-c4']];

  // ——— token breakdown (final report and history) ———
  function breakdown(c) {
    const b = c?.breakdown;
    if (!b) return '';
    const sum = SEG.reduce((a, [k]) => a + (b[k] || 0), 0);
    if (!sum) return '';
    return '<div class="tk-bd"><div class="ch-h">Tokens</div>' +
      '<div class="tk-bar" role="img" aria-label="' + esc(SEG.map(([k, n]) => n + ' ' + fmt(b[k])).join(', ')) + '">' + SEG.map(([k, , c]) => b[k] ? '<i class="' + c + '" style="flex:' + b[k] + '"></i>' : '').join('') + '</div>' +
      '<ul class="tk-legend">' + SEG.map(([k, n, c]) => '<li><span class="tk-dot ' + c + '"></span><span class="n">' + n + '</span><span class="v">' + fmt(b[k]) + '</span></li>').join('') + '</ul>' +
      '<div class="tk-line">Cache hit rate <b>' + Math.round((b.hit || 0) * 100) + '%</b></div>' +
      (b.top?.length ? '<div class="tk-top"><div class="tk-sub">Costliest steps</div>' + b.top.map(t => '<div class="tk-step"><span>' + esc(t.label) + '</span><span class="num">' + fmt(t.tokens) + '</span></div>').join('') + '</div>' : '') + '</div>';
  }
  DC.on('report', e => breakdown(e.cost));
  DC.on('history', h => breakdown(h.cost));

  // ——— budget chip, popover and live meter ———
  let open = false, custom = '';
  const PRESETS = [0, 5, 10, 20];
  function chipLabel(x) {
    const on = Object.entries(x.caps || {}).filter(([id, v]) => v > 0 && x.accounts.some(a => a.id === id));
    return on.length === 0 ? 'Off' : on.map(([id, v]) => (on.length > 1 ? x.accounts.find(a => a.id === id).name + ' ' : '') + v + '%').join(' · ');
  }
  DC.on('composer', () => {
    const x = ext();
    if (!x?.accounts?.length) return '';
    const rows = x.accounts.map(a => {
      const cur = x.caps?.[a.id] || 0, isCustom = cur && !PRESETS.includes(cur);
      return '<div class="tk-row" role="group" aria-label="' + esc(a.name) + ' cap"><div class="tk-who">' + esc(a.name) + '</div><div class="tk-opts">' +
        PRESETS.map(v => '<button class="tk-opt" data-dc="tk-cap" data-acct="' + esc(a.id) + '" data-val="' + v + '" aria-pressed="' + (cur === v) + '">' + (v ? v + '%' : 'Off') + '</button>').join('') +
        '<label class="tk-custom' + (isCustom ? ' on' : '') + '"><span class="sr">Custom cap in percent</span><input type="number" min="1" max="100" inputmode="numeric" placeholder="Custom" data-tk-custom="' + esc(a.id) + '" value="' + (isCustom ? cur : custom) + '"></label></div></div>';
    }).join('');
    return '<div class="tk-wrap"><button class="tk-chip' + (chipLabel(x) !== 'Off' ? ' on' : '') + '" data-dc="tk-toggle" aria-haspopup="dialog" aria-expanded="' + open + '"><span class="rl">Budget</span><span class="rv">' + esc(chipLabel(x)) + '</span></button>' +
      (open ? '<div class="tk-pop" role="dialog" aria-label="Budget for the next task"><div class="tk-title">Budget for the next task</div><div class="tk-help">Stop when the task has used this much of an account\'s Current session.</div>' + rows + '</div>' : '') + '</div>';
  });
  function setCap(id, v) {
    const x = ext();
    if (!x) return;
    x.caps = { ...(x.caps || {}) };
    if (v > 0) x.caps[id] = v; else delete x.caps[id];
    post({ type: 'budget:set', caps: x.caps });
    DC.api.render();
  }
  DC.on('action:tk-toggle', () => { open = !open; DC.api.render(); if (open) document.querySelector('.tk-opt[aria-pressed="true"], .tk-opt')?.focus(); return true; });
  DC.on('action:tk-cap', el => { setCap(el.dataset.acct, Number(el.dataset.val)); document.querySelector('.tk-opt[data-acct="' + CSS.escape(el.dataset.acct) + '"][data-val="' + el.dataset.val + '"]')?.focus(); return true; });
  document.addEventListener('change', e => {
    const id = e.target?.dataset?.tkCustom;
    if (!id) return;
    const v = Math.round(Number(e.target.value));
    custom = '';
    setCap(id, v >= 1 && v <= 100 ? v : 0);
  });
  document.addEventListener('keydown', e => { if (open && e.key === 'Escape') { open = false; DC.api.render(); document.querySelector('.tk-chip')?.focus(); } });
  document.addEventListener('click', e => { if (open && !e.target.closest('.tk-wrap')) { open = false; DC.api.render(); } });
  DC.on('taskActions', () => {
    const b = ext()?.budget;
    if (!b?.length) return '';
    return '<div class="tk-live" role="status">' + b.map(s => '<div class="tk-l"><span>Budget · ' + esc(s.name) + ' ' + s.used + '% of ' + s.cap + '%</span><span class="tk-m' + (s.used >= s.cap ? ' full' : s.used >= s.cap * .8 ? ' high' : '') + '"><i style="width:' + Math.min(100, s.used / s.cap * 100) + '%"></i></span></div>').join('') + '</div>';
  });

  // ——— forecast and scorecard (Usage tab) ———
  function day(t) {
    const d = new Date(t);
    return d.toLocaleDateString(undefined, { weekday: 'short' }) + ' ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  function spark(points) {
    if (points.length < 2) return '';
    const t0 = points[0][0], span = points.at(-1)[0] - t0 || 1, W = 120, Hh = 22;
    const lo = Math.min(...points.map(p => p[1])), hi = Math.max(lo + 2, ...points.map(p => p[1])); // scaled to the recent range so the slope reads
    const xy = points.map(([t, u]) => ((t - t0) / span * W).toFixed(1) + ',' + (Hh - 2 - (u - lo) / (hi - lo) * (Hh - 4)).toFixed(1));
    return '<svg class="tk-spark" viewBox="0 0 ' + W + ' ' + Hh + '" preserveAspectRatio="none" aria-hidden="true"><polygon points="0,' + Hh + ' ' + xy.join(' ') + ' ' + W + ',' + Hh + '"/><polyline points="' + xy.join(' ') + '"/></svg>';
  }
  function forecast(x) {
    const accts = (x.forecast || []).filter(a => a.windows.length);
    if (!accts.length) return '';
    return '<div class="section-head"><h2>Forecast</h2><span class="hint">Pace of the last 2 hours</span></div>' + accts.map(a =>
      '<div class="tk-fc"><div class="tk-fc-h">' + esc(a.name) + '</div>' + a.windows.map(w =>
        '<div class="tk-w"><div class="tk-w-t"><span>' + esc(w.label) + '</span><span class="tk-say' + (w.state === 'full' ? ' warn' : '') + '">' +
        (w.state === 'full' ? 'At this pace: full around ' + esc(day(w.at)) : w.state === 'safe' ? 'On pace to reset before it fills' : 'Not enough data yet') + '</span></div>' + spark(w.points || []) + '</div>').join('') + '</div>').join('');
  }
  function scorecard(x) {
    const s = x.score;
    if (!s?.rows?.length) return '';
    return '<div class="section-head"><h2>Team scorecard</h2><span class="hint">Packages in this folder</span></div>' +
      '<table class="table tk-table"><thead><tr><th>Model</th><th>Pkgs</th><th>1st try</th><th>Retries</th><th>Min</th><th>Tokens</th></tr></thead><tbody>' +
      s.rows.map(r => '<tr><td>' + esc(r.label) + '</td><td>' + r.n + '</td><td>' + r.pass + '%</td><td>' + r.retries + '</td><td>' + r.minutes + '</td><td>' + fmt(r.tokens) + '</td></tr>').join('') + '</tbody></table>' +
      s.suggestions.map(g => '<div class="tk-sug"><span>' + esc(g.text) + '</span><button class="btn" data-dc="tk-first" data-id="' + esc(g.id) + '">Make first</button></div>').join('');
  }
  DC.on('usage', () => { const x = ext(); return x ? forecast(x) + scorecard(x) : ''; });
  // Same message the Team tab sends: the four built-in roles with their efforts.
  DC.on('action:tk-first', el => {
    const st = DC.api.state, chains = { ...st.chains }, id = el.dataset.id;
    chains.worker = [id, ...(chains.worker || []).filter(x => x !== id)];
    st.chains = chains;
    const roles = {};
    for (const r of Object.keys(chains).filter(r => !r.startsWith('custom:'))) roles[r] = chains[r].map(p => st.efforts?.[r]?.[p] ? { profile: p, effort: st.efforts[r][p] } : p);
    post({ type: 'setRoles', roles });
    DC.api.toast(DC.api.label(id) + ' is now the first worker.');
    DC.api.render();
    return true;
  });
})();
