// DualCode panel script. Receives the whole view model as `state`, and log entries one at a time.
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  const saved = vscode.getState() || {};
  const ui = { tab: saved.tab || 'session', mode: saved.mode || 'workflow', preference: saved.preference || 'auto', draft: saved.draft || '' };
  let state = null, entries = [], probing = false, toastTimer = 0;
  const persist = () => vscode.setState({ ...ui, draft: $('prompt').value });

  const PHASES = [['plan', 'Plan'], ['work', 'Build'], ['review', 'Review'], ['final', 'Final']];
  const ROLE_TEXT = {
    lead: ['Lead', 'Plans, decides, final pass'], supervisor: ['Supervisor', 'Builds medium work'],
    worker: ['Worker', 'Builds from a spec'], reviewer: ['Reviewer', 'Verifies every package']
  };
  const ICON = {
    check: '<svg viewBox="0 0 16 16"><path d="m3.5 8.5 3 3 6-7"/></svg>',
    arrow: '<svg viewBox="0 0 16 16"><path d="M3 8h9.5M9 4.5 12.5 8 9 11.5"/></svg>',
    info: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.75"/><path d="M8 7.25v3.5M8 5.1v.01"/></svg>',
    warn: '<svg viewBox="0 0 16 16"><path d="M8 2.75 14 13.25H2z"/><path d="M8 6.75v3M8 11.6v.01"/></svg>',
    x: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.75"/><path d="m6 6 4 4M10 6l-4 4"/></svg>',
    clock: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="5.75"/><path d="M8 5v3.25l2 1.25"/></svg>',
    tool: '<svg viewBox="0 0 16 16"><path d="M5.5 3.5h-2v9h2M10.5 3.5h2v9h-2"/></svg>'
  };
  // Empty-state shortcuts. prompt(file) returns the task text, or '' when the row cannot run yet.
  const QUICK = [
    { name: 'Fix the failing tests', note: 'Runs tests, fixes the cause',
      prompt: () => 'Run the test suite, find why the failing tests fail, fix the root cause in the code (not the tests unless a test is wrong), and run the suite again until it passes.' },
    { name: 'Review my uncommitted changes', note: 'Read-only review, ranked by severity',
      prompt: () => 'Review my uncommitted changes (git diff and new files). Report bugs, risky edits and missing tests, ranked by severity, with file:line. Do not change any files.' },
    { name: 'Write tests for the current file', note: 'Uses your current test setup', off: 'Open a file first',
      prompt: file => { const f = file.replace(/`/g, ''); return f ? 'Write thorough tests for `' + f + '` using the project\'s existing test setup. Cover normal cases, edge cases and errors, and run them until they pass.' : ''; } },
    { name: 'Explain this project', note: 'Answers in chat, changes nothing', chat: true,
      prompt: () => 'Explain this project to a new developer: what it does, how it is structured, how to run and test it, and the three files to read first. Do not change any files.' }
  ];

  // ——— formatting ———
  const escRaw = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // The engine writes times as ISO strings; show them in the reader's own clock.
  const esc = s => escRaw(s).replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, t => clock(Date.parse(t)));
  const now = () => Date.now();
  function duration(ms) {
    const m = Math.max(1, Math.round(ms / 60000));
    if (m < 60) return m + ' min';
    const h = Math.floor(m / 60), r = m % 60;
    if (h < 24) return h + ' hr' + (r ? ' ' + r + ' min' : '');
    const d = Math.floor(h / 24), hr = h % 24;
    return d + ' day' + (d > 1 ? 's' : '') + (hr ? ' ' + hr + ' hr' : '');
  }
  function short(ms) {
    const m = Math.max(1, Math.round(ms / 60000));
    if (m < 60) return m + 'm';
    const h = Math.floor(m / 60);
    if (h < 24) return h + 'h ' + String(m % 60).padStart(2, '0') + 'm';
    return Math.floor(h / 24) + 'd ' + (h % 24) + 'h';
  }
  function clock(t) {
    const d = new Date(t), today = new Date();
    const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    if (d.toDateString() === today.toDateString()) return time;
    return d.toLocaleDateString(undefined, { weekday: 'short' }) + ' ' + time;
  }
  function resetText(iso) {
    if (!iso) return '';
    const t = Date.parse(iso), left = t - now();
    if (left <= 0) return 'Reset ' + clock(t);
    return left < 24 * 36e5 ? 'Resets in ' + duration(left) : 'Resets ' + clock(t);
  }
  function ago(iso) {
    if (!iso) return '';
    const ms = now() - (typeof iso === 'number' ? iso : Date.parse(iso));
    if (ms < 60000) return 'just now';
    return duration(ms) + ' ago';
  }
  const fmt = n => n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k' : String(n || 0);
  const level = p => (p >= 100 ? 'full' : p >= 80 ? 'high' : 'ok');
  const pct = p => (p < 10 && p % 1 ? p.toFixed(1) : Math.round(p)) + '%';

  // Small, safe Markdown: fences, lists, headings, paragraphs, inline code and bold. Everything is escaped first.
  function markdown(src) {
    const inline = t => esc(t).replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    const out = [];
    let para = [], list = null, fence = null;
    const flush = () => {
      if (para.length) { out.push('<p>' + para.map(inline).join('<br>') + '</p>'); para = []; }
      if (list) { out.push('<' + list.tag + '>' + list.items.map(i => '<li>' + inline(i) + '</li>').join('') + '</' + list.tag + '>'); list = null; }
    };
    for (const line of String(src || '').replace(/\r/g, '').split('\n')) {
      if (fence) {
        if (/^\s*```/.test(line)) { out.push('<pre><code>' + escRaw(fence.join('\n')) + '</code></pre>'); fence = null; } else fence.push(line);
        continue;
      }
      if (/^\s*```/.test(line)) { flush(); fence = []; continue; }
      if (!line.trim()) { flush(); continue; }
      const ul = line.match(/^\s*[-*•] (.*)$/), ol = line.match(/^\s*\d+[.)] (.*)$/), h = line.match(/^#{1,4} (.*)$/);
      if (ul || ol) {
        const tag = ul ? 'ul' : 'ol';
        if (para.length || (list && list.tag !== tag)) flush();
        list = list || { tag, items: [] };
        list.items.push((ul || ol)[1]);
        continue;
      }
      if (h) { flush(); out.push('<h4>' + inline(h[1]) + '</h4>'); continue; }
      if (list) flush();
      para.push(line);
    }
    if (fence) out.push('<pre><code>' + escRaw(fence.join('\n')) + '</code></pre>');
    flush();
    return out.join('');
  }

  // ——— naming ———
  const profileById = id => state?.profiles.find(p => p.id === id);
  const label = id => profileById(id)?.label || id || '';
  function accountName(id) {
    const [cli, dir] = id.split(':');
    const base = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini' }[cli];
    if (!base) return label(id);
    return dir ? base + ' · ' + dir.split(/[\\/]/).filter(Boolean).pop().replace(/^\./, '') : base;
  }
  function accountsInOrder() {
    const seen = [];
    for (const p of state.profiles) if (p.enabled && !seen.includes(p.account)) seen.push(p.account);
    return seen;
  }
  function liveWindows(acct) {
    return (acct?.windows || []).map(w => (w.resetsAt && Date.parse(w.resetsAt) <= now() ? { ...w, usedPercent: 0, expired: true } : w));
  }
  function accountStatus(acct) {
    if (!acct) return { tone: '', text: 'Checking…' };
    if (acct.installed === false) return { tone: 'bad', text: 'Not installed' };
    if (acct.compatible === false) return { tone: 'bad', text: 'Not compatible' };
    if (acct.connected === false) return { tone: 'bad', text: 'Signed out' };
    if (acct.cooldownUntil) return { tone: 'wait', text: 'At limit · back ' + clock(acct.cooldownUntil) };
    if (acct.connected) return { tone: 'ok', text: acct.detail && acct.detail !== 'Subscription' ? acct.detail : 'Signed in' };
    return { tone: '', text: acct.installed ? 'Installed' : 'Unknown' };
  }

  const needsInstall = acct => acct?.installed === false || acct?.compatible === false;
  const canSignIn = (acct, p) => !!acct && !needsInstall(acct) && p?.cli !== 'stdio';
  // First-run checklist row: status text and dot tone come from accountStatus(); at most one action per account.
  function setupRow(id) {
    const acct = state.accounts[id], p = state.profiles.find(x => x.account === id);
    const st = accountStatus(acct);
    const act = !acct || p?.cli === 'stdio' ? '' : needsInstall(acct) ? '<button class="btn" data-install="' + esc(p.id) + '">' + (acct.installed === false ? 'Install' : 'Install official') + '</button>'
      : acct.connected === false ? '<button class="btn" data-signin="' + esc(p.id) + '">Sign in</button>' : '';
    return { needs: !!act, html: '<div class="srow"><b>' + esc(accountName(id)) + '</b><span class="sstate ' + st.tone + '"><i></i>' + esc(st.text) + '</span>' + act + '</div>' };
  }

  // ——— render ———
  function render() {
    if (!state) return;
    const app = $('app');
    app.classList.toggle('running', state.running);
    $('folder').textContent = state.folder || 'No folder open';
    const job = state.job;
    const tone = state.running ? 'run' : job?.wake ? 'wait' : job?.workflow?.phase === 'blocked' ? 'bad' : 'idle';
    $('state').dataset.tone = tone;
    $('state-text').textContent = state.running ? 'Working' : job?.wake ? 'Waiting for capacity' : job?.workflow?.phase === 'blocked' ? 'Blocked' : state.busyElsewhere ? 'Busy in another folder' : 'Idle';
    $('btn-send').hidden = state.running;
    $('btn-stop').hidden = !state.running;
    $('composer').classList.toggle('locked', !state.cwd || !state.trusted);
    $('prompt').placeholder = !state.cwd ? 'Open a folder to start' : !state.trusted ? 'Trust this folder to run tasks' : state.job?.awaitingApproval ? 'What should change in the plan?' : ui.mode === 'direct' ? 'Ask or instruct one model' : 'Describe the outcome you want';
    updateSend();
    renderPicker();
    renderCapacity();
    renderTask();
    renderEmpty();
    renderUsage();
    if (!teamBusy()) renderTeam();
  }

  function renderPicker() {
    const sel = $('preference');
    const opts = [['auto', 'Auto · balanced']]
      .concat(state.profiles.filter(p => p.enabled).map(p => [p.id, p.label]));
    const html = opts.map(([v, t]) => '<option value="' + esc(v) + '">' + esc(t) + '</option>').join('');
    if (sel.dataset.html !== html) { sel.innerHTML = html; sel.dataset.html = html; }
    if (!opts.some(o => o[0] === ui.preference)) ui.preference = 'auto';
    sel.value = ui.preference;
    document.querySelectorAll('.seg button').forEach(b => b.setAttribute('aria-checked', String(b.dataset.mode === ui.mode)));
  }

  function meter(p, stale) {
    return '<div class="meter" data-level="' + level(p) + '"' + (stale ? ' data-stale="true"' : '') + ' role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + Math.round(p) + '"><i style="width:' + Math.min(100, p) + '%"></i></div>';
  }

  function renderCapacity() {
    const rows = accountsInOrder().map(id => {
      const acct = state.accounts[id];
      const st = accountStatus(acct);
      // The strip shows the account-wide window closest to its limit; per-model windows are on the Usage tab.
      const windows = liveWindows(acct).filter(w => w.appliesTo === 'all');
      const firstProfile = state.profiles.find(p => p.account === id);
      if (st.tone === 'bad') return '<div class="cap off"><b>' + esc(accountName(id)) + '</b><span>' + esc(st.text) + '</span>' +
        (canSignIn(acct, firstProfile) ? '<button class="link" data-signin="' + esc(firstProfile.id) + '">Sign in</button>' : '<span></span>') + '</div>';
      if (!windows.length) return '<div class="cap"><b>' + esc(accountName(id)) + '</b><span></span><span class="num">' + (acct?.cooldownUntil ? 'back ' + esc(clock(acct.cooldownUntil)) : acct ? 'not reported' : '…') + '</span></div>';
      const bind = windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
      const left = bind.resetsAt ? Date.parse(bind.resetsAt) - now() : 0;
      return '<div class="cap" title="' + esc(bind.label + ' · ' + pct(bind.usedPercent) + ' used' + (bind.resetsAt ? ' · ' + resetText(bind.resetsAt) : '')) + '"><b>' + esc(accountName(id)) + '</b>' +
        meter(bind.usedPercent, bind.expired) + '<span class="num">' + pct(bind.usedPercent) + (left > 0 ? ' · ' + short(left) : '') + '</span></div>';
    });
    $('capacity').innerHTML = rows.join('');
  }

  function renderTask() {
    const job = state.job, el = $('task');
    const show = job && (!job.finished || job.workflow?.phase === 'blocked') && job.mode === 'workflow';
    el.hidden = !show;
    if (!show) return;
    const w = job.workflow;
    const order = PHASES.map(p => p[0]);
    const cur = w.phase === 'done' ? 4 : w.phase === 'blocked' ? -1 : order.indexOf(w.phase === 'approve' ? 'plan' : w.phase);
    const track = PHASES.map(([id], i) => '<i class="' + (i < cur ? 'done' : i === cur ? 'now' : '') + '"></i>').join('');
    const labels = PHASES.map(([, t], i) => '<span class="' + (i === cur ? 'now' : '') + '">' + t + '</span>').join('');
    const pkgs = job.awaitingApproval ? w.packages.map(p => '<li class="pkg ask" data-open="0"><span class="mark"></span><span class="g">' + esc(p.goal) + '</span>' +
      '<div class="more"><div>' + esc(p.files) + '</div><div>Done when: ' + esc(p.check) + '</div></div></li>').join('') : w.packages.map(p => {
      const m = p.running ? 'run' : p.status === 'done' ? 'done' : p.status === 'review' ? 'review' : p.failures ? 'rework' : '';
      if (p.running && !pkSeen.has(p.index)) { pkSeen.add(p.index); if (!pkOpen.size) pkOpen.add(p.index); }
      liveTail[p.index] = p.tail || '';
      const open = pkOpen.has(p.index);
      const sec = (t, html) => '<div class="pk-l">' + t + '</div>' + html;
      const body = (p.files ? sec('Files', '<div class="pk-t">' + esc(p.files) + '</div>') : '') + (p.check ? sec('Done-check', '<div class="pk-t">' + esc(p.check) + '</div>') : '') +
        (p.running || p.tail ? sec(p.running ? 'Live<span class="live">● live</span>' : 'Last output', '<div class="pk-tail" data-i="' + p.index + '"><pre>' + esc(p.tail || '') + '</pre></div>') : '') +
        (p.report ? sec('Report', '<div class="pk-md body">' + markdown(p.report) + '</div>') : '') + (p.review ? sec('Review', '<div class="pk-md body">' + markdown(p.review) + '</div>') : '');
      return '<li class="pkg pk' + (p.status === 'done' ? ' done' : '') + (open ? ' open' : '') + '" data-i="' + p.index + '"><div class="pk-head" role="button" tabindex="0" aria-expanded="' + open + '"><span class="mark ' + m + '"></span><span class="g" title="' + esc(p.goal) + '">' + esc(p.goal) + '</span><span class="by">' + esc(p.by ? label(p.by) : p.failures ? 'retry ' + p.failures : '') + '</span><span class="chev" aria-hidden="true"></span></div>' +
        (body ? '<div class="pk-body">' + body + '</div>' : '') + '</li>';
    }).join('');
    const keep = {};
    el.querySelectorAll('.pk-tail').forEach(b => { keep[b.dataset.i] = b.scrollHeight - b.scrollTop - b.clientHeight < 8 ? -1 : b.scrollTop; });
    const actions = [];
    if (job.awaitingApproval) actions.push('<button class="btn primary" data-act="approve">Build it</button>');
    if (state.canResume) actions.push('<button class="btn primary" data-act="resume">Resume</button>');
    if (!state.running && !job.finished) actions.push('<button class="btn" data-act="close">Close task</button>');
    actions.push('<button class="btn" data-act="openProgress">Progress file</button>');
    el.innerHTML = '<div class="task-goal">' + esc(job.goal) + '</div>' +
      '<div class="task-status">' + esc(job.status) + '</div>' +
      '<div class="track" aria-hidden="true">' + track + '</div><div class="track-labels">' + labels + '</div>' +
      (pkgs ? '<ol class="pkgs">' + pkgs + '</ol>' : '') +
      (job.next && !state.running ? '<div class="task-next">' + esc(job.wake ? 'Resumes on its own ' + clock(job.wake) + ' when capacity returns.' : job.next) + '</div>' : '') +
      '<div class="task-actions">' + actions.join('') + '</div>';
    el.querySelectorAll('.pk-tail').forEach(b => { const v = keep[b.dataset.i]; b.scrollTop = v == null || v < 0 ? b.scrollHeight : v; fadeTail(b); });
    if (!el.dataset.fadeBound) { el.dataset.fadeBound = '1'; el.addEventListener('scroll', e => { if (e.target.classList?.contains('pk-tail')) fadeTail(e.target); }, true); }
  }
  // Soft top fade only when the live box is scrolled, so the clipped top line dissolves instead of looking cut in half.
  function fadeTail(b) { b.classList.toggle('faded', b.scrollTop > 0); }
  const pkOpen = new Set(), pkSeen = new Set(), liveTail = {};
  function togglePkg(head) {
    const li = head.closest('.pk'), i = Number(li.dataset.i);
    const on = !pkOpen.has(i);
    if (on) pkOpen.add(i); else pkOpen.delete(i);
    li.classList.toggle('open', on); head.setAttribute('aria-expanded', on);
    const b = li.querySelector('.pk-tail');
    if (on && b) { b.scrollTop = b.scrollHeight; fadeTail(b); }
  }
  function streamTail(m) {
    liveTail[m.index] = m.text;
    const b = document.querySelector('.pk-tail[data-i="' + m.index + '"]');
    if (!b) return;
    const stick = b.scrollHeight - b.scrollTop - b.clientHeight < 8;
    b.firstChild.textContent = m.text;
    if (stick) b.scrollTop = b.scrollHeight;
    fadeTail(b);
  }

  function renderEmpty() {
    const el = $('empty'), cap = $('capacity');
    el.hidden = entries.length > 0 || !!(state.job && !state.job.finished);
    // Setup lists the same accounts as the capacity strip, so the strip steps aside while Setup needs action.
    const rows = el.hidden ? [] : accountsInOrder().map(setupRow);
    const setupOn = rows.some(r => r.needs);
    cap.hidden = setupOn;
    if (el.hidden) return;
    const names = role => (state.chains[role] || []).slice(0, 2).map(label).join(', ') || 'none';
    const setup = setupOn ? '<div class="setup"><h2>Setup</h2><div class="hint">Finish these before the first task.</div>' + rows.map(r => r.html).join('') + '</div>' : '';
    el.innerHTML = setup + (ui.mode === 'direct'
      ? '<h1>Chat with one model</h1><p>The model keeps its own session between messages, so its cache stays warm. When the session grows large or the account reaches a limit, DualCode starts fresh on the best available model with a compact handoff.</p>'
      : '<h1>What should the team build?</h1><p>Each step goes to the model best suited to its role with the most room left in its plan. A checkpoint is saved after every step, so limits, restarts and model switches lose no work.</p>' +
        '<ol class="flow"><li><span><b>Plan</b> · ' + esc(names('lead')) + '</span></li><li><span><b>Build</b> · ' + esc(names('worker')) + '</span></li><li><span><b>Review</b> · ' + esc(names('reviewer')) + '</span></li><li><span><b>Final pass</b> · ' + esc(names('lead')) + '</span></li></ol>') + quickHtml();
  }

  function quickHtml() {
    const file = state.activeFile || '';
    return '<div class="quick"><h2>Start with</h2>' + QUICK.map((q, i) => {
      const ok = !!q.prompt(file);
      return '<button class="quick-row" data-quick="' + i + '"' + (ok ? '' : ' disabled') + '><b>' + esc(q.name) + '</b><small>' + esc(!ok && q.off ? q.off : q.note) + '</small></button>';
    }).join('') + '</div>';
  }

  function renderUsage() {
    const cards = accountsInOrder().map(id => {
      const acct = state.accounts[id];
      const st = accountStatus(acct);
      const names = state.profiles.filter(p => p.account === id).map(p => p.label);
      const models = names.length === 1 && names[0] === accountName(id) ? '' : names.join(' · ');
      const first = state.profiles.find(p => p.account === id);
      const windows = liveWindows(acct);
      const body = windows.length ? '<div class="windows">' + windows.map(w =>
        '<div class="w"><div class="w-top"><span>' + esc(w.label) + '</span><span class="pct num">' + pct(w.usedPercent) + ' used</span></div>' +
        meter(w.usedPercent, w.expired) +
        '<div class="w-sub"><span>' + esc(w.expired ? 'Window has reset · refresh to confirm' : resetText(w.resetsAt)) + '</span></div></div>').join('') + '</div>'
        : '<div class="note">' + esc(acct?.usageDetail || (acct?.connected === false ? 'Sign in to see plan usage.' : first?.cli === 'gemini' ? 'Gemini CLI does not report plan limits. DualCode routes around it using errors it reports.' : acct ? 'No plan limits reported yet.' : 'Reading plan usage…')) + '</div>';
      const foot = '<div class="acct-foot"><span>' + (acct?.observedAt ? 'Updated ' + esc(ago(acct.observedAt)) : acct?.checkedAt ? 'Checked ' + esc(ago(acct.checkedAt)) : '') + '</span>' +
        (needsInstall(acct) && first?.cli !== 'stdio' ? '<button class="btn" data-install="' + esc(first.id) + '">' + (acct.installed === false ? 'Install' : 'Install official') + '</button>'
          : acct?.connected === false && canSignIn(acct, first) ? '<button class="btn" data-signin="' + esc(first.id) + '">Sign in</button>' : '') + '</div>';
      return '<div class="acct"><div class="acct-head"><span class="acct-name">' + esc(accountName(id)) + (acct?.plan ? '<span class="plan">' + esc(acct.plan) + '</span>' : '') + '</span>' +
        '<span class="acct-state ' + st.tone + '">' + esc(st.text) + '</span></div>' + (models ? '<div class="acct-models">' + esc(models) + '</div>' : '') + body + foot + '</div>';
    });
    $('accounts').innerHTML = '<div class="section-head"><h2>Plan usage</h2><span class="hint">Account-wide, same as your plan page</span></div>' + cards.join('');
    const rows = state.profiles.map(p => [p, state.stats[p.id]]).filter(([, s]) => s && (s.turns || s.failed));
    if (!rows.length) { $('activity').innerHTML = '<div class="note">Nothing has run in this folder yet.</div>'; return; }
    const tot = { turns: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const tr = rows.map(([p, s]) => {
      for (const k of Object.keys(tot)) tot[k] += s[k] || 0;
      const read = (s.input || 0) + (s.cacheRead || 0) + (s.cacheWrite || 0);
      const reuse = read ? Math.round((s.cacheRead || 0) / read * 100) : 0;
      return '<tr><td>' + esc(p.label) + '<small>' + (s.lastRun ? esc(ago(s.lastRun)) : '') + '</small></td><td>' + s.turns + (s.failed ? '<small>' + s.failed + ' failed</small>' : '') + '</td><td>' + fmt(read) + '<small>' + reuse + '% cached</small></td><td>' + fmt(s.output) + '</td></tr>';
    }).join('');
    const read = tot.input + tot.cacheRead + tot.cacheWrite;
    $('activity').innerHTML = '<table class="table"><thead><tr><th>Model</th><th>Turns</th><th>Read</th><th>Written</th></tr></thead><tbody>' + tr + '</tbody>' +
      (rows.length > 1 ? '<tfoot><tr><td>Total</td><td>' + tot.turns + '</td><td>' + fmt(read) + '<small>' + (read ? Math.round(tot.cacheRead / read * 100) : 0) + '% cached</small></td><td>' + fmt(tot.output) + '</td></tr></tfoot>' : '') + '</table>';
  }

  // ——— team editing ———
  const T = window.DualTeam;
  const MODEL_HINT = { claude: 'opus', codex: 'gpt-5-codex', gemini: 'gemini-2.5-pro' };
  // Model catalogs per CLI and config folder: undefined = not asked, 'loading', null = none (free text), or { models, fallback }.
  const cats = {}, HAS_CATALOG = ['claude', 'codex'];
  const catKey = (cli, dir) => cli + '|' + (dir || '');
  const catOf = (cli, dir) => cats[catKey(cli, dir)];
  function needCat(cli, dir) { const k = catKey(cli, dir); if (cats[k] !== undefined) return; cats[k] = 'loading'; vscode.postMessage({ type: 'models', cli, configDir: dir || '' }); }
  const EFFORT_LABEL = { xhigh: 'Extra high' };
  const effortLabel = e => EFFORT_LABEL[e] || String(e || '').replace(/[-_]+/g, ' ').replace(/^./, c => c.toUpperCase());
  const modelOf = (cat, id) => cat?.models?.find(m => m.id === id);
  const modelName = (cat, id) => modelOf(cat, id)?.label || id;
  const unionEfforts = cat => [...new Set(cat.models.flatMap(m => m.efforts))];
  function effortsFor(cat, f) {
    const m = modelOf(cat, f.model || cat.fallback?.model);
    return m ? { list: m.efforts, def: f.model ? m.defaultEffort : cat.fallback?.effort || m.defaultEffort } : { list: unionEfforts(cat), def: !f.model ? cat.fallback?.effort || '' : '' };
  }
  // The Name box follows the chosen model until the user types a name of their own.
  function suggestName(f, cat) {
    const cliName = state.clis.find(c => c.id === f.cli)?.label || f.cli;
    if (f.model) return cat ? modelName(cat, f.model) : f.model;
    return cat?.fallback?.model ? modelName(cat, cat.fallback.model) : cliName;
  }
  function modelText(p) {
    const cat = catOf(p.cli, p.configDir), ok = cat && cat !== 'loading';
    if (!ok) return p.cli + (p.model ? ' · ' + p.model : '');
    return p.cli + ' · ' + (p.model ? modelName(cat, p.model) : 'default' + (cat.fallback?.model ? ' (' + modelName(cat, cat.fallback.model) + ')' : '')) + (p.effort ? ' · ' + effortLabel(p.effort) : '');
  }
  const team = { form: null, menu: null, rename: null, drag: null, say: '' };
  const teamBusy = () => !!(team.form || team.menu || team.rename || team.drag);
  const chainsOf = () => JSON.parse(JSON.stringify(state.chains));
  function setRoles(chains, focus) {
    state.chains = chains; team.say = focus?.say || '';
    vscode.postMessage({ type: 'setRoles', roles: chains });
    renderTeam();
    if (focus) { const el = document.querySelector('.chip[data-role="' + focus.role + '"][data-id="' + CSS.escape(focus.id) + '"]'); if (el) el.focus(); }
  }
  const profileEdit = p => ({ id: p.id, label: p.label, cli: p.cli, model: p.model, effort: p.effort || '', configDir: p.configDir || '', roles: p.roles || [], enabled: p.enabled });
  const saveProfiles = list => vscode.postMessage({ type: 'saveProfiles', profiles: list });

  function renderTeam() {
    const dot = id => '<span class="d ' + accountStatus(state.accounts[profileById(id)?.account]).tone + '"></span>';
    const roles = Object.keys(ROLE_TEXT).map(r => {
      const chain = state.chains[r] || [];
      const free = state.profiles.filter(p => p.enabled && !chain.includes(p.id));
      const chips = chain.map((id, i) => (i ? '<span class="sep" aria-label="then"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg></span>' : '') +
        '<span class="chip" draggable="true" tabindex="0" data-role="' + r + '" data-i="' + i + '" data-id="' + esc(id) + '" title="Drag, or Alt+←/→ to reorder">' + dot(id) + '<span class="cl">' + esc(label(id)) + '</span>' +
        (chain.length > 1 ? '<button class="x" tabindex="-1" data-rm="' + r + '" data-id="' + esc(id) + '" aria-label="Remove ' + esc(label(id)) + ' from ' + ROLE_TEXT[r][0] + '">×</button>' : '') + '</span>').join('');
      const menu = team.menu === r ? '<div class="menu" role="menu">' + (free.length ? free.map(p => '<button role="menuitem" data-addto="' + r + '" data-id="' + esc(p.id) + '">' + dot(p.id) + esc(p.label) + '</button>').join('') : '<span class="none">Every model is already here</span>') + '</div>' : '';
      return '<div class="role"><div class="role-name">' + ROLE_TEXT[r][0] + '<small>' + ROLE_TEXT[r][1] + '</small></div><div class="chain" data-role="' + r + '">' + chips +
        '<span class="addwrap"><button class="chip add" data-menu="' + r + '" aria-haspopup="menu" aria-expanded="' + (team.menu === r) + '" aria-label="Add a model to ' + esc(ROLE_TEXT[r][0]) + '" title="Add a model"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9"/></svg></button>' + menu + '</span></div></div>';
    }).join('');
    const rows = state.profiles.map(p => {
      const st = accountStatus(state.accounts[p.account]);
      const name = team.rename === p.id ? '<input class="in rename" data-rename="' + esc(p.id) + '" value="' + esc(p.label) + '" maxlength="40" aria-label="Model name">'
        : '<span class="mn">' + esc(p.label) + '</span>';
      const sub = esc(modelText(p)) + (p.configDir ? '<span class="dir"> · ' + esc(p.configDir) + '</span>' : '');
      return '<li class="mrow' + (p.enabled ? '' : ' off') + '"><span class="d ' + st.tone + '" title="' + esc(st.text) + '"></span><div class="mt">' + name + '<span class="ms" title="' + esc(p.configDir || '') + '">' + sub + '</span></div>' +
        '<button class="switch" role="switch" aria-checked="' + p.enabled + '" data-toggle="' + esc(p.id) + '" aria-label="' + esc(p.label) + ' enabled"><i></i></button>' +
        '<span class="addwrap"><button class="icon-btn more-btn" data-more="' + esc(p.id) + '" aria-haspopup="menu" aria-label="More for ' + esc(p.label) + '">…</button>' +
        (team.menu === 'm:' + p.id ? '<div class="menu right" role="menu"><button role="menuitem" data-change="' + esc(p.id) + '">Change model…</button><button role="menuitem" data-rename-go="' + esc(p.id) + '">Rename</button><button role="menuitem" data-remove="' + esc(p.id) + '">Remove…</button></div>' : '') + '</span></li>';
    }).join('');
    const f = team.form;
    if (f) needCat(f.cli, f.configDir);
    for (const p of state.profiles) needCat(p.cli, p.configDir);
    let form = '<div class="row-actions"><button class="btn" data-addmodel="1">+ Add model</button></div>';
    if (f) {
      const cat = catOf(f.cli, f.configDir), loading = cat === 'loading' || (cat === undefined && HAS_CATALOG.includes(f.cli)), live = cat && cat !== 'loading';
      const other = live && (f.other || (f.model && !modelOf(cat, f.model)));
      const sel = live ? (other ? '__other' : f.model) : '';
      const cliName = state.clis.find(c => c.id === f.cli)?.label || f.cli;
      const defText = live && cat.fallback ? cliName.split(' ')[0] + ' default' + (cat.fallback.model ? ' · ' + modelName(cat, cat.fallback.model) : '') + (cat.fallback.effort ? ' · ' + effortLabel(cat.fallback.effort) : '') : (f.cli === 'codex' || f.cli === 'claude' ? cliName.split(' ')[0] : 'CLI') + ' default';
      let modelField, effortField = '';
      if (loading) {
        modelField = '<label>Model<span class="sel"><select class="in" name="msel" disabled aria-busy="true"><option>Loading models…</option></select></span><small class="mnote">&nbsp;</small></label>';
        if (HAS_CATALOG.includes(f.cli)) effortField = '<label>Reasoning effort<span class="sel"><select class="in" disabled><option>Default</option></select></span></label>';
      } else if (live) {
        const m = other ? null : modelOf(cat, f.model);
        const eff = other ? { list: unionEfforts(cat), def: '' } : effortsFor(cat, f);
        const effort = eff.list.includes(f.effort) ? f.effort : '';
        modelField = '<label>Model<span class="sel"><select class="in" name="msel">' +
          '<option value=""' + (sel === '' ? ' selected' : '') + '>' + esc(defText) + '</option>' +
          cat.models.map(x => '<option value="' + esc(x.id) + '"' + (x.id === sel ? ' selected' : '') + '>' + esc(x.label) + '</option>').join('') +
          '<option value="__other"' + (other ? ' selected' : '') + '>Other…</option></select></span>' +
          (other ? '<input class="in" name="mother" value="' + esc(f.model) + '" placeholder="Model id" aria-label="Model id" autocomplete="off" spellcheck="false">' : '') +
          '<small class="mnote">' + esc(other ? 'Any model id the CLI accepts.' : m ? m.note : sel === '' && cat.fallback?.model ? modelOf(cat, cat.fallback.model)?.note || '' : '') + '&nbsp;</small></label>';
        effortField = '<label>Reasoning effort<span class="sel"><select class="in" name="effort"><option value=""' + (effort === '' ? ' selected' : '') + '>Default' + (eff.def ? ' · ' + esc(effortLabel(eff.def)) : '') + '</option>' +
          eff.list.map(e => '<option value="' + esc(e) + '"' + (e === effort ? ' selected' : '') + '>' + esc(effortLabel(e)) + '</option>').join('') + '</select></span></label>';
      } else modelField = '<label>Model<input class="in" name="model" value="' + esc(f.model) + '" placeholder="' + esc(MODEL_HINT[f.cli] || 'CLI default') + '" autocomplete="off" spellcheck="false"></label>';
      const ph = suggestName(f, live ? cat : null);
      form = '<form class="mform" id="mform" novalidate>' + (f.edit ? '<div class="mtitle">Change model</div>' : '') +
        '<label>Name<input class="in" name="label" value="' + esc(f.label) + '" maxlength="40" placeholder="' + esc(ph) + '" data-ph="' + esc(ph) + '" autocomplete="off"></label>' +
        '<label>CLI<span class="sel"><select class="in" name="cli"' + (f.edit ? ' disabled' : '') + '>' + state.clis.map(c => '<option value="' + esc(c.id) + '"' + (c.id === f.cli ? ' selected' : '') + '>' + esc(c.label) + '</option>').join('') + '</select></span></label>' +
        modelField + effortField +
        (f.edit ? '' : '<label><span>Config folder <em>optional</em></span><input class="in" name="configDir" value="' + esc(f.configDir) + '" placeholder="~/.' + esc(f.cli === 'codex' ? 'codex-work' : 'claude-work') + '" autocomplete="off" spellcheck="false"><small>Use a different folder to add a second subscription of the same CLI.</small></label>' +
          '<fieldset><legend>Roles</legend>' + Object.keys(ROLE_TEXT).map(r => '<label class="ck"><input type="checkbox" name="role" value="' + r + '"' + (f.roles.includes(r) ? ' checked' : '') + '>' + ROLE_TEXT[r][0] + '</label>').join('') + '</fieldset>') +
        '<div class="ferr" role="alert">' + esc(f.error || '') + '</div>' +
        '<div class="row-actions"><button class="btn primary" type="submit">Save</button><button class="btn" type="button" data-cancelform="1">Cancel</button></div></form>';
    }
    const rules = [['Quality', 'Holds up next to the best real product; nothing generic.'], ['Evidence', 'Done means a check that actually ran and passed.'],
      ['Escalation', 'Retry with review notes, then one tier up, then the lead.'], ['Tokens', 'Bounded handoffs, no transcripts, cached sessions reused.'],
      ['Autonomy', 'No questions mid-run; decisions are logged.'], ['Boundaries', 'No spending, accounts, publishing, commits or deletes. Listed for you instead.']];
    $('team').innerHTML = '<div class="section-head"><h2>Roles</h2><span class="hint">First choice first</span></div><div class="roles">' + roles + '</div><div class="sr" aria-live="polite">' + esc(team.say) + '</div>' +
      (state.problems.length ? '<div class="problems">' + state.problems.map(esc).join('<br>') + '</div>' : '') +
      '<div class="section-head"><h2>Models</h2><button class="link" data-act="settings">Open settings JSON</button></div><ul class="models">' + rows + '</ul>' + form +
      '<div class="section-head"><h2>Playbook</h2><span class="hint">Sent to every model</span></div><ul class="rules">' +
      rules.map(([k, v]) => '<li><b>' + k + '</b><span>' + v + '</span></li>').join('') + '</ul>' +
      '<div class="row-actions"><button class="btn" data-act="openRules">Project rules</button><button class="btn" data-act="openProgress">Progress file</button>' +
      '<button class="btn" data-act="forget" title="The next task starts without earlier handoffs">Clean slate</button></div>' +
      '<div class="row-actions"><button class="link" data-act="walkthrough">Getting started</button></div>';
    const m = $('team').querySelector('.menu');
    if (m) { const r = m.getBoundingClientRect(); if (r.right > window.innerWidth - 8) m.style.left = Math.min(0, window.innerWidth - 8 - r.right) + 'px'; const first = m.querySelector('button'); if (first) first.focus(); }
    const ri = $('team').querySelector('.rename'); if (ri) { ri.focus(); ri.select(); }
    if (f && f.focus) { const el = $('team').querySelector('[name="' + f.focus + '"]'); if (el) el.focus(); f.focus = ''; }
  }
  const closeMenu = () => { if (team.menu) { const o = team.menu; team.menu = null; renderTeam(); const b = $('team').querySelector(o.startsWith('m:') ? '[data-more="' + CSS.escape(o.slice(2)) + '"]' : '[data-menu="' + o + '"]'); if (b) b.focus(); } };
  function readForm() {
    const fm = $('mform'); if (!fm) return null;
    const f = team.form, sel = fm.msel && !fm.msel.disabled ? fm.msel.value : null;
    const model = sel === null ? (fm.model ? fm.model.value.trim() : f.model) : sel === '__other' ? (fm.mother ? fm.mother.value.trim() : '') : sel;
    return { ...f, label: fm.label.value, cli: f.edit ? f.cli : fm.cli.value, model, other: sel === '__other', effort: fm.effort ? fm.effort.value : '',
      configDir: fm.configDir ? fm.configDir.value.trim() : f.configDir, roles: fm.configDir ? [...fm.querySelectorAll('[name="role"]:checked')].map(c => c.value) : f.roles };
  }
  function submitForm() {
    const f = readForm(); if (!f) return;
    const cat = catOf(f.cli, f.configDir), name = f.label.trim() || suggestName(f, cat && cat !== 'loading' ? cat : null);
    const err = T.validate({ ...f, label: name }, state.profiles, state.clis, f.edit);
    if (err) { team.form = { ...f, error: err, focus: 'label' }; renderTeam(); return; }
    team.form = null;
    const edits = state.profiles.map(profileEdit);
    if (f.edit) {
      saveProfiles(edits.map(p => p.id === f.edit ? { ...p, label: name, model: f.model, effort: f.effort } : p));
      return renderTeam();
    }
    const id = T.uniqueId(name, state.profiles.map(p => p.id));
    // Ticked roles also join the chains, so what the panel shows is what runs.
    const chains = chainsOf(); for (const r of f.roles) if (!chains[r].includes(id)) chains[r].push(id);
    vscode.postMessage({ type: 'saveProfiles', roles: chains, profiles: edits.concat({ id, label: name, cli: f.cli, model: f.model, effort: f.effort, configDir: f.configDir, roles: f.roles, enabled: true }) });
    renderTeam();
  }

  const teamEl = () => $('team');
  teamEl().addEventListener('click', e => {
    const t = e.target.closest('button'); if (!t) { return; }
    const d = t.dataset;
    if (d.rm) { const c = chainsOf(); c[d.rm] = c[d.rm].filter(id => id !== d.id); return setRoles(c, { say: label(d.id) + ' removed from ' + ROLE_TEXT[d.rm][0] }); }
    if (d.menu) { team.menu = team.menu === d.menu ? null : d.menu; return renderTeam(); }
    if (d.addto) { const c = chainsOf(); c[d.addto].push(d.id); team.menu = null; return setRoles(c, { role: d.addto, id: d.id, say: label(d.id) + ' added to ' + ROLE_TEXT[d.addto][0] }); }
    if (d.more) { team.menu = team.menu === 'm:' + d.more ? null : 'm:' + d.more; return renderTeam(); }
    if (d.change) {
      const p = profileById(d.change); if (!p) return;
      team.menu = null; team.form = { edit: p.id, label: p.label, cli: p.cli, model: p.model || '', effort: p.effort || '', configDir: p.configDir || '', roles: p.roles || [], error: '', focus: 'msel' }; return renderTeam();
    }
    if (d.renameGo) { team.menu = null; team.rename = d.renameGo; return renderTeam(); }
    if (d.remove) { team.menu = null; renderTeam(); return vscode.postMessage({ type: 'removeProfile', id: d.remove }); }
    if (d.toggle) { return saveProfiles(state.profiles.map(p => ({ ...profileEdit(p), enabled: p.id === d.toggle ? !p.enabled : p.enabled }))); }
    if (d.addmodel) { const cli = state.clis[0]?.id || 'claude'; team.form = { label: '', cli, model: '', effort: '', configDir: '', roles: ['worker'], error: '', focus: 'label' }; return renderTeam(); }
    if (d.cancelform) { team.form = null; return renderTeam(); }
  });
  teamEl().addEventListener('submit', e => { e.preventDefault(); submitForm(); });
  teamEl().addEventListener('change', e => {
    const n = e.target.name;
    if (n === 'cli') { team.form = { ...readForm(), model: '', effort: '', other: false, error: '', focus: 'msel' }; renderTeam(); }
    else if (n === 'msel') { const f = readForm(); team.form = { ...f, error: '', focus: f.other ? 'mother' : 'msel' }; renderTeam(); }
    else if (n === 'effort') team.form = { ...readForm(), error: '', focus: '' };
    else if (n === 'configDir') { team.form = { ...readForm(), error: '', focus: '' }; renderTeam(); }
  });
  teamEl().addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (team.menu) { e.preventDefault(); return closeMenu(); }
      if (team.rename) { team.rename = null; return renderTeam(); }
      if (team.form) { team.form = null; return renderTeam(); }
    }
    const ri = e.target.closest?.('.rename');
    if (ri && e.key === 'Enter') { e.preventDefault(); const v = ri.value.trim(), id = ri.dataset.rename; team.rename = null; if (v) return saveProfiles(state.profiles.map(p => ({ ...profileEdit(p), label: p.id === id ? v : p.label }))); return renderTeam(); }
    const menu = e.target.closest?.('.menu');
    if (menu && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault(); const items = [...menu.querySelectorAll('button')], i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus(); return;
    }
    const chip = e.target.closest?.('.chip[data-id]');
    if (!chip || e.target !== chip) return;
    const r = chip.dataset.role, i = Number(chip.dataset.i), c = chainsOf();
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      const to = e.key === 'ArrowLeft' ? i - 1 : i + 1;
      if (to < 0 || to >= c[r].length) return;
      c[r] = T.move(c[r], i, e.key === 'ArrowLeft' ? i - 1 : i + 2);
      return setRoles(c, { role: r, id: chip.dataset.id, say: label(chip.dataset.id) + ' moved to position ' + (to + 1) + ' of ' + c[r].length + ' in ' + ROLE_TEXT[r][0] });
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && c[r].length > 1) { e.preventDefault(); c[r].splice(i, 1); setRoles(c, { say: label(chip.dataset.id) + ' removed from ' + ROLE_TEXT[r][0] }); }
  });
  document.addEventListener('click', e => { if (team.menu && !e.target.closest('.menu, [data-menu], [data-more]')) { team.menu = null; renderTeam(); } });
  // Drag and drop inside one chain; the marker shows the line where the chip will land.
  const dropAt = e => {
    if (!team.drag) return null;
    const box = e.target.closest('.chain');
    let chip = e.target.closest('.chip[data-id]');
    if (!chip && box && box.dataset.role === team.drag.role) { const all = box.querySelectorAll('.chip[data-id]'); chip = all[all.length - 1]; if (chip) return { chip, at: all.length, after: true }; }
    if (!chip || chip.dataset.role !== team.drag.role) return null;
    const rc = chip.getBoundingClientRect(), after = e.clientX > rc.left + rc.width / 2;
    return { chip, at: Number(chip.dataset.i) + (after ? 1 : 0), after };
  };
  const clearMarks = () => teamEl().querySelectorAll('.drop-before, .drop-after').forEach(n => n.classList.remove('drop-before', 'drop-after'));
  teamEl().addEventListener('dragstart', e => {
    const chip = e.target.closest?.('.chip[data-id]'); if (!chip) return;
    team.drag = { role: chip.dataset.role, i: Number(chip.dataset.i) };
    e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', chip.dataset.id);
    requestAnimationFrame(() => chip.classList.add('dragging'));
  });
  teamEl().addEventListener('dragover', e => {
    const d = dropAt(e); if (!d) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move'; clearMarks();
    if (d.at !== team.drag.i && d.at !== team.drag.i + 1) d.chip.classList.add(d.after ? 'drop-after' : 'drop-before');
  });
  teamEl().addEventListener('drop', e => {
    const d = dropAt(e), from = team.drag; if (!d || !from) return;
    e.preventDefault(); team.drag = null; clearMarks();
    const c = chainsOf(), id = c[from.role][from.i];
    c[from.role] = T.move(c[from.role], from.i, d.at);
    setRoles(c, { say: label(id) + ' moved in ' + ROLE_TEXT[from.role][0] });
  });
  teamEl().addEventListener('dragend', () => { team.drag = null; clearMarks(); teamEl().querySelectorAll('.dragging').forEach(n => n.classList.remove('dragging')); if (state) renderTeam(); });

  // ——— history ———
  const hist = { items: null, open: '' };
  const OUTCOME = { done: ['Done', 'ok'], blocked: ['Blocked', 'bad'], stopped: ['Stopped', 'wait'], closed: ['Closed', 'idle'], answered: ['Answered', 'run'], error: ['Stopped by an error', 'bad'] };
  const PKG_STATUS = { done: 'Done', review: 'In review', work: 'Open', blocked: 'Blocked' };
  function topCost(c) {
    let best = null;
    for (const a of c?.accounts || []) for (const d of a.deltas) if (!d.reset && (!best || d.delta > best.d)) best = { d: d.delta, a: a.account };
    return best ? '≈ +' + esc(best.d) + '% ' + esc(best.a) : '';
  }
  function histAgo(t) {
    const m = Math.round((now() - t) / 60000);
    return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago';
  }
  function histMeta(h) {
    const [text, tone] = OUTCOME[h.outcome] || OUTCOME.closed;
    const parts = ['<span class="od ' + tone + '"></span>' + text, histAgo(h.endedAt)];
    if (h.endedAt && h.startedAt && h.endedAt - h.startedAt > 0) parts.push(duration(h.cost?.durationMs || h.endedAt - h.startedAt));
    if (h.files?.length) parts.push(h.files.length + ' file' + (h.files.length === 1 ? '' : 's'));
    const c = topCost(h.cost);
    if (c) parts.push(c);
    return parts.join(' · ');
  }
  function histText(h) {
    return [h.goal, '', h.result || '', h.firstLook ? '\nLook at first: ' + h.firstLook : '', h.deferred?.length ? '\nLeft for you:\n' + h.deferred.map(d => '- ' + d).join('\n') : '',
      h.files?.length ? '\nChanged files:\n' + h.files.map(f => '- ' + f.path + ' (' + f.status + ')').join('\n') : ''].join('\n').trim();
  }
  function renderHistory() {
    const el = $('history');
    if (!el) return;
    const items = hist.items || [];
    const h = items.find(x => x.id === hist.open);
    if (!h) {
      hist.open = '';
      el.innerHTML = !items.length ? (hist.items || !state?.historyCount ? '<div class="h-empty">No finished tasks in this folder yet.</div>' : '')
        : '<ul class="hist">' + items.map(x => '<li><button class="h-row" data-hopen="' + esc(x.id) + '"><span class="h-goal">' + esc(x.goal) + '</span><span class="h-meta">' + histMeta(x) + '</span></button></li>').join('') + '</ul>' +
          '<div class="h-foot"><button class="link" data-act="forgetHistory">Clear history</button></div>';
      return;
    }
    const tone = (OUTCOME[h.outcome] || OUTCOME.closed)[1];
    el.innerHTML = '<button class="link h-back" data-hback="1">‹ History</button>' +
      '<div class="h-title">' + esc(h.goal) + '</div><div class="h-meta h-meta-full">' + histMeta(h) + '</div>' +
      '<div class="report h-report ' + tone + '"><div class="body">' + (h.result ? markdown(h.result) : '<p class="h-none">No report: the task ended before it finished.</p>') + '</div>' +
      (h.firstLook ? '<div class="look"><strong>Look at first:</strong> ' + esc(h.firstLook) + '</div>' : '') +
      (h.deferred?.length ? '<div class="left"><strong>Left for you</strong><ul>' + h.deferred.map(d => '<li>' + esc(d) + '</li>').join('') + '</ul></div>' : '') +
      (h.packages?.length ? '<div class="h-pk"><strong>Packages</strong>' + h.packages.map(k => '<div class="h-p"><span class="g">' + esc(k.goal) + '</span><span class="by">' + esc([k.by ? label(k.by) : '', PKG_STATUS[k.status] || 'Open'].filter(Boolean).join(' · ')) + '</span></div>').join('') + '</div>' : '') +
      changesHtml(h.files) + costHtml(h.cost) + '</div>' +
      '<div class="h-actions"><button class="btn" data-hagain="1">Run again</button><button class="btn" data-hcopy="1">Copy report</button></div>';
  }
  function openHistory(id) { hist.open = id; renderHistory(); $('scroll').scrollTop = 0; }
  function histItem() { return (hist.items || []).find(x => x.id === hist.open); }

  // ——— log ———
  function changesHtml(files, e) {
    if (!files?.length) return '';
    const row = (f, i) => { const at = f.path.lastIndexOf('/'), name = f.path.slice(at + 1), dir = at > 0 ? f.path.slice(0, at) : '';
      return '<button class="fl' + (i >= 8 ? ' more' : '') + '" data-open="' + esc(f.path) + '" data-status="' + esc(f.status) + '" title="' + esc(f.path) + '"><span class="st ' + esc(f.status) + '">' + (f.status === 'added' ? 'A' : f.status === 'deleted' ? 'D' : 'M') + '</span><span class="fn">' + esc(name) + '</span>' + (dir ? '<span class="fd">' + esc(dir) + '</span>' : '') + '</button>'; };
    return '<div class="changes"><div class="ch-h">Changed files · ' + files.length + '</div><div class="fls">' + files.map(row).join('') + '</div>' +
      '<div class="ch-f">' + (files.length > 8 ? '<button class="link" data-all="1">Show all ' + files.length + '</button>' : '') + '<button class="link" data-act="openScm">Source Control</button>' +
      (e?.undone ? '<span class="undone">Undone</span>' : e?.id && state?.undo?.available && state.undo.entryId === e.id ? '<button class="link" data-act="undo" title="Restore these files to how they were before the task">Undo task</button>' : '') + '</div></div>';
  }
  // "Plan used": account-wide change while the task ran, then this task's own tokens. Empty when nothing is known.
  const WIN_NAME = l => {
    l = String(l || '');
    if (/^Current session/.test(l)) return 'session';
    const m = /^Weekly(?:\s*·\s*(.+))?$/.exec(l);
    if (!m) return l.toLowerCase();
    const x = (m[1] || '').replace(/ only$/, '');
    return 'weekly' + (x && x !== 'All models' ? ' ' + x : '');
  };
  function costHtml(c) {
    if (!c) return '';
    const accts = (c.accounts || []).map(a => '<span class="u-a"><b>' + esc(a.account) + '</b> ' + a.deltas.map(d => esc(WIN_NAME(d.label)) + (d.reset ? ' reset during the task' : ' ≈ +' + d.delta + '%')).join(' · ') + '</span>').join('');
    const t = c.tokens;
    const line2 = t ? [fmt(t.read) + ' read', t.read ? Math.round(t.cached / t.read * 100) + '% cached' : '', fmt(t.written) + ' written', c.durationMs ? duration(c.durationMs) : ''].filter(Boolean).join(' · ') : '';
    if (!accts && !line2) return '';
    return '<div class="used"><div class="ch-h">Plan used</div>' + (accts ? '<div class="u1" title="Account-wide change while the task ran; other use of the same plan counts too.">' + accts + '</div>' : '') + (line2 ? '<div class="u2">' + line2 + '</div>' : '') + '</div>';
  }
  function entryHtml(e, prev) {
    const p = e.profile ? '<span class="p">' + esc(label(e.profile)) + '</span> ' : '';
    switch (e.kind) {
      case 'user': return '<li class="e-user"><span class="meta">' + (e.mode === 'direct' ? 'Chat' : 'Orchestrate') + (e.preference && e.preference !== 'auto' ? ' · ' + esc(label(e.preference)) : '') + '</span>' + esc(e.text) + '</li>';
      case 'agent': {
        const same = prev && prev.kind === 'agent' && prev.profile === e.profile;
        return '<li class="e-agent">' + (same ? '' : '<div class="who"><b>' + esc(label(e.profile)) + '</b></div>') + '<div class="body">' + markdown(e.text) + '</div></li>';
      }
      case 'plan': return '<li><div class="report plan"><h3>Plan</h3><div class="body">' + markdown(e.text) + '</div><ol>' + e.packages.map(k => '<li>' + esc(k.goal) + '</li>').join('') + '</ol></div></li>';
      case 'command': return '<li><details class="cmd" data-id="' + esc(e.id) + '" data-status="' + esc(e.status || 'running') + '"><summary><span class="sd"></span><span class="c">$ ' + escRaw(e.text) + '</span><span class="x">' + (e.exitCode != null ? 'exit ' + e.exitCode : '') + '</span></summary><pre>' + escRaw(e.output || '') + '</pre></details></li>';
      case 'tool': return '<li class="line e-tool">' + ICON.tool + '<span class="t">' + p + esc(e.text) + '</span></li>';
      case 'route': return '<li class="line e-route">' + ICON.arrow + '<span class="t">' + p + esc((e.phase && e.phase !== 'direct' ? phaseName(e.phase, e.index) + ' · ' : '') + e.text) + '</span></li>';
      case 'step': return '<li class="line e-step">' + ICON.check + '<span class="t">' + p + esc(e.text) + '</span></li>';
      case 'warn': return '<li class="line e-warn">' + ICON.warn + '<span class="t">' + p + esc(e.text) + '</span></li>';
      case 'wait': return '<li class="line e-wait">' + ICON.clock + '<span class="t">' + esc(e.text) + '</span></li>';
      case 'error': return '<li class="line e-error">' + ICON.x + '<span class="t">' + p + esc(e.text) + '</span></li>';
      case 'result': case 'blocked': return '<li><div class="report ' + (e.kind === 'blocked' ? 'blocked' : '') + '"><h3>' + (e.kind === 'blocked' ? 'Blocked' : 'Final report') + '</h3><div class="body">' + markdown(e.text) + '</div>' +
        (e.firstLook ? '<div class="look"><strong>Look at first:</strong> ' + esc(e.firstLook) + '</div>' : '') +
        (e.deferred?.length ? '<div class="left"><strong>Left for you</strong><ul>' + e.deferred.map(d => '<li>' + esc(d) + '</li>').join('') + '</ul></div>' : '') + changesHtml(e.files, e) + costHtml(e.cost) + '</div></li>';
      case 'changes': return '<li><div class="report plain">' + changesHtml(e.files, e) + costHtml(e.cost) + '</div></li>';
      case 'cost': return costHtml(e.cost) ? '<li class="quiet">' + costHtml(e.cost) + '</li>' : '';
      default: return '<li class="line e-notice">' + ICON.info + '<span class="t">' + p + esc(e.text) + '</span></li>';
    }
  }
  function phaseName(phase, index) {
    const n = index != null ? ' ' + (index + 1) : '';
    return { plan: 'Plan', work: 'Build' + n, review: 'Review' + n, final: 'Final pass' }[phase] || phase;
  }
  function nearBottom() { const s = $('scroll'); return s.scrollHeight - s.scrollTop - s.clientHeight < 80; }
  function toBottom() { const s = $('scroll'); s.scrollTop = s.scrollHeight; }
  function renderLog() {
    $('log').innerHTML = entries.map((e, i) => entryHtml(e, entries[i - 1])).join('');
    if (state) renderEmpty();
  }
  function appendEntry(e) {
    const stick = nearBottom();
    entries.push(e);
    if (entries.length > 300) { entries.splice(0, entries.length - 300); renderLog(); }
    else $('log').insertAdjacentHTML('beforeend', entryHtml(e, entries[entries.length - 2]));
    if (state) renderEmpty();
    if (stick) toBottom();
  }

  // ——— input ———
  function updateSend() {
    const v = $('prompt').value.trim();
    $('btn-send').disabled = !v || !state?.cwd || !state?.trusted || state?.running || state?.busyElsewhere;
  }
  function grow() { const t = $('prompt'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, window.innerHeight * 0.4) + 'px'; }
  function send() {
    const text = $('prompt').value.trim();
    if (!text || $('btn-send').disabled) return;
    vscode.postMessage(state.job?.awaitingApproval ? { type: 'revise', text } : { type: 'run', prompt: text, mode: ui.mode, preference: ui.preference });
    $('prompt').value = ''; grow(); persist(); updateSend();
  }
  // Puts text in the task box and focuses it with the caret at the end. Never sends.
  function fillTask(text, replace) {
    const t = $('prompt');
    t.value = replace ? text : t.value + (t.value && !t.value.endsWith('\n') ? '\n' : '') + text;
    selectTab('session'); t.focus(); t.setSelectionRange(t.value.length, t.value.length);
    grow(); updateSend(); persist();
  }
  function runQuick(q) {
    const text = q.prompt(state.activeFile || '');
    if (!text) return;
    if (q.chat) { ui.mode = 'direct'; persist(); render(); }
    fillTask(text, true);
  }
  const TABS = ['session', 'usage', 'team', 'history'];
  function selectTab(name) {
    ui.tab = name; persist();
    for (const t of TABS) {
      $('tab-' + t).setAttribute('aria-selected', String(t === name));
      $('tab-' + t).tabIndex = t === name ? 0 : -1;
      $('panel-' + t).hidden = t !== name;
    }
    $('composer').hidden = name !== 'session';
    if (name === 'usage') vscode.postMessage({ type: 'ready-usage' });
    if (name === 'history') { if (hist.open) hist.open = hist.items?.some(x => x.id === hist.open) ? hist.open : ''; renderHistory(); vscode.postMessage({ type: 'history' }); }
  }
  function toast(text) {
    const el = $('toast');
    el.textContent = text; el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 4200);
  }

  document.addEventListener('click', e => {
    const head = e.target.closest('.pk-head');
    if (head) return togglePkg(head);
    const row = e.target.closest('.pkg.ask');
    if (row) row.classList.toggle('open');
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.install) return vscode.postMessage({ type: 'install', profile: t.dataset.install });
    if (t.dataset.signin) return vscode.postMessage({ type: 'signin', profile: t.dataset.signin });
    if (t.dataset.open) return vscode.postMessage({ type: 'openChange', path: t.dataset.open, status: t.dataset.status });
    if (t.dataset.all) { const box = t.closest('.changes'); const on = box.classList.toggle('all'); t.textContent = on ? 'Show fewer' : 'Show all ' + box.querySelectorAll('.fl').length; return; }
    if (t.dataset.hopen) return openHistory(t.dataset.hopen);
    if (t.dataset.hback) { hist.open = ''; renderHistory(); $('scroll').scrollTop = 0; return; }
    if (t.dataset.hagain) { const h = histItem(); if (!h) return; if (h.mode === 'direct' || h.mode === 'workflow') { ui.mode = h.mode; persist(); render(); } return fillTask(h.goal, true); }
    if (t.dataset.hcopy) { const h = histItem(); if (!h) return; return navigator.clipboard.writeText(histText(h)).then(() => toast('Copied'), () => toast('Could not copy')); }
    if (t.dataset.quick != null) return runQuick(QUICK[Number(t.dataset.quick)]);
    if (t.dataset.act) return vscode.postMessage({ type: t.dataset.act });
    if (t.dataset.mode) { ui.mode = t.dataset.mode; persist(); render(); return; }
    if (t.getAttribute('role') === 'tab') return selectTab(t.id.slice(4));
  });
  document.querySelector('.tabs').addEventListener('keydown', e => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const next = TABS[(TABS.indexOf(ui.tab) + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
    selectTab(next); $('tab-' + next).focus();
  });
  $('btn-send').addEventListener('click', send);
  $('btn-stop').addEventListener('click', () => vscode.postMessage({ type: 'stop' }));
  $('btn-settings').addEventListener('click', () => vscode.postMessage({ type: 'settings' }));
  $('btn-refresh').addEventListener('click', () => { probing = true; $('btn-refresh').classList.add('spin'); vscode.postMessage({ type: 'refresh' }); });
  $('preference').addEventListener('change', e => { ui.preference = e.target.value; persist(); });
  $('prompt').addEventListener('input', () => { grow(); updateSend(); persist(); });
  $('prompt').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
  });
  document.addEventListener('keydown', e => {
    const head = e.target.closest?.('.pk-head');
    if (head && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); return togglePkg(head); }
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === '.') { e.preventDefault(); vscode.postMessage({ type: 'stop' }); }
    if (mod && e.key.toLowerCase() === 'l') { e.preventDefault(); selectTab('session'); $('prompt').focus(); }
    if (e.altKey && ['1', '2', '3', '4'].includes(e.key)) { e.preventDefault(); selectTab(TABS[Number(e.key) - 1]); }
  });

  window.addEventListener('message', ({ data: m }) => {
    switch (m.type) {
      case 'state': { const first = !state, u = state?.undo?.available + state?.undo?.entryId; state = m.state; render(); if (first && entries.length || u !== state.undo?.available + state.undo?.entryId) renderLog(); } if (probing) { probing = false; $('btn-refresh').classList.remove('spin'); } break;
      case 'log': entries = m.entries || []; renderLog(); toBottom(); break;
      case 'entry': appendEntry(m.entry); break;
      case 'entry-update': {
        const e = entries.find(x => x.id === m.id);
        if (!e) break;
        Object.assign(e, m.patch);
        if (m.patch.undone) { renderLog(); break; }
        const el = document.querySelector('.cmd[data-id="' + CSS.escape(m.id) + '"]');
        if (el) { el.dataset.status = e.status; el.querySelector('.x').textContent = e.exitCode != null ? 'exit ' + e.exitCode : ''; el.querySelector('pre').textContent = e.output || ''; }
        break;
      }
      case 'stream': streamTail(m); break;
      case 'probing': $('btn-refresh').classList.add('spin'); probing = true; break;
      case 'history': hist.items = m.items || []; renderHistory(); break;
      case 'toast': toast(m.text); break;
      case 'prefill': fillTask(m.text, false); break;
      case 'saved': break;
      case 'models': cats[catKey(m.cli, m.configDir)] = m.catalog || null; if (state) { if (team.form) { team.form = { ...(readForm() || team.form), focus: '' }; renderTeam(); } else if (!teamBusy()) renderTeam(); } break;
    }
  });

  // Countdowns and "updated … ago" stay honest without new data.
  setInterval(() => { if (state) { renderCapacity(); renderUsage(); renderTask(); if (ui.tab === 'history') renderHistory(); } }, 30000);

  $('prompt').value = ui.draft; grow();
  selectTab(ui.tab);
  vscode.postMessage({ type: 'ready' });
})();
