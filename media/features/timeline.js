// Timeline: one dot per finished step (plan, each build / review, final), tinted by the model that ran it. Click = what changed + restore.
(function () {
  const esc = v => DC.api.esc(v);
  const TONE = { claude: 'var(--warn)', codex: 'var(--ok)', gemini: 'var(--accent)', antigravity: 'var(--accent)' };
  let openId = '';
  const tl = s => s?.ext?.timeline;
  const pl = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  const tone = (state, id) => TONE[state.profiles?.find(p => p.id === id)?.cli] || 'var(--muted)';
  const name = (state, id) => state.profiles?.find(p => p.id === id)?.label || id;

  function pop(p, task, state) {
    const where = state.running && task === tl(state).task;
    return '<div class="tl-pop" id="tlp-' + esc(p.id) + '"' + (openId === p.id ? '' : ' hidden') + '><div class="tl-pt">' + esc(p.label) + '</div><div class="tl-pm">' + esc(name(state, p.profile)) + ' · ' + esc(DC.api.clock(p.at)) + '</div>' +
      '<div class="tl-pc">' + (p.n ? 'Changed here: ' + pl(p.n, 'file') : 'No files changed here') + '</div><div class="tl-pa">' +
      (p.n ? '<button class="tl-b" data-dc="tl-diff" data-t="' + esc(task) + '" data-id="' + esc(p.id) + '">View diff</button>' : '') +
      '<button class="tl-b" data-dc="tl-restore" data-t="' + esc(task) + '" data-id="' + esc(p.id) + '"' + (where ? ' disabled title="Stop the task first"' : '') + '>Restore to here</button></div></div>';
  }

  function strip(points, task, state, cls) {
    if (!points?.length) return '';
    return '<div class="tl ' + cls + '" role="group" aria-label="Task timeline"><div class="tl-row">' +
      points.map((p, i) => (i ? '<i class="tl-seg" aria-hidden="true"></i>' : '') + '<button class="tl-dot' + (openId === p.id ? ' on' : '') + '" style="--c:' + tone(state, p.profile) + ';--i:' + i + '" data-dc="tl-dot" data-id="' + esc(p.id) + '" aria-expanded="' + (openId === p.id) + '" aria-controls="tlp-' + esc(p.id) + '" title="' + esc(p.label + ' · ' + DC.api.clock(p.at)) + '"><span class="sr">' + esc(p.label) + '</span></button>').join('') +
      '</div>' + points.map(p => pop(p, task, state)).join('') + '</div>';
  }

  DC.on('top', state => { const t = tl(state); return t?.current?.length && state.job ? strip(t.current, t.task, state, 'cur') : ''; });
  DC.on('history', (h, state) => { const pts = tl(state)?.tasks?.[h.id]; return pts?.length ? '<div class="tl-hist"><div class="tl-hl">Timeline</div>' + strip(pts, h.id, state, 'hist') + '</div>' : ''; });

  DC.on('action:tl-dot', el => {
    const id = el.dataset.id, was = openId === id;
    openId = was ? '' : id;
    document.querySelectorAll('.tl-dot').forEach(b => { const on = b.dataset.id === openId; b.classList.toggle('on', on); b.setAttribute('aria-expanded', on); });
    document.querySelectorAll('.tl-pop').forEach(p => { p.hidden = p.id !== 'tlp-' + openId; });
    return true;
  });
  DC.on('action:tl-diff', el => { DC.api.post({ type: 'timeline:diff', task: el.dataset.t, id: el.dataset.id }); return true; });
  DC.on('action:tl-restore', el => { if (!el.disabled) DC.api.post({ type: 'timeline:restore', task: el.dataset.t, id: el.dataset.id }); return true; });
})();
