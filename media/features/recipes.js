// Empty state: recipes from .dualcode/recipes plus three built-ins. Running one asks for its inputs inline.
(function () {
  'use strict';
  const esc = v => DC.api.esc(v);
  let open = '', vals = {}, focus = '';
  const nice = k => { const s = k.replace(/[-_]+/g, ' '); return s[0].toUpperCase() + s.slice(1); };

  function form(r) {
    const v = vals[r.id] || {};
    return '<div class="kit-rf" data-rf="' + esc(r.id) + '">' +
      (r.inputs.length ? r.inputs.map(k => '<label class="kit-f"><span>' + esc(nice(k)) + '</span><textarea rows="2" data-rcp-in="' + esc(k) + '" aria-label="' + esc(nice(k)) + '">' + esc(v[k] || '') + '</textarea></label>').join('') : '<div class="kit-empty">This recipe needs no input.</div>') +
      (r.team ? '<div class="kit-note">Uses team “' + esc(r.team) + '” for this task.</div>' : '') +
      '<div class="kit-btns"><button class="btn primary" data-dc="rcp-run" data-id="' + esc(r.id) + '">Run</button><button class="btn" data-dc="rcp-close">Cancel</button>' +
      (r.builtin ? '<button class="link" data-dc="rcp-add" data-id="' + esc(r.id) + '">Add to project</button>' : '') + '</div></div>';
  }
  DC.on('empty', state => {
    const list = state.ext?.recipes;
    if (!list || !state.trusted) return '';
    return '<div class="quick kit-rcp"><div class="mp-h">Recipes</div>' + list.map(r =>
      '<button class="quick-row" data-dc="rcp-open" data-id="' + esc(r.id) + '" aria-expanded="' + (open === r.id) + '"><b>' + esc(r.name) + '</b><small>' + esc(r.description || (r.mode === 'direct' ? 'Chat' : 'Orchestrate')) + '</small></button>' + (open === r.id ? form(r) : '')).join('') +
      '<div class="kit-foot"><button class="link" data-dc="rcp-new">+ New recipe</button></div></div>';
  });
  DC.on('render', () => { if (focus) { const el = document.querySelector(focus); focus = ''; if (el) el.focus(); } });
  const find = id => DC.api.state.ext?.recipes?.find(r => r.id === id);

  DC.on('action:rcp-open', el => { open = open === el.dataset.id ? '' : el.dataset.id; focus = open ? '[data-rf="' + CSS.escape(open) + '"] textarea, [data-rf="' + CSS.escape(open) + '"] .btn' : ''; DC.api.render(); return true; });
  DC.on('action:rcp-close', () => { open = ''; DC.api.render(); return true; });
  DC.on('action:rcp-new', () => { DC.api.post({ type: 'recipe:new' }); return true; });
  DC.on('action:rcp-add', el => { DC.api.post({ type: 'recipe:add', id: el.dataset.id }); return true; });
  DC.on('action:rcp-run', el => {
    const r = find(el.dataset.id);
    if (!r) return true;
    const v = vals[r.id] || {}, missing = r.inputs.find(k => !String(v[k] || '').trim());
    if (missing) { focus = '[data-rcp-in="' + CSS.escape(missing) + '"]'; DC.api.toast('Fill in ' + nice(missing).toLowerCase() + ' first.'); DC.api.render(); return true; }
    DC.api.post({ type: 'recipe:run', id: r.id, values: v });
    open = ''; delete vals[r.id];
    return true;
  });
  document.addEventListener('input', e => {
    const k = e.target.dataset?.rcpIn, id = e.target.closest?.('[data-rf]')?.dataset.rf;
    if (k && id) (vals[id] ||= {})[k] = e.target.value;
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target.dataset?.rcpIn) { e.preventDefault(); const b = e.target.closest('[data-rf]').querySelector('[data-dc="rcp-run"]'); DC.emit('action:rcp-run', b); }
  });
})();
