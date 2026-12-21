// Composer chip "Team: …", Team tab card for sharing, and the banner offering a project's team file.
(function () {
  'use strict';
  const esc = v => DC.api.esc(v);
  let open = false, saving = false, draft = '', last = '', dismissed = false;
  const team = s => s?.ext?.team;

  DC.on('composer', state => {
    const t = team(state);
    if (!t?.presets.length) return '';
    const cur = t.presets.find(p => p.id === t.current);
    const label = t.next ? t.next + ' · next task' : cur?.name || 'Default';
    const menu = !open ? '' : '<div class="tm-menu" role="menu" aria-label="Team">' +
      '<div class="tm-h">Pick a team for the next task, or make it your default.</div>' +
      (t.next ? '<button class="tm-i" role="menuitem" data-dc="tm-clear"><span class="tm-n">Back to your own team</span></button>' : '') +
      t.presets.map(p => {
        const isCur = p.id === t.current && !t.next;
        return '<div class="tm-row"><button class="tm-i" role="menuitemradio" aria-checked="' + isCur + '" data-dc="tm-next" data-id="' + esc(p.id) + '"><span class="tm-n">' + esc(p.name) + '</span>' + (p.note ? '<span class="tm-s">' + esc(p.note) + '</span>' : '') + '</button>' +
          (isCur ? '<span class="tm-tag">Default</span>' : '<button class="tm-def" data-dc="tm-default" data-id="' + esc(p.id) + '" title="Make ' + esc(p.name) + ' the default team">Make default</button>') +
          (p.user ? '<button class="tm-x" data-dc="tm-del" data-id="' + esc(p.id) + '" title="Delete this saved team" aria-label="Delete saved team ' + esc(p.name) + '">×</button>' : '') + '</div>';
      }).join('') + '<div class="tm-sep"></div>' +
      (saving ? '<div class="tm-save"><input class="kit-in" data-tm-name value="' + esc(draft) + '" placeholder="Name this team" maxlength="30" aria-label="Team name"><button class="btn primary" data-dc="tm-save-go">Save</button></div>'
        : '<button class="tm-i" role="menuitem" data-dc="tm-save"><span class="tm-n">Save current team as…</span></button>') + '</div>';
    return '<div class="tm"><button class="tm-chip" data-dc="tm-toggle" aria-haspopup="menu" aria-expanded="' + open + '" title="Which models take which role, for the next task"><span class="tm-l">Team:</span> <b>' + esc(label) + '</b><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 6.5 3.5 3.5 3.5-3.5"/></svg></button>' + menu + '</div>';
  });

  const close = refocus => { open = false; saving = false; draft = ''; DC.api.render(); if (refocus) document.querySelector('.tm-chip')?.focus(); };
  const post = (type, extra) => DC.api.post({ type, ...extra });
  DC.on('render', () => {
    if (!open) return;
    const m = document.querySelector('.tm-menu');
    if (m && !m.contains(document.activeElement)) (last && m.querySelector(last)) ? m.querySelector(last).focus() : m.querySelector('button, input')?.focus();
  });
  DC.on('action:tm-toggle', () => { if (open) close(true); else { open = true; last = ''; DC.api.render(); } return true; });
  DC.on('action:tm-next', el => { post('team:apply', { id: el.dataset.id, mode: 'next' }); close(true); return true; });
  DC.on('action:tm-default', el => { post('team:apply', { id: el.dataset.id, mode: 'default' }); close(true); return true; });
  DC.on('action:tm-clear', () => { post('team:clear'); close(true); return true; });
  DC.on('action:tm-del', el => { post('team:delete', { id: el.dataset.id }); return true; });
  DC.on('action:tm-save', () => { saving = true; last = '[data-tm-name]'; DC.api.render(); return true; });
  DC.on('action:tm-save-go', () => { if (draft.trim()) post('team:save', { name: draft.trim() }); close(true); return true; });
  document.addEventListener('focusin', e => { const b = e.target.closest?.('.tm-menu [data-dc], .tm-menu input'); if (b) last = b.matches('input') ? '[data-tm-name]' : '[data-dc="' + b.dataset.dc + '"]' + (b.dataset.id ? '[data-id="' + CSS.escape(b.dataset.id) + '"]' : ''); });
  document.addEventListener('input', e => { if (e.target.matches?.('[data-tm-name]')) draft = e.target.value; });
  document.addEventListener('click', e => { if (open && !e.target.closest('.tm')) close(false); });
  document.addEventListener('keydown', e => {
    if (!open) return;
    if (e.target.matches?.('[data-tm-name]') && e.key === 'Enter') { e.preventDefault(); DC.emit('action:tm-save-go'); return; }
    if (e.key === 'Escape') { e.preventDefault(); close(true); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = [...document.querySelectorAll('.tm-menu .tm-i, .tm-menu .tm-def, .tm-menu input')], i = items.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
    }
  });

  // Sharing
  DC.on('team', state => {
    if (!team(state)) return '';
    return '<div class="section-head"><h2>Share this team</h2></div><div class="kit-card"><div class="kit-note">Roles, custom roles, playbook, saved teams and recipes. No sign-in details are included.</div>' +
      '<div class="kit-btns"><button class="btn" data-dc="tm-export">Export team…</button><button class="btn" data-dc="tm-import">Import team…</button><button class="btn" data-dc="tm-project" title="Writes .dualcode/team.json so everyone on this project can use it">Save to project</button></div></div>';
  });
  DC.on('action:tm-export', () => { post('team:export'); return true; });
  DC.on('action:tm-import', () => { post('team:import'); return true; });
  DC.on('action:tm-project', () => { post('team:toProject'); return true; });

  DC.on('top', state => {
    const p = team(state)?.project;
    if (!p?.exists || p.same || dismissed) return '';
    return '<div class="kit-banner" role="note"><span>This folder has its own team setup.</span><span class="kit-btns"><button class="link" data-dc="tm-use">Use this project’s team</button><button class="kit-ic" data-dc="tm-hide" title="Not now" aria-label="Dismiss"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg></button></span></div>';
  });
  DC.on('action:tm-use', () => { post('team:useProject'); return true; });
  DC.on('action:tm-hide', () => { dismissed = true; DC.api.render(); return true; });
})();
