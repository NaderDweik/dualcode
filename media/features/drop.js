// Drag files onto the panel (or use Add to DualCode Task): each becomes a chip above the task box.
// On send, in-folder files go in as @ mentions (their content is attached), anything else as a quoted path.
// Drags that start inside the editor (tabs, Explorer) only reach a webview while Shift is held.
(function () {
  'use strict';
  const esc = v => DC.api.esc(v);
  const field = () => document.getElementById('prompt')?.closest('.field');
  let items = [], inside = false, clearTimer = 0;
  const ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 1.75h5.25L12.5 5v9.25H4z M9 1.75V5.25h3.5"/></svg>';
  const DIR = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.75 3.25h4.5l1.5 1.5h6.5v8.5H1.75z"/></svg>';

  function row() {
    let r = document.getElementById('dc-attach');
    if (!r) {
      r = document.createElement('div'); r.id = 'dc-attach'; r.className = 'dc-attach'; r.setAttribute('aria-label', 'Attached files');
      field().parentElement.insertBefore(r, field());
      r.addEventListener('click', e => {
        const x = e.target.closest('[data-rm]'); if (!x) return;
        items.splice(+x.dataset.rm, 1); render(); document.getElementById('prompt').focus();
      });
    }
    return r;
  }
  function render() {
    const r = row();
    r.hidden = !items.length;
    r.innerHTML = items.map((it, i) => '<span class="dc-att" title="' + esc(it.title || it.token) + '">' + (it.label.endsWith('/') ? DIR : ICON) +
      '<span class="dc-att-n">' + esc(it.label.replace(/\/$/, '')) + '</span><button type="button" class="dc-att-x" data-rm="' + i + '" aria-label="Remove ' + esc(it.label) + '">×</button></span>').join('');
    DC.api.updateSend?.();
  }
  function add(list) {
    for (const it of list || []) if (it?.token && !items.some(x => x.token === it.token) && items.length < 20) items.push(it);
    render();
  }

  DC.on('attachments', () => items.map(i => i.token).join(' '));
  DC.on('sent', () => { items = []; render(); });

  // Highlight while a drag is over the panel; dragover keeps it alive, so it also works when dragenter was swallowed.
  const mark = on => { field()?.classList.toggle('dc-drop', on); clearTimeout(clearTimer); if (on) clearTimer = setTimeout(() => mark(false), 250); };
  document.addEventListener('dragstart', () => { inside = true; }, true);
  document.addEventListener('dragend', () => { inside = false; }, true);

  async function collect(dt) {
    const uris = [], files = [];
    for (const t of ['application/vnd.code.uri-list', 'text/uri-list']) { const v = dt.getData(t); if (v) uris.push(v); }
    try { const r = JSON.parse(dt.getData('resourceurls') || '[]'); if (Array.isArray(r)) uris.push(...r); } catch {}
    try { const r = JSON.parse(dt.getData('codeeditors') || '[]'); if (Array.isArray(r)) for (const x of r) if (x?.resource) uris.push(typeof x.resource === 'string' ? x.resource : x.resource.external || ''); } catch {}
    const plain = dt.getData('text/plain');
    if (!uris.length && plain) uris.push(plain);
    if (!uris.length) for (const f of [...(dt.files || [])].slice(0, 5)) {
      if (f.size > 200000) { files.push({ name: f.name, tooBig: true }); continue; }
      try { files.push({ name: f.name, text: await f.text() }); } catch {}
    }
    return { uris, files, types: [...(dt.types || [])] };
  }

  // preventDefault on dragenter tells the webview host that this panel takes the drop.
  document.addEventListener('dragenter', e => { if (inside) return; e.preventDefault(); mark(true); });
  document.addEventListener('dragover', e => { if (inside) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; mark(true); });
  document.addEventListener('drop', async e => {
    if (inside) return;
    e.preventDefault(); mark(false);
    if (e.dataTransfer) DC.api.post({ type: 'drop:files', ...(await collect(e.dataTransfer)) });
  });

  DC.on('message', m => {
    if (m.type !== 'drop:insert') return;
    if (m.note) DC.api.toast?.(m.note);
    if (m.items?.length) { add(m.items); DC.api.selectTab?.('session'); document.getElementById('prompt').focus(); }
    return true;
  });
})();
