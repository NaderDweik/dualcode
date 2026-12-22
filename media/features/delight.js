// Visibility and delight: live team map, task replay and export, and the completion moment.
(function () {
  'use strict';
  const A = () => DC.api, $ = id => document.getElementById(id);
  const TONES = ['claude', 'codex', 'gemini'];
  const toneOf = id => { const cli = A().state?.profiles.find(p => p.id === id)?.cli; return cli === 'antigravity' ? 'gemini' : TONES.includes(cli) ? cli : 'other'; };
  const nameOf = id => A().label(id) || '';
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const ext = s => s?.ext?.delight || { lead: null, pk: {} };
  const CHECK = 'M-5.5 .5l3.5 3.5 7.5-8';

  // ——— team map ———
  let mapOn = false;
  const W = 280, COLS = 4, GAP = 70;
  function node(x, y, tone, cls, inner, label, aria, i) {
    return '<g class="dl-n t-' + tone + ' ' + cls + '" transform="translate(' + x + ' ' + y + ')"' + (i != null ? ' tabindex="0" role="button" data-dc="dl-node" data-i="' + i + '"' : '') + ' aria-label="' + A().esc(aria) + '"><title>' + A().esc(aria) + '</title>' +
      (cls.includes('run') ? '<circle class="ring" r="15" style="animation-delay:-' + (Date.now() % 2200) + 'ms"/>' : '') + '<circle class="disc" r="15"/>' + inner +
      (label ? '<text class="lbl" y="29" text-anchor="middle">' + A().esc(cut(label, 12)) + '</text>' : '') + '</g>';
  }
  function mapHtml(state) {
    const pk = state.job?.workflow?.packages || [], d = ext(state), n = pk.length;
    if (!n) return '';
    const cols = Math.min(n, COLS), cell = W / cols, rows = Math.ceil(n / cols), H = 92 + (rows - 1) * GAP + 36, lx = W / 2, now = Date.now();
    const lead = d.lead?.profile, leadRun = state.running && !pk.some(p => p.running);
    const edges = [], nodes = [], used = new Set(lead ? [toneOf(lead)] : []);
    pk.forEach((p, i) => {
      const x = cell * ((i % cols) + .5), y = 92 + Math.floor(i / cols) * GAP, x0 = lx, y0 = 38, m = d.pk[i] || {};
      const prof = p.running ? (m.run === 'review' ? m.review?.profile : m.work?.profile) || p.by : p.by || m.work?.profile;
      const tone = prof ? toneOf(prof) : 'idle', done = p.verified || p.status === 'done';
      if (prof) used.add(tone);
      const go = m.work && now - m.work.at < 1800;
      edges.push('<path class="dl-e' + (p.running ? ' on' : '') + (go ? ' go' : '') + '" pathLength="100" d="M' + x0 + ' ' + y0 + 'C' + x0 + ' ' + (y0 + 26) + ' ' + x + ' ' + (y - 40) + ' ' + x + ' ' + (y - 15) + '"' + (go ? ' style="animation-delay:-' + (now - m.work.at) + 'ms"' : '') + '/>');
      const cls = (p.running ? 'run ' : '') + (done ? 'ok ' : '') + (p.failures && !done ? 'redo ' : '') + (prof ? '' : 'idle');
      const state2 = done ? 'verified' : p.running ? (m.run === 'review' ? 'in review' : 'building') : p.status === 'review' ? 'waiting for review' : p.failures ? 'being reworked' : 'waiting';
      nodes.push(node(x, y, tone, cls.trim(), done ? '<path class="ck" d="' + CHECK + '"/>' : '<text class="nm" y="4" text-anchor="middle">' + (i + 1) + '</text>', prof ? nameOf(prof) : '', 'Package ' + (i + 1) + ', ' + p.goal + ', ' + (prof ? nameOf(prof) + ', ' : '') + state2, i));
      const rv = m.review || (p.status === 'review' || done ? { profile: '' } : null);
      if (rv && (m.review || p.status === 'review' || (done && p.notes?.length))) {
        const rt = rv.profile ? toneOf(rv.profile) : 'other', rrun = p.running && m.run === 'review', sx = x + 19, sy = y + 13;
        if (rv.profile) used.add(rt);
        edges.push('<path class="dl-e sat' + (rrun ? ' on' : '') + (m.review && now - m.review.at < 1800 ? ' go' : '') + '" pathLength="100" d="M' + (x + 11) + ' ' + (y + 10) + 'L' + (sx - 3) + ' ' + (sy - 2) + '"/>');
        nodes.push('<g class="dl-s t-' + rt + (rrun ? ' run' : '') + '" transform="translate(' + sx + ' ' + sy + ')"><title>' + A().esc((rv.check ? 'Check' : 'Review') + (rv.profile ? ' · ' + nameOf(rv.profile) : '')) + '</title>' + (rrun ? '<circle class="ring" r="5" style="animation-delay:-' + (Date.now() % 2200) + 'ms"/>' : '') + '<circle class="disc" r="5"/>' + (done ? '<path class="ck" d="M-2 0l1.4 1.5 2.8-3.2" />' : '') + '</g>');
      }
    });
    const lt = lead ? toneOf(lead) : 'other';
    const top = node(lx, 22, lt, leadRun ? 'run lead' : 'lead', '<text class="nm" y="4" text-anchor="middle">L</text>', '', 'Lead' + (lead ? ', ' + nameOf(lead) : ''), null).replace('</g>', '<text class="lbl" x="22" y="4">' + A().esc(cut(lead ? nameOf(lead) : 'Lead', 18)) + '</text></g>');
    const legend = [...used].map(t => '<span class="t-' + t + '"><i></i>' + { claude: 'Claude', codex: 'Codex', gemini: 'Google', other: 'Other' }[t] + '</span>').join('');
    return '<div class="dl-map-wrap"><svg class="dl-map" viewBox="0 0 ' + W + ' ' + H + '" role="group" aria-label="Team map: the lead and ' + n + ' package' + (n === 1 ? '' : 's') + '">' + edges.join('') + top + nodes.join('') + '</svg>' + (legend ? '<div class="dl-leg" aria-hidden="true">' + legend + '</div>' : '') + '</div>';
  }
  DC.on('taskActions', (job, state) => (job.workflow?.packages?.length ? '<button class="btn" type="button" data-dc="dl-map" aria-pressed="' + mapOn + '" title="Show the team as a map">Map</button>' : ''));
  DC.on('render', state => {
    const el = $('task');
    if (!el) return;
    el.querySelectorAll('.dl-map-wrap').forEach(x => x.remove());
    const on = mapOn && !el.hidden && !!state.job?.workflow?.packages?.length;
    el.classList.toggle('dl-on', on);
    if (!on) return;
    const at = el.querySelector('.task-actions');
    at?.insertAdjacentHTML('beforebegin', mapHtml(state));
  });
  DC.on('action:dl-map', () => { mapOn = !mapOn; A().render(); document.querySelector('[data-dc="dl-map"]')?.focus(); return true; });
  DC.on('action:dl-node', el => {
    const i = el.dataset.i;
    mapOn = false; A().render();
    const head = document.querySelector('.pk[data-i="' + i + '"] .pk-head');
    if (head) { if (head.getAttribute('aria-expanded') !== 'true') head.click(); head.focus(); head.scrollIntoView({ block: 'nearest' }); }
    return true;
  });
  document.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.dl-n[data-dc]')) { e.preventDefault(); e.target.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
  });

  // ——— replay and export ———
  const key = el => (el.dataset.id ? { id: el.dataset.id } : { at: Number(el.dataset.at) });
  const acts = (attrs, state, extra) => '<div class="dl-acts"><button class="btn" type="button" data-dc="dl-replay" ' + attrs + ' title="Play the task back at 8× speed">Replay</button>' +
    '<button class="btn" type="button" data-dc="dl-export" ' + attrs + ' title="Save a single HTML file with the whole story">Export report…</button>' + (extra || '') + '</div>';
  DC.on('history', h => (h.mode === 'workflow' ? acts('data-id="' + A().esc(h.id) + '"') : ''));
  const played = new Set();
  DC.on('report', (e, state) => {
    if (!e.id) return '';
    const fresh = !played.has(e.id) && Date.now() - e.t < 8000;
    played.add(e.id);
    const f = fresh ? ' fresh' : '';
    const clear = state.ext?.delight?.hasEdits ? '<button class="link" type="button" data-dc="dl-clear" title="Remove the model colors from the editor gutter">Clear edit colors</button>' : '';
    if (e.kind === 'blocked') return (fresh ? '<i class="dl-calm fresh" hidden></i>' : '') + acts('data-at="' + e.t + '"', state, clear);
    const pk = (state.job?.workflow?.packages || []).filter(p => p.verified || p.status === 'done').slice(0, 12);
    const list = pk.length ? '<ol class="dl-done' + f + '" aria-label="Verified packages">' + pk.map((p, i) => '<li style="--i:' + i + '"><svg viewBox="-8 -8 16 16" aria-hidden="true"><circle r="7.5"/><path d="' + CHECK + '" transform="scale(.82)"/></svg><span>' + A().esc(cut(p.goal, 90)) + '</span></li>').join('') + '</ol>' : '';
    return list + acts('data-at="' + e.t + '"', state, clear);
  });
  DC.on('action:dl-clear', () => { A().post({ type: 'clearEditColors' }); A().toast('Edit colors cleared'); return true; });
  DC.on('action:dl-export', el => { A().post({ type: 'exportReport', ...key(el) }); return true; });
  DC.on('action:dl-replay', el => { A().post({ type: 'replay', ...key(el) }); return true; });

  let rp = null, timer = 0, root = null;
  const clk = ms => { const s = Math.round(ms / 1000); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
  function row(e) {
    const who = e.profile ? '<span class="dl-who">' + A().esc(nameOf(e.profile)) + '</span>' : '', k = e.kind;
    const body = k === 'command' ? '<code>$ ' + A().esc(e.text) + '</code>' : k === 'agent' || k === 'result' || k === 'blocked' ? '<div class="body">' + A().markdown(e.text || '') + '</div>' : A().esc(e.text || '');
    return '<li class="dl-r k-' + A().esc(k) + '">' + (k === 'user' ? '<span class="dl-who">You</span>' : who) + body + '</li>';
  }
  const ICON = { play: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 2.8v10.4L13 8z"/></svg>', pause: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 3h3v10H4zM9 3h3v10H9z"/></svg>' };
  function shell() {
    root.innerHTML = '<div class="dl-rp-h"><b>Replay</b><span class="dl-rp-g">' + A().esc(cut(rp.goal, 80)) + '</span><button class="dl-x" type="button" data-dc="dl-rp-close" aria-label="Exit replay">✕</button></div>' +
      '<div class="dl-rp-c"><button class="btn dl-pp" type="button" data-dc="dl-rp-play"></button><input class="dl-rp-s" type="range" min="0" max="' + rp.total + '" step="100" value="0" aria-label="Replay position"><span class="dl-rp-t"></span></div>' +
      '<div class="dl-rp-sp" role="group" aria-label="Speed">' + [4, 8, 16].map(s => '<button class="btn" type="button" data-dc="dl-rp-speed" data-s="' + s + '">' + s + '×</button>').join('') + '</div><ol class="dl-rp-log" aria-live="off"></ol>';
    sync();
  }
  function sync() {
    const pp = root.querySelector('.dl-pp'), end = rp.pos >= rp.total;
    pp.innerHTML = rp.playing ? ICON.pause : ICON.play; pp.setAttribute('aria-label', rp.playing ? 'Pause' : end ? 'Replay from the start' : 'Play');
    root.querySelector('.dl-rp-s').value = rp.pos;
    root.querySelector('.dl-rp-t').textContent = clk(rp.pos) + ' / ' + clk(rp.total);
    root.querySelectorAll('[data-s]').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.s) === rp.speed)));
  }
  function fill(rebuild) {
    const ol = root.querySelector('.dl-rp-log');
    if (rebuild) { rp.idx = 0; ol.innerHTML = ''; }
    const stick = ol.scrollHeight - ol.scrollTop - ol.clientHeight < 40;
    let html = '';
    while (rp.idx < rp.steps.length && rp.steps[rp.idx].at <= rp.pos) html += row(rp.steps[rp.idx++].entry);
    if (html) { ol.insertAdjacentHTML('beforeend', html); if (stick || rebuild) ol.scrollTop = ol.scrollHeight; }
  }
  function tick() {
    if (!rp?.playing) return;
    rp.pos = Math.min(rp.total, rp.pos + 100 * rp.speed);
    if (rp.pos >= rp.total) rp.playing = false;
    fill(false); sync();
  }
  function stop() { clearInterval(timer); timer = 0; rp = null; root?.remove(); root = null; document.body.classList.remove('dl-replaying'); }
  function start(m) {
    stop();
    rp = { goal: m.goal, steps: m.steps, total: m.total, pos: 0, idx: 0, playing: true, speed: 8 };
    A().selectTab('session');
    root = document.createElement('section'); root.className = 'dl-rp'; root.setAttribute('aria-label', 'Task replay');
    $('log').before(root); shell(); document.body.classList.add('dl-replaying'); fill(true);
    timer = setInterval(tick, 100);
    root.scrollIntoView({ block: 'start' }); root.querySelector('.dl-pp').focus();
  }
  DC.on('message', m => { if (m.type !== 'replayData') return; start(m); return true; });
  DC.on('action:dl-rp-close', () => { stop(); return true; });
  DC.on('action:dl-rp-play', () => { if (!rp) return true; if (rp.pos >= rp.total) { rp.pos = 0; fill(true); } rp.playing = !rp.playing; sync(); return true; });
  DC.on('action:dl-rp-speed', el => { if (rp) { rp.speed = Number(el.dataset.s); sync(); } return true; });
  document.addEventListener('input', e => { if (rp && e.target.matches?.('.dl-rp-s')) { rp.pos = Number(e.target.value); fill(true); sync(); } });
  document.addEventListener('keydown', e => { if (rp && e.key === 'Escape' && root.contains(e.target)) stop(); });
})();
