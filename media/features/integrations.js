(function () {
  'use strict';
  const esc = value => DC.api.esc(value);
  const chip = issue => issue ? '<span class="issue-chip">Issue #' + esc(issue.number) + ' · ' + esc(issue.title) + '</span>' : '';
  const button = (name, label, id) => '<button class="btn" data-dc="' + name + '" data-id="' + esc(id) + '">' + label + '</button>';
  const entry = el => DC.api.entries.find(e => e.id === el.dataset.id);
  DC.on('taskActions', (_, state) => chip(state.ext?.issue));
  DC.on('empty', () => '<button class="quick-row" data-dc="reviewPR"><b>Review a pull request…</b><small>Compare independent reviews of a GitHub diff</small></button>');
  DC.on('action:reviewPR', () => { DC.api.post({ type: 'reviewPR' }); return true; });
  DC.on('team', state => {
    const servers = state.ext?.tools || [];
    return '<section class="mcp-tools"><div class="section-head"><h2>Tools (MCP)</h2><button class="link" data-dc="editServers">Configure</button></div>' +
      '<div class="mcp-list"><div>Share tools with selected roles in Claude Code and Codex.</div>' +
      servers.map(s => '<div class="mcp-server"><b>' + esc(s.name) + '</b><span>' +
        (s.invalid ? 'Check settings' : s.roles.length ? s.roles.map(esc).join(' · ') : 'No active roles') + '</span></div>').join('') +
      (!servers.length ? '<div class="mcp-server">No servers configured</div>' : '') + '</div></section>';
  });
  DC.on('action:editServers', () => { DC.api.post({ type: 'editServers' }); return true; });

  DC.on('report', e => {
    if (e.pullRequest) return '<div class="row-actions">' + button('postReview', 'Post as PR comment', e.id) + '</div>';
    const s = e.shipping;
    if (!s) return chip(e.issue);
    return chip(e.issue) + '<div class="ship">' + (e.files?.length ? '<h3>Suggested commit message</h3><pre>' + esc(s.message) + '</pre>' : '') +
      '<div class="row-actions">' + (e.files?.length ? button('copyCommit', 'Copy', e.id) : '') +
      (!e.undone && e.files?.length ? button('commitTask', 'Commit…', e.id) : '') +
      (!e.undone && s.draft ? button('draftPR', 'Draft PR…', e.id) : '') + '</div></div>';
  });
  DC.on('action:copyCommit', el => {
    navigator.clipboard.writeText(entry(el).shipping.message).then(() => DC.api.toast('Copied'), () => DC.api.toast('Could not copy'));
    return true;
  });

  // Keep the dialog outside the log so state updates cannot replace an in-progress edit.
  let dialog;
  function open(e, action) {
    const draft = action === 'draft', comment = action === 'comment';
    const title = draft ? 'Create draft PR' : comment ? 'Post as PR comment' : 'Commit';
    const files = (e.files || []).map(f => '- ' + f.path + ' (' + f.status + ')').join('\n');
    const dirty = e.shipping?.dirty || [];
    const noChanges = !comment && !files;
    dialog = document.createElement('dialog');
    dialog.className = 'ship-dialog';
    dialog.dataset.id = e.id;
    dialog.setAttribute('aria-label', title);
    dialog.innerHTML = '<div class="mform"><div class="mtitle">' + (draft ? 'Draft pull request' : comment ? 'Post review' : 'Commit task changes') + '</div>' +
      (comment ? '<div>' + esc(e.pullRequest) + '</div><pre>' + esc(e.text) + '</pre>' :
        (draft ? '<label>Branch name<input class="in" name="branch"></label>' : '') +
        '<label>Commit message<textarea class="in" rows="5" name="message"></textarea></label>' +
        (draft ? '<label>PR title<input class="in" name="title"></label><label>Body (Markdown)<textarea class="in" rows="7" name="body"></textarea></label>' : '') +
        (noChanges ? '<div>No task changes to commit.</div>' :
          '<div>' + (draft ? 'Creates a branch, commits these files and pushes to origin.' : 'Commits these files on the current branch.') + '</div><pre>' + esc(files) + '</pre>') +
        (dirty.length ? '<div class="ship-warning">Includes earlier edits in ' + dirty.map(esc).join(', ') + '.</div>' : '')) +
      '<pre class="ship-error" role="alert" hidden></pre><div class="row-actions"><button class="btn primary" data-confirm' + (noChanges ? ' disabled' : '') + '>' + title +
      '</button><button class="btn" data-cancel>Cancel</button></div></div>';
    const fields = [...dialog.querySelectorAll('[name]')];
    if (!comment) {
      const message = e.shipping.message, subject = message.split('\n')[0];
      const slug = subject.replace(/^\w+: /, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const defaults = { message, branch: 'dualcode/' + (slug || 'changes'), title: subject,
        body: [e.text, e.firstLook && '## First look\n' + e.firstLook, e.deferred?.length && '## Left for you\n' + e.deferred.map(d => '- ' + d).join('\n'),
          files && '## Changed files\n' + files].filter(Boolean).join('\n\n') };
      for (const field of fields) field.value = defaults[field.name];
    }
    const confirm = dialog.querySelector('[data-confirm]');
    const cancel = dialog.querySelector('[data-cancel]');
    cancel.onclick = () => dialog.close();
    dialog.oncancel = event => { if (cancel.disabled) event.preventDefault(); };
    confirm.onclick = () => {
      confirm.disabled = cancel.disabled = true;
      confirm.textContent = 'Working…';
      confirm.dataset.title = title;
      dialog.querySelector('.ship-error').hidden = true;
      DC.api.post({ type: 'publishTask', action, id: e.id, ...Object.fromEntries(fields.map(f => [f.name, f.value])) });
    };
    dialog.onclose = event => event.target.remove();
    document.body.appendChild(dialog);
    dialog.showModal();
    return true;
  }
  DC.on('action:commitTask', el => open(entry(el), 'commit'));
  DC.on('action:draftPR', el => open(entry(el), 'draft'));
  DC.on('action:postReview', el => open(entry(el), 'comment'));
  DC.on('message', m => {
    if (!dialog?.open || dialog.dataset.id !== m.id) return;
    if (m.type === 'published') { dialog.close(); return true; }
    if (m.type !== 'publishError') return;
    const confirm = dialog.querySelector('[data-confirm]');
    confirm.disabled = dialog.querySelector('[data-cancel]').disabled = false;
    confirm.textContent = confirm.dataset.title;
    const error = dialog.querySelector('.ship-error');
    error.textContent = m.text;
    error.hidden = false;
    error.scrollIntoView({ block: 'nearest' });
    return true;
  });
})();
