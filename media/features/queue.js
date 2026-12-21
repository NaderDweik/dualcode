// Overnight queue (list above the task card, "Add to queue" and "Best of 2" chips in the composer) and the finished-queue report links.
(function () {
  'use strict';
  const A = () => DC.api, esc = s => A().esc(s);
  const q = s => s?.ext?.queue;
  const MARK = { queued: '', running: 'run', done: 'done', blocked: 'rework' };
  const WORD = { queued: 'Waiting', running: 'Running', done: 'Done', blocked: 'Blocked' };
  const waiting = x => x.items.filter(i => i.status === 'queued').length;

  DC.on('composer', state => {
    const x = q(state), on = !!state.ext?.duel?.armed;
    return '<div class="qc-row"><button type="button" class="qc-chip' + (on ? ' on' : '') + '" data-dc="bo-toggle" aria-pressed="' + on + '" title="Build the next task on two models at once. A reviewer keeps the better result. Uses about twice the tokens."><span class="rl">Best of 2</span><span class="rv sw" aria-hidden="true"></span></button>' +
      '<button type="button" class="qc-chip" data-dc="q-add" title="Run this task later, after the ones already waiting, even while you are away."><span class="rl">Add to queue' + (x && waiting(x) ? ' · ' + waiting(x) : '') + '</span><span class="rv">Alt+Enter</span></button></div>';
  });

  DC.on('top', state => {
    const x = q(state);
    if (!x?.items.length) return '';
    const n = waiting(x), live = x.running && !x.paused;
    const head = x.paused ? 'Paused' : live ? (x.waitUntil ? 'Waiting for capacity' : 'Running') : n + ' ready';
    const act = !x.running || x.paused ? '<button class="link" data-dc="q-start">' + (x.paused ? 'Resume' : 'Start queue') + '</button>' : '<button class="link" data-dc="q-pause">Pause</button>';
    const rows = x.items.map((i, k) => {
      const open = x.items.filter(o => o.status === 'queued'), pos = open.findIndex(o => o.id === i.id);
      const ctl = i.status === 'queued' ? '<span class="q-c"><button class="q-b" data-dc="q-up" data-id="' + esc(i.id) + '" aria-label="Move earlier"' + (pos < 1 ? ' disabled' : '') + '>↑</button><button class="q-b" data-dc="q-down" data-id="' + esc(i.id) + '" aria-label="Move later"' + (pos < 0 || pos >= open.length - 1 ? ' disabled' : '') + '>↓</button><button class="q-b" data-dc="q-rm" data-id="' + esc(i.id) + '" aria-label="Remove from queue">×</button></span>'
        : i.historyId ? '<button class="link q-o" data-dc="q-open" data-id="' + esc(i.historyId) + '">Report</button>' : '';
      return '<li class="q-i ' + i.status + '"><span class="mark ' + MARK[i.status] + '" title="' + WORD[i.status] + '"></span><span class="q-g" title="' + esc(i.goal) + '">' + esc(i.goal) + '</span>' + ctl +
        (i.note ? '<span class="q-n2">' + esc(i.note) + '</span>' : '') + '</li>';
    }).join('');
    const wait = x.waitUntil && live ? '<div class="q-w">No account has room. Continues on its own at ' + esc(A().clock(x.waitUntil)) + '.</div>' : '';
    return '<section class="q" aria-label="Task queue"><div class="q-h"><b>Queue</b><span class="q-s">' + esc(head) + '</span><span class="q-sp"></span>' + act + '<button class="link" data-dc="q-clear">Clear</button></div>' + wait + '<ol class="q-l">' + rows + '</ol></section>';
  });

  DC.on('report', entry => {
    if (!entry.queue?.length) return '';
    return '<ul class="q-rep">' + entry.queue.map(i => '<li><span class="mark ' + MARK[i.status] + '"></span><span class="q-g" title="' + esc(i.goal) + '">' + esc(i.goal) + '</span>' +
      (i.historyId ? '<button class="link" data-dc="q-open" data-id="' + esc(i.historyId) + '">Open</button>' : '') + '</li>').join('') + '</ul>';
  });

  const send = (type, extra) => { A().post({ type, ...extra }); return true; };
  DC.on('action:bo-toggle', () => send('duel:set', { value: !DC.api.state?.ext?.duel?.armed }));
  DC.on('action:q-add', () => {
    const t = document.getElementById('prompt'), text = t.value.trim();
    if (!text) { A().toast('Write the task first, then add it to the queue.'); t.focus(); return true; }
    send('queue:add', { prompt: text, mode: A().ui.mode, preference: A().ui.preference, duel: !!DC.api.state?.ext?.duel?.armed });
    A().fillTask('', true); A().toast('Added to the queue');
    return true;
  });
  DC.on('action:q-start', () => send('queue:start'));
  DC.on('action:q-pause', () => send('queue:pause'));
  DC.on('action:q-clear', () => send('queue:clear'));
  DC.on('action:q-rm', el => send('queue:remove', { id: el.dataset.id }));
  DC.on('action:q-up', el => send('queue:move', { id: el.dataset.id, dir: -1 }));
  DC.on('action:q-down', el => send('queue:move', { id: el.dataset.id, dir: 1 }));
  DC.on('action:q-open', el => {
    A().selectTab('history'); A().post({ type: 'history' });
    setTimeout(() => document.querySelector('[data-hopen="' + CSS.escape(el.dataset.id) + '"]')?.click(), 180);
    return true;
  });
})();
