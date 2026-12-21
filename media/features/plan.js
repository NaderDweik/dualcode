// Plan editor and file-ownership map. While the plan waits for approval its card becomes editable; "Build it" sends the edited packages.
(function () {
  'use strict';
  const A = () => DC.api, esc = s => A().esc(s);
  const EFFORTS = [['', 'Auto'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high']];
  let draft = null, uid = 0, dragK = null;

  // Paths a "files" text names (kept in step with fileTokens in src/workflow.js); two packages naming one run one after another.
  const toks = t => [...new Set(String(t || '').split(/[\s,;]+/).map(x => x.replace(/^[`'"(\[]+|[`'")\].:]+$/g, '').replace(/^\.\//, '')).filter(x => /[./]/.test(x) && !/^v?\d+(\.\d+)+$/.test(x)))];
  const covers = (a, b) => a === b || (a.endsWith('/') ? b.startsWith(a) : b.startsWith(a + '/'));
  const clash = (a, b) => covers(a.toLowerCase(), b.toLowerCase()) || covers(b.toLowerCase(), a.toLowerCase());
  const shared = (items, i) => {
    const out = new Map();
    for (const t of toks(items[i].files)) {
      const w = items.flatMap((o, j) => j !== i && toks(o.files).some(x => clash(t, x)) ? [j + 1] : []);
      if (w.length) out.set(t, w);
    }
    return out;
  };
  const plural = n => (n.length > 1 ? 'packages ' + n.slice(0, -1).join(', ') + ' and ' + n.at(-1) : 'package ' + n[0]);
  const chipsHtml = (items, i) => {
    const sh = shared(items, i);
    return toks(items[i].files).map(x => '<span class="pe-chip' + (sh.has(x) ? ' warn' : '') + '" title="' + esc(x) + '">' + esc(x) + '</span>').join('');
  };
  const warnHtml = (items, i) => {
    const all = [...new Set([...shared(items, i).values()].flat())].sort((a, b) => a - b);
    return all.length ? '<div class="pe-warn">Also in ' + plural(all) + ' — these run one after another.</div>' : '';
  };

  const duelOn = (state, i) => !!state.ext?.duel?.packages?.[i]?.on;
  const fromState = (w, state) => ({ sig: JSON.stringify(w.packages.map(p => [p.goal, p.files, p.check, p.exclude, p.role, p.tier, p.profile, p.effort, duelOn(state, p.index)])), open: new Set(), error: '', saved: '',
    items: w.packages.map(p => ({ k: ++uid, from: p.index, goal: p.goal || '', files: p.files || '', check: p.check || '', exclude: p.exclude || '', role: p.role || p.tier || '', profile: p.profile || '', effort: p.effort || '', duel: duelOn(state, p.index) })) });
  const payload = d => d.items.map(({ from, goal, files, check, exclude, role, profile, effort, duel }) => ({ from, goal: goal.trim(), files: files.trim(), check: check.trim(), exclude, role, profile, effort, duel: !!duel }));
  const dirty = () => !!draft && JSON.stringify(payload(draft)) !== draft.saved;
  const ensure = state => {
    const w = state.job?.workflow;
    if (!state.job?.awaitingApproval || !w) { draft = null; return null; }
    const sig = JSON.stringify(w.packages.map(p => [p.goal, p.files, p.check, p.exclude, p.role, p.tier, p.profile, p.effort, duelOn(state, p.index)]));
    if (!draft || draft.sig !== sig) { draft = fromState(w, state); draft.saved = JSON.stringify(payload(draft)); }
    return draft;
  };

  const select = (f, k, cur, opts) => '<select data-f="' + f + '" id="pe-' + f + '-' + k + '">' + opts.map(([v, l]) => '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(l) + '</option>').join('') + '</select>';
  const roles = state => [['', 'Auto'], ['worker', 'Worker'], ['supervisor', 'Supervisor']].concat((state.customRoles || []).filter(r => r.kind === 'build').map(r => [r.id, r.name]));
  const models = state => [['', 'Auto']].concat((state.profiles || []).filter(p => p.enabled).map(p => [p.id, p.label]));

  function item(state, d, i) {
    const it = d.items[i], n = d.items.length, k = it.k, open = d.open.has(k);
    const label = id => (state.profiles || []).find(p => p.id === id)?.label || id;
    return '<li class="pe-p" data-k="' + k + '"><div class="pe-h"><span class="pe-n">' + (i + 1) + '</span>' +
      '<button class="pe-grip" type="button" data-dc="pe-grip" aria-label="Package ' + (i + 1) + ' of ' + n + '. Drag to reorder, or press Alt+Up or Alt+Down." title="Drag to reorder (Alt+↑/↓)">⋮⋮</button><span class="pe-sp"></span>' +
      '<button class="pe-ic" type="button" data-dc="pe-up" aria-label="Move package ' + (i + 1) + ' up" title="Move up"' + (i ? '' : ' disabled') + '>↑</button>' +
      '<button class="pe-ic" type="button" data-dc="pe-down" aria-label="Move package ' + (i + 1) + ' down" title="Move down"' + (i < n - 1 ? '' : ' disabled') + '>↓</button></div>' +
      '<label class="pe-l" for="pe-goal-' + k + '" style="margin-top:0">Goal</label><textarea id="pe-goal-' + k + '" data-f="goal" rows="2" maxlength="400">' + esc(it.goal) + '</textarea>' +
      '<label class="pe-l" for="pe-files-' + k + '">Files</label><input type="text" id="pe-files-' + k + '" data-f="files" maxlength="400" value="' + esc(it.files) + '" placeholder="src/app.js, test/app.test.js">' +
      '<div class="pe-chips" data-chips>' + chipsHtml(d.items, i) + '</div><div data-warn aria-live="polite">' + warnHtml(d.items, i) + '</div>' +
      '<details class="pe-more" data-k="' + k + '"' + (open ? ' open' : '') + '><summary class="link">Done-check, role and model' + (it.profile ? ' · ' + esc(label(it.profile)) : '') + '</summary>' +
      '<label class="pe-l" for="pe-check-' + k + '">Done-check</label><textarea id="pe-check-' + k + '" data-f="check" rows="2" maxlength="400">' + esc(it.check) + '</textarea>' +
      '<div class="pe-grid"><div><label class="pe-l" for="pe-role-' + k + '">Role</label>' + select('role', k, it.role, roles(state)) + '</div>' +
      '<div><label class="pe-l" for="pe-profile-' + k + '">Model</label>' + select('profile', k, it.profile, models(state)) + '</div>' +
      '<div><label class="pe-l" for="pe-effort-' + k + '">Effort</label>' + select('effort', k, it.effort, EFFORTS) + '</div>' +
      '<div><span class="pe-l">Best of two</span><button class="pe-ic" type="button" data-dc="pe-duel" aria-pressed="' + !!it.duel + '" title="Two models build this package side by side; a reviewer keeps the better one. Uses about twice the tokens.">' + (it.duel ? 'On' : 'Off') + '</button></div></div></details>' +
      '<div class="pe-acts"><button class="pe-ic" type="button" data-dc="pe-split" title="Duplicate this package below"' + (n < 8 ? '' : ' disabled') + '>Split</button>' +
      '<button class="pe-ic" type="button" data-dc="pe-merge" title="Combine with the next package"' + (i < n - 1 ? '' : ' disabled') + '>Merge with next</button>' +
      '<button class="pe-ic danger" type="button" data-dc="pe-del" title="Remove this package"' + (n > 1 ? '' : ' disabled') + '>Remove</button></div></li>';
  }
  const body = state => {
    const d = ensure(state);
    if (!d) return '';
    return '<p class="pe-hint" id="pe-hint">Edit the plan, then press Build it. Files that appear in two packages run one after another.</p>' +
      '<ol class="pe-list" aria-describedby="pe-hint">' + d.items.map((_, i) => item(state, d, i)).join('') + '</ol>' +
      '<div class="pe-err" role="alert">' + esc(d.error) + '</div>' +
      (dirty() ? '<div class="pe-foot"><span>You changed the plan.</span><button class="link" type="button" data-dc="pe-reset">Reset</button></div>' : '');
  };

  const host = () => [...document.querySelectorAll('[data-pe]')].pop();
  function paint(focus) {
    const h = host(), s = A().state;
    if (!h || !s) return;
    h.innerHTML = body(s);
    if (focus) h.querySelector('[data-k="' + focus.k + '"] ' + focus.sel)?.focus();
  }
  const focusOf = el => { const li = el?.closest?.('.pe-p'); return li ? { k: li.dataset.k, sel: el.dataset.dc ? '[data-dc="' + el.dataset.dc + '"]' : el.dataset.f ? '[data-f="' + el.dataset.f + '"]' : '.pe-grip' } : null; };
  const at = el => { const li = el.closest('.pe-p'); return draft ? draft.items.findIndex(x => String(x.k) === li?.dataset.k) : -1; };
  const move = (i, to) => {
    if (!draft || to < 0 || to >= draft.items.length || i < 0) return;
    draft.items.splice(to, 0, draft.items.splice(i, 1)[0]);
  };

  DC.on('action:pe-duel', el => { const i = at(el); if (i >= 0) { draft.items[i].duel = !draft.items[i].duel; paint(focusOf(el)); } return true; });

  DC.on('plan', (e, state) => {
    const last = [...A().entries].reverse().find(x => x.kind === 'plan');
    if (last !== e) return '';
    return '<div class="pe" data-pe>' + body(state) + '</div>';
  });
  DC.on('render', state => {
    const h = host();
    if (!h) return;
    if (!state.job?.awaitingApproval) { draft = null; h.innerHTML = ''; return; }
    const before = draft?.sig;
    ensure(state);
    if (!h.firstChild || draft.sig !== before) paint();
  });

  const merge = (a, b) => {
    const cut = s => s.slice(0, 400);
    const files = [...new Set([...a.files.split(/\s*,\s*/), ...b.files.split(/\s*,\s*/)].filter(Boolean))].join(', ');
    return { ...a, from: null, goal: cut(a.goal.replace(/[.;\s]+$/, '') + '; ' + b.goal), files: cut(files), check: cut(a.check.replace(/[.;\s]+$/, '') + '; ' + b.check), profile: a.profile || b.profile, effort: a.effort || b.effort };
  };
  const on = (name, fn) => DC.on('action:pe-' + name, el => {
    const i = at(el);
    if (i < 0) return true;
    const f = focusOf(el);
    fn(i, el);
    paint(f);
    return true;
  });
  on('up', i => move(i, i - 1));
  on('down', i => move(i, i + 1));
  on('del', i => { if (draft.items.length > 1) draft.items.splice(i, 1); });
  on('split', i => { if (draft.items.length < 8) draft.items.splice(i + 1, 0, { ...draft.items[i], k: ++uid, from: null }); });
  on('merge', i => { if (i < draft.items.length - 1) draft.items.splice(i, 2, merge(draft.items[i], draft.items[i + 1])); });
  DC.on('action:pe-reset', () => { const w = A().state.job.workflow; draft = fromState(w); draft.saved = JSON.stringify(payload(draft)); paint(); return true; });
  DC.on('action:pe-grip', () => true);

  document.addEventListener('input', e => {
    const f = e.target.dataset?.f, i = e.target.closest?.('.pe-p') ? at(e.target) : -1;
    if (!draft || i < 0 || !f) return;
    draft.items[i][f] = e.target.value; draft.error = '';
    if (f === 'files') draft.items.forEach((_, j) => { const li = host().querySelectorAll('.pe-p')[j]; if (li) { li.querySelector('[data-chips]').innerHTML = chipsHtml(draft.items, j); li.querySelector('[data-warn]').innerHTML = warnHtml(draft.items, j); } });
    const foot = host().querySelector('.pe-foot');
    if (!!foot !== dirty()) paint(focusOf(e.target));
  });
  document.addEventListener('change', e => { if (e.target.matches?.('.pe-p select')) { const i = at(e.target); if (i >= 0) { draft.items[i][e.target.dataset.f] = e.target.value; paint(focusOf(e.target)); } } });
  document.addEventListener('toggle', e => { if (e.target.matches?.('.pe-more') && draft) { const k = Number(e.target.dataset.k); if (e.target.open) draft.open.add(k); else draft.open.delete(k); } }, true);
  document.addEventListener('keydown', e => {
    if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key) || !draft || !e.target.closest?.('.pe-p')) return;
    e.preventDefault();
    const i = at(e.target);
    move(i, i + (e.key === 'ArrowUp' ? -1 : 1));
    paint(focusOf(e.target));
  });

  // Drag by the grip only, so text selection inside the fields keeps working.
  document.addEventListener('pointerdown', e => { const g = e.target.closest?.('.pe-grip'); if (g) g.closest('.pe-p').draggable = true; });
  document.addEventListener('dragstart', e => { const li = e.target.closest?.('.pe-p'); if (!li) return; dragK = li.dataset.k; li.classList.add('drag'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragK); });
  const clear = () => document.querySelectorAll('.pe-p').forEach(l => l.classList.remove('over-before', 'over-after', 'drag'));
  document.addEventListener('dragover', e => {
    const li = e.target.closest?.('.pe-p');
    if (!li || dragK == null) return;
    e.preventDefault();
    const r = li.getBoundingClientRect(), before = e.clientY < r.top + r.height / 2;
    document.querySelectorAll('.pe-p').forEach(l => { if (l !== li) l.classList.remove('over-before', 'over-after'); });
    li.classList.toggle('over-before', before && li.dataset.k !== dragK); li.classList.toggle('over-after', !before && li.dataset.k !== dragK);
  });
  document.addEventListener('drop', e => {
    const li = e.target.closest?.('.pe-p');
    if (!li || dragK == null || !draft) return;
    e.preventDefault();
    const r = li.getBoundingClientRect(), before = e.clientY < r.top + r.height / 2;
    const from = draft.items.findIndex(x => String(x.k) === dragK);
    let to = draft.items.findIndex(x => String(x.k) === li.dataset.k);
    if (from >= 0 && to >= 0 && from !== to) { if (from < to) to--; move(from, to + (before ? 0 : 1)); }
    dragK = null; clear(); paint({ k: li.dataset.k, sel: '.pe-grip' });
  });
  document.addEventListener('dragend', () => { dragK = null; clear(); document.querySelectorAll('.pe-p').forEach(l => { l.draggable = false; }); });

  // Build it: send the edited packages when anything changed; otherwise the plain approve goes through.
  document.addEventListener('click', e => {
    const b = e.target.closest?.('[data-act="approve"]');
    if (!b || !draft || !dirty()) return;
    e.stopImmediatePropagation(); e.preventDefault();
    const bad = draft.items.findIndex(x => !x.goal.trim() || !x.files.trim() || !x.check.trim());
    if (bad >= 0) {
      const it = draft.items[bad];
      draft.error = 'Package ' + (bad + 1) + ' needs ' + (!it.goal.trim() ? 'a goal' : !it.files.trim() ? 'files' : 'a done-check') + '.';
      draft.open.add(it.k); paint({ k: it.k, sel: !it.goal.trim() ? '[data-f="goal"]' : !it.files.trim() ? '[data-f="files"]' : '[data-f="check"]' });
      return;
    }
    A().post({ type: 'approve', packages: payload(draft) });
  }, true);
})();
