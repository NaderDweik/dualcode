// Steer a running task: the task box sends a note while the team works; running packages take a note of their own.
(function () {
  'use strict';
  const A = () => DC.api, $ = id => document.getElementById(id);
  const drafts = {}; let focusing = null;
  const steering = s => !!s && s.running && !s.job?.awaitingApproval;
  const queued = (s, i) => (s?.ext?.steer?.notes || []).filter(n => n.index === i);

  DC.on('package', (p, state) => {
    if (!p.running || !steering(state)) return '';
    const q = queued(state, p.index);
    return '<div class="pk-l">Note for this package</div><div class="sn" data-i="' + p.index + '"><div class="sn-row">' +
      '<input class="sn-in" data-i="' + p.index + '" maxlength="2000" autocomplete="off" placeholder="Tell this package what to do differently…" aria-label="Note for package ' + (p.index + 1) + '" value="' + A().esc(drafts[p.index] || '') + '">' +
      '<button class="btn" data-dc="steer-queue" type="button" title="Delivered with its next step">Queue</button>' +
      '<button class="btn" data-dc="steer-now" type="button" title="Restart this step now with your note">Apply now</button></div>' +
      (q.length ? '<ul class="sn-q" aria-label="Queued notes">' + q.map(n => '<li><span class="t">' + A().esc(n.text) + '</span><span class="s">' + (n.sent ? 'sent' : 'queued') + '</span></li>').join('') + '</ul>' : '') + '</div>';
  });

  DC.on('render', state => {
    const on = steering(state), t = $('prompt');
    $('composer').classList.toggle('steering', on);
    if (on && state.cwd && state.trusted) {
      t.placeholder = 'Send a note to the team…';
      t.setAttribute('aria-label', 'Note to the team. Enter sends it to the next step; Shift+Enter adds a line.');
    } else t.setAttribute('aria-label', 'Task');
    document.querySelectorAll('.sn-in').forEach(i => { if (Number(i.dataset.i) === focusing) { i.focus(); const n = i.value.length; i.setSelectionRange(n, n); } });
  });

  const send = (input, apply) => {
    const text = input.value.trim(), index = Number(input.dataset.i);
    if (!text) return;
    A().post({ type: 'steer', text, index, apply });
    input.value = ''; drafts[index] = ''; A().toast(apply ? 'Restarting this step with your note' : 'Note queued');
  };
  const act = apply => el => { const i = el.closest('.sn')?.querySelector('.sn-in'); if (i) send(i, apply); return true; };
  DC.on('action:steer-queue', act(false));
  DC.on('action:steer-now', act(true));

  document.addEventListener('input', e => { if (e.target.matches?.('.sn-in')) drafts[e.target.dataset.i] = e.target.value; });
  document.addEventListener('focusin', e => { if (e.target.matches?.('.sn-in')) focusing = Number(e.target.dataset.i); });
  document.addEventListener('pointerdown', e => { if (!e.target.closest?.('.sn')) focusing = null; });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && e.target.matches?.('.sn-in')) { focusing = null; e.target.blur(); return; }
    if (e.key !== 'Enter' || e.isComposing || e.shiftKey) return;
    if (e.target.matches?.('.sn-in')) { e.preventDefault(); send(e.target, e.altKey); return; }
    // The main task box: while a task runs, Enter is a note for the whole team.
    if (e.target.id === 'prompt' && steering(A().state) && A().state.cwd && A().state.trusted) {
      e.preventDefault(); e.stopImmediatePropagation();
      const t = e.target, text = t.value.trim();
      if (!text) return;
      A().post({ type: 'steer', text, index: null, apply: false });
      t.value = ''; t.dispatchEvent(new Event('input', { bubbles: true })); A().toast('Note queued for the team');
    }
  }, true);
})();
