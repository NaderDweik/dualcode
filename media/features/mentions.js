// @ mentions in the task box: a compact popup with files, folders, symbols, selection, changes and problems.
(function () {
  'use strict';
  const esc = v => DC.api.esc(v);
  const input = () => document.getElementById('prompt');
  const LABEL = { file: 'file', folder: 'folder', symbol: 'symbol', selection: 'editor', changes: 'git', problems: 'editor', url: 'link' };
  let pop = null, items = [], sel = 0, start = -1, seq = 0, timer = 0;

  function ensure() {
    if (pop) return pop;
    const t = input();
    pop = document.createElement('div');
    pop.id = 'mn'; pop.className = 'mn'; pop.setAttribute('role', 'listbox'); pop.setAttribute('aria-label', 'Attach context'); pop.hidden = true;
    t.parentElement.appendChild(pop);
    t.setAttribute('aria-autocomplete', 'list'); t.setAttribute('aria-controls', 'mn');
    pop.addEventListener('mousedown', e => { const o = e.target.closest('.mn-o'); if (o) { e.preventDefault(); accept(+o.dataset.i); } });
    return pop;
  }
  const isOpen = () => !!pop && !pop.hidden;
  function close() {
    if (!pop) return;
    pop.hidden = true; items = []; start = -1; clearTimeout(timer);
    const t = input(); t.removeAttribute('aria-activedescendant'); t.setAttribute('aria-expanded', 'false');
  }
  function row(it, i) {
    const label = it.label;
    const slash = label.lastIndexOf('/', label.length - 2) + 1, dir = label.slice(0, slash), name = label.slice(slash);
    const main = it.kind === 'file' || it.kind === 'folder'
      ? '<span class="mn-n">' + esc(name) + '</span><span class="mn-d">' + esc(dir) + '</span>'
      : '<span class="mn-n">' + esc(it.kind === 'url' ? label : (it.kind === 'symbol' ? label : '@' + label)) + '</span><span class="mn-d">' + esc(it.detail) + '</span>';
    return '<div class="mn-o" role="option" id="mn-' + i + '" data-i="' + i + '" aria-selected="' + (i === sel) + '">' + main + '<span class="mn-k">' + esc(LABEL[it.kind] || it.kind) + '</span></div>';
  }
  function paint() {
    ensure();
    pop.hidden = !items.length;
    pop.innerHTML = items.map(row).join('');
    const t = input();
    t.setAttribute('aria-expanded', String(!!items.length));
    if (items.length) { t.setAttribute('aria-activedescendant', 'mn-' + sel); pop.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); } else t.removeAttribute('aria-activedescendant');
  }
  function accept(i) {
    const it = items[i], t = input();
    if (!it || start < 0) return close();
    const end = t.selectionStart;
    t.value = t.value.slice(0, start) + it.insert + t.value.slice(end);
    const at = start + it.insert.length;
    t.setSelectionRange(at, at);
    close();
    t.dispatchEvent(new Event('input', { bubbles: true }));
    t.focus();
  }
  function detect() {
    const t = input(), before = t.value.slice(0, t.selectionStart);
    const m = /(^|\s)@([^\s@]*)$/.exec(before);
    if (!m) return close();
    start = m.index + m[1].length;
    const q = m[2];
    clearTimeout(timer);
    timer = setTimeout(() => DC.api.post({ type: 'mention:search', id: ++seq, q }), 50);
  }

  DC.on('message', m => {
    if (m.type !== 'mention:results') return false;
    if (m.id === seq && start >= 0) { items = m.items || []; sel = 0; paint(); }
    return true;
  });

  function boot() {
    const t = input();
    if (!t) return;
    t.addEventListener('input', detect);
    t.addEventListener('click', detect);
    t.addEventListener('blur', () => setTimeout(close, 120));
    t.addEventListener('keyup', e => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) detect(); });
    // Registered before the panel's own handler, so Enter and Tab pick a match instead of sending.
    t.addEventListener('keydown', e => {
      if (!isOpen() || !items.length || e.isComposing) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length; paint(); }
      else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); e.stopImmediatePropagation(); accept(sel); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
