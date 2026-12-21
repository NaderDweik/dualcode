// Drag files onto the panel: in-folder files become @ mentions, anything else a quoted path.
// Drags from the file manager work as is; drags that start inside the editor (tabs, Explorer) need Shift held.
(function () {
  'use strict';
  const field = () => document.getElementById('prompt')?.closest('.field');
  let depth = 0, inside = false; // inside: a drag that started in this panel (team chips), not ours
  const mark = on => field()?.classList.toggle('dc-drop', on);

  document.addEventListener('dragstart', () => { inside = true; }, true);
  document.addEventListener('dragend', () => { inside = false; }, true);

  async function collect(dt) {
    const uris = [], files = [];
    for (const t of ['application/vnd.code.uri-list', 'text/uri-list']) { const v = dt.getData(t); if (v) uris.push(v); }
    try { const r = JSON.parse(dt.getData('resourceurls') || '[]'); if (Array.isArray(r)) uris.push(...r); } catch {}
    try { const r = JSON.parse(dt.getData('codeeditors') || '[]'); if (Array.isArray(r)) for (const x of r) if (x?.resource) uris.push(typeof x.resource === 'string' ? x.resource : x.resource.external || ''); } catch {}
    const plain = dt.getData('text/plain');
    if (!uris.length && plain) uris.push(plain);
    // No path at all (some file managers): send the content of small files instead.
    if (!uris.length) for (const f of [...(dt.files || [])].slice(0, 5)) {
      if (f.size > 200000) { files.push({ name: f.name, tooBig: true }); continue; }
      try { files.push({ name: f.name, text: await f.text() }); } catch {}
    }
    return { uris, files, types: [...(dt.types || [])] };
  }

  // preventDefault on dragenter tells VS Code's webview host that this panel takes the drop; otherwise the host
  // hands file drags to the editor area and the panel never sees them.
  document.addEventListener('dragenter', e => { if (inside) return; e.preventDefault(); depth++; mark(true); });
  document.addEventListener('dragleave', e => { if (inside) return; if (--depth <= 0) { depth = 0; mark(false); } });
  document.addEventListener('dragover', e => { if (inside) return; e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
  document.addEventListener('drop', async e => {
    if (inside) return;
    e.preventDefault(); depth = 0; mark(false);
    if (!e.dataTransfer) return;
    DC.api.post({ type: 'drop:files', ...(await collect(e.dataTransfer)) });
  });

  DC.on('message', m => {
    if (m.type !== 'drop:insert') return;
    if (m.note) DC.api.toast?.(m.note);
    if (!m.text) return true;
    const t = document.getElementById('prompt');
    const a = t.selectionStart ?? t.value.length, b = t.selectionEnd ?? a;
    const before = t.value.slice(0, a), after = t.value.slice(b);
    const ins = (before && !/\s$/.test(before) ? ' ' : '') + m.text + (/^\s/.test(after) ? '' : ' ');
    t.value = before + ins + after;
    t.focus(); t.selectionStart = t.selectionEnd = (before + ins).length;
    t.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  });
})();
