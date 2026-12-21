// Team tab card: project memory facts (edit, remove, add, open the file).
(function () {
  'use strict';
  const esc = v => DC.api.esc(v);
  const SHOW = 8;
  const ICON = {
    edit: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 13.5v-2.6l7.9-7.9 2.6 2.6-7.9 7.9z"/><path d="m9 4.5 2.5 2.5"/></svg>',
    del: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg>'
  };
  let edit = null, draft = '', all = false, focus = '';

  const mem = s => s?.ext?.memory;
  function fact(f, i) {
    if (edit === i) return '<div class="kit-edit"><input class="kit-in" data-mem-input value="' + esc(draft) + '" maxlength="200" aria-label="Edit fact"><span class="kit-btns"><button class="btn primary" data-dc="mem-save">Save</button><button class="btn" data-dc="mem-cancel">Cancel</button></span></div>';
    return '<div class="kit-fact"><span class="kit-t">' + esc(f) + '</span><span class="kit-ic-row">' +
      '<button class="kit-ic" data-dc="mem-edit" data-i="' + i + '" title="Edit" aria-label="Edit fact: ' + esc(f.slice(0, 40)) + '">' + ICON.edit + '</button>' +
      '<button class="kit-ic" data-dc="mem-del" data-i="' + i + '" title="Remove" aria-label="Remove fact: ' + esc(f.slice(0, 40)) + '">' + ICON.del + '</button></span></div>';
  }
  DC.on('team', state => {
    const m = mem(state);
    if (!m) return '';
    const rows = m.facts.map((f, i) => [f, i]), shown = all ? rows : rows.slice(-SHOW);
    if (edit === 'new') shown.push(['', 'new']);
    const sugg = (m.pending || []).map((f, i) => '<div class="kit-fact"><span class="kit-t">' + esc(f) + '</span><span class="kit-btns">' +
      '<button class="btn primary" data-dc="mem-keep" data-i="' + i + '" aria-label="Keep suggested fact: ' + esc(f.slice(0, 40)) + '">Keep</button>' +
      '<button class="btn" data-dc="mem-dismiss" data-i="' + i + '" aria-label="Dismiss suggested fact: ' + esc(f.slice(0, 40)) + '">Dismiss</button></span></div>').join('');
    return (sugg ? '<div class="section-head"><h2>Suggested memory</h2><span class="hint">not used until you keep it</span></div><div class="kit-card">' + sugg + '</div>' : '') +
      '<div class="section-head"><h2>Project memory</h2><span class="hint">' + m.facts.length + (m.facts.length === 1 ? ' fact' : ' facts') + '</span></div>' +
      '<div class="kit-card">' +
      (shown.length ? shown.map(([f, i]) => fact(f, i)).join('') : '<div class="kit-empty">No facts yet. The lead adds new ones after each finished task. You can add your own.</div>') +
      (!all && rows.length > SHOW ? '<button class="link kit-more" data-dc="mem-all">Show all ' + rows.length + '</button>' : '') +
      '<div class="kit-foot"><button class="link" data-dc="mem-add">+ Add fact</button><button class="link" data-dc="mem-open">Open file</button></div></div>';
  });

  DC.on('render', () => { if (focus) { const el = document.querySelector(focus); focus = ''; if (el) { el.focus(); if (el.select) el.select(); } } });
  const go = sel => { focus = sel; DC.api.render(); };
  const post = (type, extra) => DC.api.post({ type, ...extra });
  const done = () => { edit = null; draft = ''; DC.api.render(); };

  DC.on('action:mem-add', () => { edit = 'new'; draft = ''; go('[data-mem-input]'); return true; });
  DC.on('action:mem-all', () => { all = true; DC.api.render(); return true; });
  DC.on('action:mem-keep', el => { post('memory:keep', { i: +el.dataset.i }); return true; });
  DC.on('action:mem-dismiss', el => { post('memory:dismiss', { i: +el.dataset.i }); return true; });
  DC.on('action:mem-open', () => { post('memory:open'); return true; });
  DC.on('action:mem-edit', el => { edit = +el.dataset.i; draft = mem(DC.api.state).facts[edit] || ''; go('[data-mem-input]'); return true; });
  DC.on('action:mem-del', el => { post('memory:remove', { i: +el.dataset.i }); return true; });
  DC.on('action:mem-cancel', () => { done(); return true; });
  DC.on('action:mem-save', () => {
    const text = draft.trim();
    if (text) post(edit === 'new' ? 'memory:add' : 'memory:edit', edit === 'new' ? { text } : { i: edit, text });
    done();
    return true;
  });
  document.addEventListener('input', e => { if (e.target.matches?.('[data-mem-input]')) draft = e.target.value; });
  document.addEventListener('keydown', e => {
    if (!e.target.matches?.('[data-mem-input]')) return;
    if (e.key === 'Enter') { e.preventDefault(); DC.emit('action:mem-save'); } else if (e.key === 'Escape') { e.preventDefault(); done(); }
  });
})();
