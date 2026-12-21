// Drag files onto the task box: in-folder files become @ mentions, anything else a quoted path.
(function () {
  'use strict';
  const field = () => document.getElementById('prompt')?.closest('.field');
  const TYPES = ['application/vnd.code.uri-list', 'text/uri-list', 'resourceurls', 'codefiles', 'Files'];
  const carriesFiles = e => [...(e.dataTransfer?.types || [])].some(t => TYPES.includes(t));
  let depth = 0;
  const mark = on => field()?.classList.toggle('dc-drop', on);

  function collect(dt) {
    const out = [];
    for (const t of ['application/vnd.code.uri-list', 'text/uri-list']) { const v = dt.getData(t); if (v) out.push(v); }
    try { const r = JSON.parse(dt.getData('resourceurls') || '[]'); if (Array.isArray(r)) out.push(...r); } catch {}
    return out;
  }

  // Team-tab chip dragging uses its own handlers; only react to drags that carry files.
  document.addEventListener('dragenter', e => { if (!carriesFiles(e)) return; depth++; mark(true); });
  document.addEventListener('dragleave', e => { if (!carriesFiles(e)) return; if (--depth <= 0) { depth = 0; mark(false); } });
  document.addEventListener('dragover', e => { if (!carriesFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  document.addEventListener('drop', e => {
    if (!carriesFiles(e)) return;
    e.preventDefault(); depth = 0; mark(false);
    DC.api.post({ type: 'drop:files', uris: collect(e.dataTransfer) });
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
