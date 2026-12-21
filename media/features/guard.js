// Command guard: decision card when a step was stopped on a risky command, and the "Command guard" card on the Team tab.
(function () {
  'use strict';
  const A = () => DC.api;

  DC.on('top', state => {
    const p = state.ext?.guard?.pending;
    if (!p) return '';
    const { esc } = A();
    return '<section class="gd-card" role="alertdialog" aria-labelledby="gd-t" aria-describedby="gd-d" data-id="' + esc(p.id) + '">' +
      '<h3 id="gd-t">Risky command stopped</h3>' +
      '<p id="gd-d" class="gd-why">' + esc(p.why) + '.' + (p.profile ? ' <span class="gd-by">' + esc(A().label ? A().label(p.profile) : p.profile) + '</span>' : '') + '</p>' +
      '<code class="gd-cmd">' + esc(p.command) + '</code>' +
      '<div class="gd-btns"><button class="btn primary" type="button" data-dc="gd-once">Allow once</button>' +
      '<button class="btn" type="button" data-dc="gd-always" title="Stored for this project. You can remove it on the Team tab.">Always allow in this project</button>' +
      '<button class="btn gd-stop" type="button" data-dc="gd-stop">Stop task</button></div></section>';
  });

  DC.on('team', state => {
    const g = state.ext?.guard;
    if (!g) return '';
    const { esc } = A();
    const rows = (g.allow || []).map(c => '<li><code>' + esc(c) + '</code><button class="link" type="button" data-dc="gd-remove" data-cmd="' + esc(c) + '" aria-label="Remove ' + esc(c) + ' from the allow-list">Remove</button></li>').join('');
    return '<div class="section-head"><h2>Command guard</h2></div>' +
      '<div class="gd-team">' +
      '<label class="gd-switch"><input type="checkbox" data-dc="gd-toggle"' + (g.enabled ? ' checked' : '') + '><span>Ask before risky commands</span></label>' +
      '<p class="gd-note">DualCode stops the task on the first risky command it sees: git push, rm -rf outside the project, git reset --hard, sudo, curl piped to a shell, writes outside the folder and a few more. The CLI may already have run it when DualCode sees it, so Claude also gets a deny list for the clearest patterns. Codex is sandboxed to the workspace.</p>' +
      '<div class="gd-l">Always allowed in this project</div>' +
      (rows ? '<ul class="gd-list">' + rows + '</ul>' : '<p class="gd-empty">Nothing yet. Choose “Always allow” on a stopped command, or add one here.</p>') +
      '<form class="gd-add" data-dc-form="gd-add"><input class="gd-in" type="text" maxlength="500" autocomplete="off" spellcheck="false" placeholder="git push origin main" aria-label="Command to always allow"><button class="btn" type="submit">Add</button></form></div>';
  });

  const decide = choice => () => { const c = document.querySelector('.gd-card'); A().post({ type: 'guardDecide', id: c?.dataset.id, choice }); return true; };
  DC.on('action:gd-once', decide('once'));
  DC.on('action:gd-always', decide('always'));
  DC.on('action:gd-stop', decide('stop'));
  DC.on('action:gd-remove', el => { A().post({ type: 'guardRemove', command: el.dataset.cmd }); return true; });
  DC.on('action:gd-toggle', el => { A().post({ type: 'guardToggle', on: el.checked }); return true; });
  document.addEventListener('submit', e => {
    const f = e.target.closest?.('[data-dc-form="gd-add"]');
    if (!f) return;
    e.preventDefault();
    const i = f.querySelector('.gd-in'), command = i.value.trim();
    if (command) { A().post({ type: 'guardAllow', command }); i.value = ''; }
  });
})();
