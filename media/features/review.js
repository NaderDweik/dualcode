// Review before it lands: summary + inline diff viewer in an expanded package, accept / reject per hunk, per file, or for the package.
(function () {
  const esc = v => DC.api.esc(v);
  const data = {}, asked = new Set(), shut = new Set(); // data[index] = diff lines; shut = file sections the user collapsed
  const rv = s => s?.ext?.review;
  const pl = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  const delta = (a, d) => '<span class="rv-a">+' + a + '</span> <span class="rv-d">−' + d + '</span>';
  const keyOf = (i, f) => i + '|' + f;

  function numbered(h) {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(h.header || '');
    let a = m ? +m[1] : 0, b = m ? +m[2] : 0;
    return h.lines.map(l => {
      const t = l[0], x = l.slice(1);
      const old = t === '+' ? '' : a++, now = t === '-' ? '' : b++;
      return '<div class="rv-l ' + (t === '+' ? 'add' : t === '-' ? 'del' : t === '\\' ? 'note' : '') + '"><span class="rv-n">' + old + '</span><span class="rv-n">' + now + '</span><span class="rv-t">' + esc(x || ' ') + '</span></div>';
    }).join('') + (h.more ? '<div class="rv-l note"><span class="rv-n"></span><span class="rv-n"></span><span class="rv-t">… ' + pl(h.more, 'more line') + '</span></div>' : '');
  }

  function hunk(i, f, h, n) {
    const done = h.state !== 'pending';
    const act = done ? '<span class="rv-st ' + h.state + '">' + ({ accepted: 'Accepted', rejected: 'Rejected', conflict: 'Could not revert' }[h.state] || h.state) + '</span>'
      : '<button class="rv-b" data-dc="rv-hunk" data-i="' + i + '" data-f="' + esc(f.path) + '" data-h="' + n + '" data-d="accept">Accept</button><button class="rv-b" data-dc="rv-hunk" data-i="' + i + '" data-f="' + esc(f.path) + '" data-h="' + n + '" data-d="reject">Reject</button>';
    return '<div class="rv-h' + (h.state === 'rejected' ? ' rejected' : '') + '"><div class="rv-hh"><span class="rv-hd">' + esc(h.header) + '</span><span class="rv-ha">' + act + '</span></div><div class="rv-code">' + numbered(h) + '</div></div>';
  }

  function files(i, item) {
    const d = data[i];
    return item.files.map((f, fi) => {
      const open = !shut.has(keyOf(i, f.path));
      const full = d && d.v === item.v ? d.files[fi] : null;
      return '<div class="rv-f"><div class="rv-fh"><button class="rv-tog" data-dc="rv-file" data-i="' + i + '" data-f="' + esc(f.path) + '" aria-expanded="' + open + '" title="' + esc(f.path) + '"><span class="rv-ch" aria-hidden="true"></span><span class="rv-name">' + esc(f.path) + '</span></button>' +
        '<span class="rv-sum">' + delta(f.add, f.del) + '</span><button class="rv-b" data-dc="rv-open" data-i="' + i + '" data-f="' + esc(f.path) + '" title="Open in the diff editor">Diff</button></div>' +
        (open ? '<div class="rv-body">' + (full ? full.hunks.map((h, n) => hunk(i, f, h, n)).join('') : '<div class="rv-wait">Loading…</div>') + '</div>' : '') + '</div>';
    }).join('');
  }

  DC.on('package', (pkg, state) => {
    const r = rv(state), item = r?.items.find(x => x.index === pkg.index);
    if (!item) return '';
    if (item.pending && (!data[item.index] || data[item.index].v !== item.v) && !asked.has(item.index + ':' + item.v)) { asked.add(item.index + ':' + item.v); DC.api.post({ type: 'review:load', index: item.index }); }
    const head = item.pending ? (pkg.status === 'done' ? 'Ready for you' : 'Waiting for review') : 'Reviewed';
    const bits = [head + ' · ' + delta(item.add, item.del) + ' in ' + pl(item.files.length, 'file'), item.conflicts ? pl(item.conflicts, 'change') + ' not reverted' : ''].filter(Boolean);
    return '<div class="pk-l">Changes</div><div class="rv"><div class="rv-top"><span class="rv-title ' + (item.pending ? 'pending' : '') + '">' + bits.join(' · ') + '</span></div>' +
      (item.pending ? '<div class="rv-bar"><button class="rv-b primary" data-dc="rv-pkg" data-i="' + item.index + '" data-d="accept">Accept all</button><button class="rv-b" data-dc="rv-pkg" data-i="' + item.index + '" data-d="reject">Reject package</button></div>' : '') +
      files(item.index, item) + '</div>';
  });

  DC.on('taskActions', (job, state) => {
    const r = rv(state);
    return r?.holding && r.items.filter(x => x.pending).length > 1 ? '<button class="btn" data-dc="rv-all">Accept all changes</button>' : '';
  });

  DC.on('message', m => {
    if (m.type !== 'review:data') return false;
    data[m.index] = { v: m.v, files: m.files };
    DC.api.render();
    return true;
  });

  DC.on('action:rv-hunk', el => { DC.api.post({ type: 'review:decide', index: +el.dataset.i, file: el.dataset.f, hunk: +el.dataset.h, decision: el.dataset.d }); return true; });
  DC.on('action:rv-pkg', el => { DC.api.post({ type: 'review:decide', index: +el.dataset.i, decision: el.dataset.d }); return true; });
  DC.on('action:rv-all', () => { DC.api.post({ type: 'review:acceptAll' }); return true; });
  DC.on('action:rv-open', el => { DC.api.post({ type: 'review:diff', index: +el.dataset.i, file: el.dataset.f }); return true; });
  DC.on('action:rv-file', el => { const k = keyOf(el.dataset.i, el.dataset.f); if (shut.has(k)) shut.delete(k); else shut.add(k); DC.api.render(); return true; });
})();
