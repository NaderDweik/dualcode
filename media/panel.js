// DualCode panel script. Receives the whole view model as `state`, and log entries one at a time.
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  const saved = vscode.getState() || {};
  const ui = { tab: saved.tab || 'session', mode: saved.mode || 'workflow', preference: saved.preference || 'auto', draft: saved.draft || '', fold: saved.fold || {}, dismiss: saved.dismiss || {} };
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
    { id: 'tests', chip: 'Fix failing tests', name: 'Fix the failing tests', note: 'Runs tests, fixes the cause',
      prompt: () => 'Run the test suite, find why the failing tests fail, fix the root cause in the code (not the tests unless a test is wrong), and run the suite again until it passes.' },
    { chip: 'Review my changes', name: 'Review my uncommitted changes', note: 'Read-only review, ranked by severity',
      prompt: () => 'Review my uncommitted changes (git diff and new files). Report bugs, risky edits and missing tests, ranked by severity, with file:line. Do not change any files.' },
    { name: 'Write tests for the current file', note: 'Uses your current test setup', off: 'Open a file first',
      prompt: file => { const f = file.replace(/`/g, ''); return f ? 'Write thorough tests for `' + f + '` using the project\'s existing test setup. Cover normal cases, edge cases and errors, and run them until they pass.' : ''; } },
    { chip: 'Explain this project', name: 'Explain this project', note: 'Answers in chat, changes nothing', chat: true,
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
    const base = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', antigravity: 'Antigravity', cursor: 'Cursor', opencode: 'OpenCode', copilot: 'Copilot', qwen: 'Qwen', aider: 'Aider', ollama: 'Ollama', lmstudio: 'LM Studio' }[cli];
    if (!base) return label(id);
    if (!dir) return base;
    const name = dir.split(/[\\/]/).filter(Boolean).pop().replace(/^\./, ''), n = name.match(new RegExp('^' + cli + '-(\\d+)$'));
    return n ? base + ' ' + n[1] : base + ' · ' + name;
  }
  // Extra subscriptions made by "Add a subscription" live in ~/.claude-2 …; their seat reads C2.
  const seatMono = id => { const m = accountName(id).match(/ (\d+)$/); return (MONO[id.split(':')[0]] || (accountName(id) || id)[0].toUpperCase()) + (m ? m[1] : ''); };
  const ADD_CLIS = ['claude', 'codex'];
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
    if (acct.timedOut) return { tone: 'wait', text: 'Didn\'t answer in time' };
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
    if (!state.running) runProfile = '';
    $('btn-send').hidden = state.running;
    $('btn-stop').hidden = !state.running;
    $('composer').classList.toggle('locked', !state.cwd || !state.trusted);
    $('prompt').placeholder = !state.cwd ? 'Open a folder to start' : !state.trusted ? 'Trust this folder to run tasks' : state.job?.awaitingApproval ? 'What should change in the plan?' : ui.mode === 'direct' ? 'Ask or instruct one model' : 'Describe the outcome you want';
    updateSend();
    renderPicker();
    renderRun();
    renderSeats();
    renderTask();
    renderEmpty();
    renderUsage();
    if (!teamBusy()) renderTeam();
    $('dc-top').innerHTML = DC.html('top', state);
    $('dc-composer').innerHTML = DC.html('composer', state);
    DC.emit('render', state);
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

  // ——— ensemble: one seat per account; the ring is the room left in its binding window ———
  const RING = 2 * Math.PI * 9.5;
  const MONO = { claude: 'C', codex: 'X', gemini: 'G', antigravity: 'Ag', cursor: 'Cu', opencode: 'Op', copilot: 'Cp', qwen: 'Q', aider: 'A', ollama: 'Ol', lmstudio: 'LM' };
  const hm = ms => {
    const m = Math.max(1, Math.round(ms / 60000));
    if (m < 60) return m + ' m';
    const h = Math.floor(m / 60);
    if (h < 24) return h + ' h' + (m % 60 ? ' ' + (m % 60) + ' m' : '');
    return Math.floor(h / 24) + ' d' + (h % 24 ? ' ' + (h % 24) + ' h' : '');
  };
  let runProfile = '', lastStage = '', seatKey = '';
  function seatInfo(id) {
    const acct = state.accounts[id], st = accountStatus(acct);
    const wins = liveWindows(acct).filter(w => w.appliesTo === 'all');
    const bind = wins.length ? wins.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a)) : null;
    const off = st.tone === 'bad', used = bind ? bind.usedPercent : 0;
    const lvl = off || used >= 100 || !!acct?.cooldownUntil ? 'full' : used >= 80 ? 'high' : 'ok';
    const left = bind?.resetsAt ? Date.parse(bind.resetsAt) - now() : 0;
    const tip = accountName(id) + ' · ' + (off ? st.text : bind ? pct(used) + ' used' + (left > 0 ? ' · resets in ' + hm(left) : '') :
      acct?.cooldownUntil ? 'at limit · back ' + clock(acct.cooldownUntil) : acct ? 'no limits reported' : 'checking…');
    return { off, lvl, arc: bind ? Math.max(0, 100 - used) / 100 * RING : RING, known: !!bind, tip };
  }
  function stageAcct() {
    if (!state?.running) return '';
    const pid = runProfile || state.job?.workflow?.packages?.find(p => p.running)?.profile || '';
    return profileById(pid)?.account || '';
  }
  function renderSeats() {
    const box = $('seats'), ids = accountsInOrder(), key = ids.join('|');
    if (key !== seatKey) {
      seatKey = key;
      box.innerHTML = ids.map(id => '<button type="button" class="seat' + (seatMono(id).length > 1 ? ' two' : '') + '" data-acct="' + esc(id) + '"><svg class="ring" viewBox="0 0 22 22" aria-hidden="true"><circle class="trk" cx="11" cy="11" r="9.5"/><circle class="arc" cx="11" cy="11" r="9.5" transform="rotate(-90 11 11)"/></svg><b aria-hidden="true">' +
        esc(seatMono(id)) + '</b><i class="sdot"></i></button>').join('');
    }
    const cur = stageAcct();
    for (const el of box.querySelectorAll('.seat')) {
      const id = el.dataset.acct, v = seatInfo(id);
      el.classList.toggle('off', v.off); el.classList.toggle('stage', id === cur); el.classList.toggle('unk', !v.known);
      el.dataset.level = v.lvl; el.title = v.tip; el.setAttribute('aria-label', v.tip + (id === cur ? ' · working now' : ''));
      el.querySelector('.arc').style.strokeDasharray = v.arc.toFixed(2) + ' ' + RING.toFixed(2);
    }
    if (cur && lastStage && cur !== lastStage) handoff(lastStage, cur);
    lastStage = cur;
  }
  // A 1 px bracket draws from the seat the work left to the seat it moved to.
  function handoff(from, to) {
    const box = $('seats'), a = box.querySelector('[data-acct="' + CSS.escape(from) + '"]'), b = box.querySelector('[data-acct="' + CSS.escape(to) + '"]');
    if (!a || !b || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const x1 = a.offsetLeft + a.offsetWidth / 2, x2 = b.offsetLeft + b.offsetWidth / 2, el = document.createElement('i');
    el.className = 'hand' + (x2 < x1 ? ' rev' : ''); el.style.left = Math.min(x1, x2) + 'px'; el.style.width = Math.abs(x2 - x1) + 'px';
    box.appendChild(el); el.addEventListener('animationend', () => el.remove());
  }

  // ——— console: the Run chip summarises this run's settings ———
  const DIAL = { max: 'Max', balanced: 'Balanced', eco: 'Eco' };
  let runOpen = false;
  function renderRun() {
    const dial = DIAL[state.ext?.eco?.dial] || '', pref = ui.preference === 'auto' ? 'Auto' : label(ui.preference);
    const notes = [];
    if (Object.values(state.ext?.tokens?.caps || {}).some(v => v > 0)) notes.push('Budget set');
    if (state.ext?.duel?.armed) notes.push('Best of 2 armed');
    if (state.ext?.team?.next) notes.push('Team for next task: ' + state.ext.team.next);
    const text = [dial, pref].filter(Boolean).join(' · ');
    $('run-text').textContent = text;
    $('run-dots').innerHTML = notes.map(() => '<i></i>').join('');
    const t = 'Run settings · ' + text + (notes.length ? ' · ' + notes.join(' · ') : '');
    $('run-chip').title = t; $('run-chip').setAttribute('aria-label', t);
  }
  function setRun(on, refocus) {
    runOpen = on; $('runpop').hidden = !on; $('run-chip').setAttribute('aria-expanded', String(on));
    if (on) ($('runpop').querySelector('.eco-o[aria-checked="true"]') || $('runpop').querySelector('button:not([disabled]), select'))?.focus();
    else if (refocus) $('run-chip').focus();
  }

  function markGoal(show) {
    const goal = show && state?.job?.goal;
    document.querySelectorAll('#log .e-user').forEach(li => li.classList.toggle('is-goal', !!goal && goal.startsWith(li.querySelector('.t')?.textContent || '\u0000')));
  }
  function renderTask() {
    const job = state.job, el = $('task');
    const show = job && (!job.finished || job.workflow?.phase === 'blocked') && job.mode === 'workflow';
    el.hidden = !show;
    // The task card already shows the goal; the matching request line in the log would only repeat it.
    markGoal(show);
    if (!show) return;
    const w = job.workflow;
    const order = PHASES.map(p => p[0]);
    const cur = w.phase === 'done' ? 4 : w.phase === 'blocked' ? -1 : order.indexOf(w.phase === 'approve' ? 'plan' : w.phase);
    const fill = cur < 0 ? 0 : Math.min(cur, 3) / 3 * 100;
    const track = '<span class="tfill" style="width:' + fill + '%"></span>' + PHASES.map(([, t], i) => '<i class="' + (i < cur ? 'done' : i === cur ? 'now' : '') + '" style="left:' + i / 3 * 100 + '%"></i>').join('');
    const phaseNow = cur < 0 ? 'Blocked' : cur > 3 ? 'Done' : job.awaitingApproval ? 'Approve plan' : PHASES[cur][1];
    if (!doneSeeded) { doneSeeded = true; for (const p of w.packages) if (p.status === 'done') doneSeen.add(job.goal + '#' + p.index); }
    const pkgs = job.awaitingApproval ? w.packages.map(p => '<li class="pkg ask" data-open="0"><span class="mark"></span><span class="g">' + esc(p.goal) + '</span>' +
      '<div class="more"><div>' + esc(p.files) + '</div><div>Done when: ' + esc(p.check) + '</div></div></li>').join('') : w.packages.map(p => {
      let m = p.running ? 'run' : p.status === 'done' ? 'done' : p.status === 'review' ? 'review' : p.failures ? 'rework' : '';
      if (m === 'done' && !doneSeen.has(job.goal + '#' + p.index)) { doneSeen.add(job.goal + '#' + p.index); m = 'done pop'; }
      if (p.running && !pkSeen.has(p.index)) { pkSeen.add(p.index); if (!pkOpen.size) pkOpen.add(p.index); }
      liveTail[p.index] = p.tail || '';
      const open = pkOpen.has(p.index);
      const sec = (t, html) => '<div class="pk-l">' + t + '</div>' + html;
      const body = (p.files ? sec('Files', '<div class="pk-t">' + esc(p.files) + '</div>') : '') + (p.check ? sec('Done-check', '<div class="pk-t">' + esc(p.check) + '</div>') : '') +
        (p.running || p.tail ? sec(p.running ? 'Live<span class="live">● live</span>' : 'Last output', '<div class="pk-tail" data-i="' + p.index + '"><pre>' + esc(p.tail || '') + '</pre></div>') : '') +
        (p.role ? sec('Role', '<div class="pk-t">' + esc(customs().find(c => c.id === p.role)?.name || p.role) + '</div>') : '') +
        (p.report ? sec('Report', '<div class="pk-md body">' + markdown(p.report) + '</div>') : '') + (p.review ? sec('Review', '<div class="pk-md body">' + markdown(p.review) + '</div>') : '') +
        (p.notes || []).map(n => sec('Check', '<div class="pk-md body"><b>' + esc(n.name) + '</b> · Verified: ' + esc(n.evidence) + '</div>')).join('') + DC.html('package', p, state);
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
    actions.push(DC.html('taskActions', job, state));
    el.innerHTML = '<div class="task-goal">' + esc(job.goal) + '</div>' +
      '<div class="task-meta"><span class="task-status">' + esc(job.status) + '</span><span class="task-phase">' + phaseNow + '</span></div>' +
      '<div class="track" aria-hidden="true">' + track + '</div>' +
      (pkgs ? '<ol class="pkgs">' + pkgs + '</ol>' : '') +
      (job.next && !state.running ? '<div class="task-next">' + esc(job.wake ? 'Resumes on its own ' + clock(job.wake) + ' when capacity returns.' : job.next) + '</div>' : '') +
      '<div class="task-actions">' + actions.join('') + '</div>';
    el.querySelectorAll('.pk-tail').forEach(b => { const v = keep[b.dataset.i]; b.scrollTop = v == null || v < 0 ? b.scrollHeight : v; fadeTail(b); });
    if (!el.dataset.fadeBound) { el.dataset.fadeBound = '1'; el.addEventListener('scroll', e => { if (e.target.classList?.contains('pk-tail')) fadeTail(e.target); }, true); }
  }
  // Soft top fade only when the live box is scrolled, so the clipped top line dissolves instead of looking cut in half.
  function fadeTail(b) { b.classList.toggle('faded', b.scrollTop > 0); }
  const pkOpen = new Set(), pkSeen = new Set(), liveTail = {}, doneSeen = new Set();
  let doneSeeded = false;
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

  // ——— stage (empty state) ———
  const canWork = a => !!a && a.installed !== false && a.compatible !== false && a.connected !== false;
  const optional = id => !['claude', 'codex'].includes(id.split(':')[0]);
  let moreOpen = false;
  function noticeFor(id) {
    const acct = state.accounts[id], p = state.profiles.find(x => x.account === id);
    if (!acct || !p || p.cli === 'stdio') return '';
    const n = accountName(id);
    const [msg, act] = acct.installed === false ? [n + ' isn\'t installed', '<button class="link" data-install="' + esc(p.id) + '">Install</button>']
      : acct.compatible === false ? [n + ' isn\'t the official CLI', '<button class="link" data-install="' + esc(p.id) + '">Install</button>']
      : acct.connected === false ? [n + ' is signed out', '<button class="link" data-signin="' + esc(p.id) + '">Sign in</button>'] : ['', ''];
    if (!msg) return '';
    const dismissible = optional(id);
    if (dismissible && ui.dismiss[id]) return '';
    return '<div class="notice" role="note"><i class="nd"></i><span class="nt">' + esc(msg) + '</span>' + act +
      (dismissible ? '<button class="nx" type="button" data-dismiss="' + esc(id) + '" aria-label="Dismiss"><svg viewBox="0 0 16 16"><path d="m4.5 4.5 7 7M11.5 4.5l-7 7"/></svg></button>' : '') + '</div>';
  }
  function renderEmpty() {
    const el = $('empty');
    el.hidden = entries.length > 0 || !!(state.job && !state.job.finished);
    if (el.hidden) { moreOpen = false; return; }
    const ids = accountsInOrder(), rows = ids.map(setupRow);
    const firstRun = ids.some(id => state.accounts[id]) && !ids.some(id => canWork(state.accounts[id]));
    const names = role => (state.chains[role] || []).slice(0, 2).map(label).join(', ') || 'none';
    const top = firstRun && rows.some(r => r.needs) ? '<div class="setup"><h2>Setup</h2><div class="hint">Finish these before the first task.</div>' + rows.map(r => r.html).join('') + '</div>'
      : '<div class="notices">' + ids.map(noticeFor).join('') + '</div>';
    const file = state.activeFile || '';
    const chat = ui.mode === 'direct';
    const pipe = chat ? '<p class="sub">The model keeps its own session between messages. If it grows large or the plan hits a limit, DualCode continues on the next best model.</p>'
      : '<div class="pipe" role="list" aria-label="Plan, build, review, final">' + [['Plan', 'lead'], ['Build', 'worker'], ['Review', 'reviewer'], ['Final', 'lead']].map(([t, r], i) =>
        (i ? '<span class="pl" style="--i:' + i + '"></span>' : '') + '<span class="pn" role="listitem" tabindex="0" style="--i:' + i + '" data-tip="' + esc(t + ' · ' + names(r)) + '" aria-label="' + esc(t + ': ' + names(r)) + '"><i></i><b>' + t + '</b></span>').join('') + '</div>';
    const chips = [0, 1, 3].map(i => { const q = QUICK[i]; return '<button type="button" class="sc" data-quick="' + i + '">' + esc(q.chip) + '</button>'; }).join('') +
      '<button type="button" class="sc more" data-more="1" aria-haspopup="dialog" aria-expanded="' + moreOpen + '">More…</button>';
    const more = !moreOpen ? '' : '<div class="morepop" role="dialog" aria-label="More ways to start"><div class="mp-h">Quick actions</div>' + QUICK.map((q, i) => {
      const ok = !!q.prompt(file);
      return '<button class="quick-row" data-quick="' + i + '"' + (ok ? '' : ' disabled') + '><b>' + esc(q.name) + '</b><small>' + esc(!ok && q.off ? q.off : q.note) + '</small></button>';
    }).join('') + DC.html('empty', state) + '</div>';
    const html = top + '<div class="stage"><h1>' + (chat ? 'Ask one model' : 'What should the team build?') + '</h1>' + pipe + '<div class="starters">' + chips + '</div>' + more + '</div>';
    if (el._html === html) return;
    const keep = moreOpen && el.contains(document.activeElement) ? document.activeElement : null;
    el._html = html; el.innerHTML = html;
    if (keep && keep.id) $(keep.id)?.focus();
  }
  function setMore(on, refocus) {
    moreOpen = on; renderEmpty();
    const el = $('empty');
    if (on) { const pop = el.querySelector('.morepop'); pop?.querySelector('button:not([disabled])')?.focus({ preventScroll: true }); pop?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
    else if (refocus) el.querySelector('.sc.more')?.focus();
  }

  function renderUsage() {
    renderUsageCore();
    $('dc-usage').innerHTML = DC.html('usage', state);
  }
  // ——— add a subscription or provider ———
  let addMenu = false, addCustom = null; // addCustom: draft { label, command, args } while the form is open
  function addCard() {
    const has = cli => state.profiles.some(p => p.cli === cli);
    const quick = ADD_CLIS.map(c => '<button class="btn" data-addacct="' + c + '"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9"/></svg>' + (c === 'claude' ? 'Claude' : 'Codex') + '</button>').join('') +
      '<button class="btn" data-addother aria-expanded="' + addMenu + '" aria-haspopup="menu"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9"/></svg>Other provider</button>';
    const others = (state.clis || []).filter(c => !ADD_CLIS.includes(c.id));
    const note = c => has(c.id) ? (c.multi ? 'Add another account' : 'Added') : c.installed === false ? 'Not installed yet' : c.local ? 'Local model' : 'Ready to add';
    const menu = !addMenu ? '' : '<div class="add-menu" role="menu">' + others.map(c => {
      const off = has(c.id) && !c.multi;
      return '<button role="menuitem" data-addacct="' + esc(c.id) + '"' + (off ? ' disabled title="Already added. It keeps one sign-in per computer."' : '') + '><b>' + esc(c.label) + '</b><small>' + esc(note(c)) + '</small></button>';
    }).join('') + '<button role="menuitem" data-addcustom><b>Custom command…</b><small>Any other coding CLI</small></button></div>';
    const d = addCustom;
    const form = !d ? '' : '<form class="add-form" id="add-form"><label><span>Name</span><input class="in" name="label" value="' + esc(d.label) + '" placeholder="My agent" autocomplete="off" spellcheck="false"></label>' +
      '<label><span>Command</span><input class="in" name="command" value="' + esc(d.command) + '" placeholder="my-agent --quiet" autocomplete="off" spellcheck="false"><small>Runs in your project. It reads the task on stdin and prints its answer.</small></label>' +
      (d.error ? '<div class="add-err" role="alert">' + esc(d.error) + '</div>' : '') +
      '<div class="add-acts"><button type="button" class="btn" data-addcancel>Cancel</button><button type="submit" class="btn primary">Add</button></div></form>';
    return '<div class="acct add" id="acct-add"><div class="acct-head"><span class="acct-name">Add a subscription or provider</span></div>' +
      '<div class="acct-models">Sign in with another account, or bring in any coding CLI. DualCode spreads work across them and switches when one is full.</div>' +
      '<div class="add-row">' + quick + '</div>' + menu + form + '</div>';
  }
  function submitCustom(fm) {
    const label = fm.label.value.trim(), line = fm.command.value.trim();
    const parts = line.match(/"[^"]*"|'[^']*'|\S+/g) || [];
    const args = parts.slice(1).map(a => a.replace(/^(["'])(.*)\1$/, '$2'));
    if (!parts.length) { addCustom = { label, command: line, error: 'Type the command that runs the CLI.' }; renderUsage(); $('add-form')?.command.focus(); return; }
    vscode.postMessage({ type: 'addAccount', cli: 'stdio', label: label || parts[0].replace(/^.*[\\/]/, ''), command: parts[0].replace(/^(["'])(.*)\1$/, '$2'), args });
  }
  function renderUsageCore() {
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
        : '<div class="note">' + esc(acct?.usageDetail || (acct?.connected === false ? 'Sign in to see plan usage.' : first?.cli === 'gemini' || first?.cli === 'antigravity' ? (first.cli === 'gemini' ? 'Gemini CLI' : 'Antigravity CLI') + ' does not report plan limits here. DualCode routes around it using the errors it returns.' : acct ? 'No plan limits reported yet.' : 'Reading plan usage…')) + '</div>';
      const foot = '<div class="acct-foot"><span>' + (acct?.observedAt ? 'Updated ' + esc(ago(acct.observedAt)) : acct?.checkedAt ? 'Checked ' + esc(ago(acct.checkedAt)) : '') + '</span><span class="acct-acts">' +
        ((id.includes(':') || !ADD_CLIS.includes(first?.cli)) && accountsInOrder().length > 1 ? '<button class="link rm-acct" data-rmacct="' + esc(id) + '">Remove</button>' : '') +
        (needsInstall(acct) && first?.cli !== 'stdio' ? '<button class="btn" data-install="' + esc(first.id) + '">' + (acct.installed === false ? 'Install' : 'Install official') + '</button>'
          : acct?.connected === false && canSignIn(acct, first) ? '<button class="btn" data-signin="' + esc(first.id) + '">Sign in</button>' : '') + '</span></div>';
      return '<div class="acct"><div class="acct-head"><span class="acct-name">' + esc(accountName(id)) + (acct?.plan ? '<span class="plan">' + esc(acct.plan) + '</span>' : '') + '</span>' +
        '<span class="acct-state ' + st.tone + '">' + esc(st.text) + '</span></div>' + (models ? '<div class="acct-models">' + esc(models) + '</div>' : '') + body + foot + '</div>';
    });
    const add = addCard();
    const fm = $('add-form'), focus = fm && fm.contains(document.activeElement) ? document.activeElement.name : '';
    if (fm) addCustom = { ...addCustom, label: fm.label.value, command: fm.command.value };
    $('accounts').innerHTML = '<div class="section-head"><h2>Plan usage</h2><span class="hint">Account-wide, same as your plan page</span></div>' + '<div class="accts">' + cards.join('') + add + '</div>';
    if (focus) { const el = $('add-form')?.[focus]; if (el) { el.focus({ preventScroll: true }); el.setSelectionRange(el.value.length, el.value.length); } }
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
  const MODEL_HINT = { claude: 'opus', codex: 'gpt-5-codex', gemini: 'gemini-2.5-pro', antigravity: 'gemini-helium' };
  // Model catalogs per CLI and config folder: undefined = not asked, 'loading', null = none (free text), or { models, fallback }.
  const cats = {}, HAS_CATALOG = ['claude', 'codex', 'antigravity'];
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
  const team = { form: null, menu: null, rename: null, drag: null, say: '', pop: null, role: null, rule: null, reset: false };
  const teamBusy = () => !!(team.form || team.menu || team.rename || team.drag || team.pop || team.role || team.rule || team.reset);
  const chainsOf = () => JSON.parse(JSON.stringify(state.chains));
  // Roles: the four built-ins plus the user's own. Chain keys: "lead" … or "custom:<id>".
  const customs = () => state.customRoles || [];
  const roleKeys = () => [...Object.keys(ROLE_TEXT), ...customs().map(c => 'custom:' + c.id)];
  const customOf = key => (key.startsWith('custom:') ? customs().find(c => c.id === key.slice(7)) : null);
  const roleName = key => (customOf(key)?.name || ROLE_TEXT[key]?.[0] || key);
  const effortAt = (key, id) => state.efforts?.[key]?.[id] || '';
  // Efforts a profile's model supports (from the catalog). No catalog (other CLIs, still loading): none, so no select.
  function effortInfo(p) {
    const cat = catOf(p.cli, p.configDir);
    if (!cat || cat === 'loading') return { list: [], def: p.effort || '' };
    const m = modelOf(cat, p.model || cat.fallback?.model);
    return { list: m ? m.efforts : unionEfforts(cat), def: p.effort || (m ? (p.model ? m.defaultEffort : cat.fallback?.effort || m.defaultEffort) : '') };
  }
  const entryOf = (key, id, efforts) => (efforts[key]?.[id] ? { profile: id, effort: efforts[key][id] } : id);
  function payload(chains, efforts) {
    const roles = {};
    for (const r of Object.keys(ROLE_TEXT)) roles[r] = (chains[r] || []).map(id => entryOf(r, id, efforts));
    const customRoles = customs().map(c => ({ id: c.id, name: c.name, does: c.does, kind: c.kind, chain: (chains['custom:' + c.id] || []).map(id => entryOf('custom:' + c.id, id, efforts)) }));
    return { roles, customRoles };
  }
  // Keeps only efforts whose profile is still in that role's chain.
  function pruned(chains, efforts) {
    const out = {};
    for (const [k, m] of Object.entries(efforts || {})) for (const [id, e] of Object.entries(m)) if (e && (chains[k] || []).includes(id)) (out[k] = out[k] || {})[id] = e;
    return out;
  }
  function setRoles(chains, focus, efforts = state.efforts) {
    state.chains = chains; state.efforts = pruned(chains, efforts); team.say = focus?.say || '';
    const pl = payload(chains, state.efforts);
    vscode.postMessage({ type: 'setRoles', roles: pl.roles });
    if (customs().length) vscode.postMessage({ type: 'saveCustomRoles', roles: pl.customRoles });
    renderTeam();
    if (focus?.id) { const el = document.querySelector('.chip[data-role="' + focus.role + '"][data-id="' + CSS.escape(focus.id) + '"]'); if (el) el.focus(); }
  }
  const profileEdit = p => ({ id: p.id, label: p.label, cli: p.cli, model: p.model, effort: p.effort || '', configDir: p.configDir || '', roles: p.roles || [], enabled: p.enabled });
  const saveProfiles = list => vscode.postMessage({ type: 'saveProfiles', profiles: list });
  const effLabel = (key, id) => { const e = effortAt(key, id); return label(id) + (e ? ' · ' + effortLabel(e) : ''); };

  // The "+" menu: per connected CLI, models already set up, then every catalog model that is not (picking one creates its profile).
  const cliCatalog = cliId => { const dir = state.profiles.find(p => p.cli === cliId)?.configDir || ''; return { dir, cat: catOf(cliId, dir) }; };
  function poolGroups(key) {
    const cats = {};
    for (const c of state.clis) { const { dir, cat } = cliCatalog(c.id); if (HAS_CATALOG.includes(c.id)) needCat(c.id, dir); cats[c.id] = cat; }
    return T.pool({ profiles: state.profiles, accounts: state.accounts, clis: state.clis, cats, chain: state.chains[key] || [] });
  }
  function poolMenu(key, dot) {
    const groups = poolGroups(key);
    if (!groups.length) return '<div class="menu pool" role="menu"><span class="none">Sign in to a CLI on the Usage tab to add its models.</span></div>';
    const item = (attrs, d, name, note) => '<button role="menuitem" ' + attrs + '>' + d + '<span class="mi"><span class="mi-n">' + esc(name) + '</span>' + (note ? '<span class="mi-s">' + esc(note) + '</span>' : '') + '</span></button>';
    return '<div class="menu pool" role="menu" aria-label="Add a model to ' + esc(roleName(key)) + '">' + groups.map(g => {
      const { cat } = cliCatalog(g.cli);
      const have = g.configured.map(p => item('data-addto="' + esc(key) + '" data-id="' + esc(p.id) + '"', dot(p.id), p.label, p.model ? (cat && cat !== 'loading' ? modelOf(cat, p.model)?.note : '') || p.model : 'CLI default')).join('');
      const fresh = g.fresh.map(m => item('data-addnew="' + esc(key) + '" data-cli="' + esc(g.cli) + '" data-model="' + esc(m.id) + '"', '<span class="d new"></span>', m.label, m.note)).join('');
      return '<div class="mg" role="presentation">' + esc(g.label) + '</div>' + have + (have && fresh ? '<div class="msep" role="separator"></div>' : '') + fresh +
        (g.loading ? '<span class="none">Loading models…</span>' : '');
    }).join('') + '</div>';
  }
  function addNew(key, cli, modelId) {
    const { dir, cat } = cliCatalog(cli);
    const model = cat && cat !== 'loading' ? modelOf(cat, modelId) : null; if (!model) return;
    if (state.profiles.some(p => p.cli === cli && p.model === modelId)) return; // already set up: one profile per model
    const prof = T.profileFor(cli, model, state.profiles, dir);
    const chains = chainsOf(); chains[key] = [...(chains[key] || []), prof.id];
    state.profiles = [...state.profiles, { ...prof, account: state.profiles.find(p => p.cli === cli)?.account || cli }];
    state.chains = chains; team.menu = null; team.say = prof.label + ' added to ' + roleName(key);
    const pl = payload(chains, pruned(chains, state.efforts));
    vscode.postMessage({ type: 'saveProfiles', profiles: state.profiles.slice(0, -1).map(profileEdit).concat(prof), roles: pl.roles, customRoles: customs().length ? pl.customRoles : undefined });
    renderTeam();
    const el = document.querySelector('.chip[data-role="' + CSS.escape(key) + '"][data-id="' + CSS.escape(prof.id) + '"]'); if (el) el.focus();
  }

  // Chip popover: effort for this model in this role, order, removal.
  function popover(key, id, i, chain) {
    const p = profileById(id); if (!p) return '';
    const info = effortInfo(p), cur = effortAt(key, id);
    const sel = info.list.length ? '<label>Reasoning effort<span class="sel"><select class="in" name="peffort" data-role="' + esc(key) + '" data-id="' + esc(id) + '"><option value=""' + (cur ? '' : ' selected') + '>Default' + (info.def ? ' · ' + esc(effortLabel(info.def)) : '') + '</option>' +
      info.list.map(e => '<option value="' + esc(e) + '"' + (e === cur ? ' selected' : '') + '>' + esc(effortLabel(e)) + '</option>').join('') + '</select></span></label>' : '';
    const act = (attr, text, off) => '<button type="button" ' + attr + (off ? ' disabled' : '') + '>' + text + '</button>';
    return '<div class="pop" role="dialog" aria-label="' + esc(p.label) + ' in ' + esc(roleName(key)) + '"><div class="pop-t">' + esc(p.label) + '<small>' + esc(roleName(key)) + ' · #' + (i + 1) + ' of ' + chain.length + '</small></div>' + sel +
      '<div class="pop-a">' + act('data-pmove="-1" data-role="' + esc(key) + '" data-id="' + esc(id) + '"', 'Move earlier', i === 0) + act('data-pmove="1" data-role="' + esc(key) + '" data-id="' + esc(id) + '"', 'Move later', i === chain.length - 1) +
      act('class="danger" data-prm="1" data-role="' + esc(key) + '" data-id="' + esc(id) + '"', 'Remove from role', chain.length < 2) + '</div></div>';
  }
  const closePop = () => { if (team.pop) { const o = team.pop; team.pop = null; renderTeam(); const c = document.querySelector('.chip[data-role="' + CSS.escape(o.role) + '"][data-id="' + CSS.escape(o.id) + '"]'); if (c) c.focus(); } };

  function renderTeam() {
    const dot = id => '<span class="d ' + accountStatus(state.accounts[profileById(id)?.account]).tone + '"></span>';
    const sepSvg = '<span class="sep" aria-label="then"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg></span>';
    const roles = roleKeys().map(r => {
      const chain = state.chains[r] || [], c = customOf(r), open = team.pop?.role === r ? team.pop.id : '';
      const chips = chain.map((id, i) => (i ? sepSvg : '') + '<span class="cw"><span class="chip" role="button" draggable="true" tabindex="0" data-role="' + esc(r) + '" data-i="' + i + '" data-id="' + esc(id) + '" aria-haspopup="dialog" aria-expanded="' + (open === id) + '" title="Click for options, or drag. Alt+←/→ reorders">' + dot(id) +
        '<span class="cl">' + esc(effLabel(r, id)) + '</span></span>' + (open === id ? popover(r, id, i, chain) : '') + '</span>').join('');
      const menu = team.menu === r ? poolMenu(r, dot) : '';
      const name = c ? '<div class="role-name"><span class="rn"><span class="rn-t" title="' + esc(c.name) + '">' + esc(c.name) + '</span><span class="addwrap"><button class="icon-btn more-btn" data-rmore="' + esc(c.id) + '" aria-haspopup="menu" aria-expanded="' + (team.menu === 'r:' + c.id) + '" aria-label="More for ' + esc(c.name) + '">…</button>' +
          (team.menu === 'r:' + c.id ? '<div class="menu" role="menu"><button role="menuitem" data-redit="' + esc(c.id) + '">Edit…</button><button role="menuitem" data-rdel="' + esc(c.id) + '">Delete</button></div>' : '') + '</span></span><small class="kind"><span class="tag">' + (c.kind === 'check' ? 'Checks' : 'Builds') + '</span></small><small class="does" title="' + esc(c.does) + '">' + esc(c.does) + '</small></div>'
        : '<div class="role-name">' + ROLE_TEXT[r][0] + '<small>' + ROLE_TEXT[r][1] + '</small></div>';
      return '<div class="role">' + name + '<div class="chain" data-role="' + esc(r) + '">' + chips +
        '<span class="addwrap"><button class="chip add" data-menu="' + esc(r) + '" aria-haspopup="menu" aria-expanded="' + (team.menu === r) + '" aria-label="Add a model to ' + esc(roleName(r)) + '" title="Add a model"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5v9M3.5 8h9"/></svg></button>' + menu + '</span></div>' + (c && team.rdel === c.id ? '<div class="confirm" role="alertdialog" aria-label="Delete role"><span>Delete ' + esc(c.name) + '? Its models are removed from the team.</span><button class="btn danger" data-rdelgo="' + esc(c.id) + '">Delete</button><button class="btn" data-rdelno="1">Cancel</button></div>' : '') + '</div>';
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
    const roleForm = renderRoleForm();
    const pb = renderPlaybook();
    $('team').innerHTML = '<div class="section-head"><h2>Roles</h2><span class="hint">First choice first</span></div><div class="roles">' + roles + '</div>' + roleForm + '<div class="sr" aria-live="polite">' + esc(team.say) + '</div>' +
      (state.problems.length ? '<div class="problems">' + state.problems.map(esc).join('<br>') + '</div>' : '') +
      '<div class="section-head"><h2>Models</h2><button class="link" data-act="settings">Open settings JSON</button></div><ul class="models">' + rows + '</ul>' + form +
      pb +
      '<div class="section-head"><h2>Project</h2></div><div class="row-actions"><button class="btn" data-act="openRules">Project rules</button><button class="btn" data-act="openProgress">Progress file</button>' +
      '<button class="btn" data-act="forget" title="The next task starts without earlier handoffs">Clean slate</button></div>' +
      '<div class="row-actions"><button class="link" data-act="walkthrough">Getting started</button></div>' + DC.html('team', state);
    foldTeam();
    const m = $('team').querySelector('.menu, .pop');
    if (m) {
      const r = m.getBoundingClientRect(); if (r.right > window.innerWidth - 8) m.style.left = Math.min(0, window.innerWidth - 8 - r.right) + 'px';
      if (!m.dataset.seen) { m.dataset.seen = '1'; const first = m.querySelector('select, button:not([disabled])'); if (first && !team.keepFocus) first.focus(); }
    }
    if (team.keepFocus) { const el = $('team').querySelector(team.keepFocus); team.keepFocus = ''; if (el) el.focus(); }
    const ri = $('team').querySelector('.rename'); if (ri) { ri.focus(); ri.select(); }
    { const rf = team.role; if (rf?.focus) { const el = $('team').querySelector('#rform [name="' + rf.focus + '"]'); if (el) el.focus(); rf.focus = ''; }
      if (team.focusRule) { team.focusRule = false; const el = $('team').querySelector('#pform [name="title"]'); if (el) el.focus(); }
      if (team.focusConfirm) { team.focusConfirm = false; const el = $('team').querySelector('[data-resetgo]'); if (el) el.focus(); } }
    if (f && f.focus) { const el = $('team').querySelector('[name="' + f.focus + '"]'); if (el) el.focus(); f.focus = ''; }
  }
  // ——— Team tab: every section folds. Open/closed is remembered per section title. ———
  const FOLD_OPEN = { Roles: true };
  function foldStatus(title) {
    const x = state.ext || {};
    switch (title) {
      case 'Roles': return roleKeys().length + ' roles · ' + state.profiles.filter(p => p.enabled).length + ' models';
      case 'Models': return state.profiles.length + (state.profiles.length === 1 ? ' model' : ' models');
      case 'Playbook': return (state.playbook || []).length + ' rules';
      case 'Project memory': return x.memory ? x.memory.facts.length + (x.memory.facts.length === 1 ? ' fact' : ' facts') : '';
      case 'Command guard': return x.guard ? (x.guard.enabled ? 'On' : 'Off') : '';
      case 'Tools (MCP)': return (x.tools || []).length ? x.tools.length + (x.tools.length === 1 ? ' server' : ' servers') : 'No servers';
      case 'Background runs': return x.background ? (x.background.on ? 'On' : 'Off') : '';
      default: return '';
    }
  }
  function foldTeam() {
    const root = $('team'), parents = [root, ...root.querySelectorAll(':scope > section')];
    for (const par of parents) {
      for (const h of [...par.children].filter(c => c.classList.contains('section-head'))) {
        const body = [];
        for (let n = h.nextElementSibling; n && !n.classList.contains('section-head'); n = n.nextElementSibling) body.push(n);
        const title = h.querySelector('h2')?.textContent.trim() || '', st = foldStatus(title), hint = h.querySelector('.hint');
        const det = document.createElement('details'), sum = document.createElement('summary'), inner = document.createElement('div');
        det.className = 'fold'; det.dataset.fold = title; det.open = title in ui.fold ? ui.fold[title] : !!FOLD_OPEN[title];
        sum.innerHTML = '<span class="fchev" aria-hidden="true"></span>';
        const h2 = h.querySelector('h2'); if (h2) sum.appendChild(h2);
        sum.insertAdjacentHTML('beforeend', '<span class="fold-st">' + esc(st) + '</span>');
        for (const b of h.querySelectorAll('button')) sum.appendChild(b);
        inner.className = 'fold-body';
        if (hint && hint.textContent !== st) inner.insertAdjacentHTML('afterbegin', '<div class="fold-hint">' + esc(hint.textContent) + '</div>');
        for (const n of body) inner.appendChild(n);
        det.append(sum, inner); par.insertBefore(det, h); h.remove();
      }
    }
  }
  $('team').addEventListener('toggle', e => {
    const d = e.target;
    if (d.matches?.('details.fold') && ui.fold[d.dataset.fold] !== d.open) { ui.fold[d.dataset.fold] = d.open; persist(); }
  }, true);

  // ——— custom roles ———
  const KIND_TEXT = { build: 'Builds', check: 'Checks' };
  const KIND_HELP = { build: 'The lead can give it packages that match what it does.', check: 'Reviews every package after the reviewer; a rejection sends the package back with its notes.' };
  // Model choices for a new role: every connected CLI's set-up models, then its catalog models that are not set up yet.
  function modelOptions(sel) {
    const groups = poolGroups('');
    const opts = groups.map(g => '<optgroup label="' + esc(g.label) + '">' + g.configured.map(p => '<option value="p:' + esc(p.id) + '"' + ('p:' + p.id === sel ? ' selected' : '') + '>' + esc(p.label) + '</option>').join('') +
      g.fresh.map(m => '<option value="m:' + esc(g.cli + ':' + m.id) + '"' + ('m:' + g.cli + ':' + m.id === sel ? ' selected' : '') + '>' + esc(m.label) + '</option>').join('') + '</optgroup>').join('');
    return { html: opts, first: groups.flatMap(g => g.configured.map(p => 'p:' + p.id).concat(g.fresh.map(m => 'm:' + g.cli + ':' + m.id)))[0] || '' };
  }
  function roleEfforts(model) {
    if (!model) return { list: [], def: '' };
    if (model.startsWith('p:')) { const p = profileById(model.slice(2)); return p ? effortInfo(p) : { list: [], def: '' }; }
    const [, cli, ...rest] = model.split(':'), { cat } = cliCatalog(cli), m = cat && cat !== 'loading' ? modelOf(cat, rest.join(':')) : null;
    return { list: m ? m.efforts : [], def: m?.defaultEffort || '' };
  }
  function renderRoleForm() {
    const f = team.role;
    if (!f) return '<div class="row-actions"><button class="btn" data-newrole="1">+ New role</button></div>';
    const { html, first } = f.edit ? { html: '', first: '' } : modelOptions(f.model);
    if (!f.edit && !f.model) f.model = first;
    const eff = roleEfforts(f.model), effort = eff.list.includes(f.effort) ? f.effort : '';
    const left = (v, max) => max - String(v || '').length;
    return '<form class="mform" id="rform" novalidate aria-label="' + (f.edit ? 'Edit role' : 'New role') + '"><div class="mtitle">' + (f.edit ? 'Edit role' : 'New role') + '</div>' +
      '<label>Name<input class="in" name="name" value="' + esc(f.name) + '" maxlength="' + T.NAME_MAX + '" placeholder="Security reviewer" autocomplete="off"></label>' +
      '<label>What it does<textarea class="in" name="does" rows="2" maxlength="' + T.DOES_MAX + '" placeholder="Looks for injection, unsafe input handling and leaked secrets">' + esc(f.does) + '</textarea><small>Sent to the lead and to this role\'s model. ' + left(f.does, T.DOES_MAX) + ' left.</small></label>' +
      '<label>Type<span class="sel"><select class="in" name="kind">' + Object.keys(KIND_TEXT).map(k => '<option value="' + k + '"' + (k === f.kind ? ' selected' : '') + '>' + esc(KIND_TEXT[k]) + '</option>').join('') + '</select></span><small class="khelp">' + esc(KIND_HELP[f.kind] || '') + '</small></label>' +
      (f.edit ? '' : '<label>First model<span class="sel"><select class="in" name="rmodel"' + (html ? '' : ' disabled') + '>' + (html || '<option>No connected CLI</option>') + '</select></span></label>' +
        (eff.list.length ? '<label>Reasoning effort<span class="sel"><select class="in" name="reffort"><option value=""' + (effort ? '' : ' selected') + '>Default' + (eff.def ? ' · ' + esc(effortLabel(eff.def)) : '') + '</option>' + eff.list.map(e => '<option value="' + esc(e) + '"' + (e === effort ? ' selected' : '') + '>' + esc(effortLabel(e)) + '</option>').join('') + '</select></span></label>' : '')) +
      '<div class="ferr" role="alert">' + esc(f.error || '') + '</div><div class="row-actions"><button class="btn primary" type="submit">' + (f.edit ? 'Save' : 'Create role') + '</button><button class="btn" type="button" data-cancelrole="1">Cancel</button></div></form>';
  }
  function readRoleForm() {
    const fm = $('rform'); if (!fm) return null;
    return { ...team.role, name: fm.name.value, does: fm.does.value.replace(/\s+/g, ' ').trim(), kind: fm.kind.value, model: fm.rmodel && !fm.rmodel.disabled ? fm.rmodel.value : team.role.model, effort: fm.reffort ? fm.reffort.value : '' };
  }
  function submitRole() {
    const f = readRoleForm(); if (!f) return;
    const err = T.validateRole(f, customs(), f.edit) || (!f.edit && !f.model ? 'Choose a model.' : '');
    if (err) { team.role = { ...f, error: err, focus: /name|Name|role named/.test(err) ? 'name' : /does|under 160|Keep it/.test(err) ? 'does' : '' }; return renderTeam(); }
    const name = f.name.trim();
    team.role = null;
    if (f.edit) {
      state.customRoles = customs().map(c => (c.id === f.edit ? { ...c, name, does: f.does, kind: f.kind } : c));
      vscode.postMessage({ type: 'saveCustomRoles', roles: payload(state.chains, state.efforts).customRoles });
      team.say = name + ' updated'; return renderTeam();
    }
    const id = T.uniqueId(name, [...Object.keys(ROLE_TEXT), ...customs().map(c => c.id)]), key = 'custom:' + id;
    let pid = f.model.slice(2), extra = null;
    if (f.model.startsWith('m:')) {
      const [, cli, ...rest] = f.model.split(':'), { dir, cat } = cliCatalog(cli), m = cat && cat !== 'loading' ? modelOf(cat, rest.join(':')) : null;
      if (!m) { team.role = { ...f, error: 'That model is not available right now.' }; return renderTeam(); }
      const have = state.profiles.find(p => p.cli === cli && p.model === m.id);
      if (have) pid = have.id; else { extra = T.profileFor(cli, m, state.profiles, dir); pid = extra.id; }
    }
    const before = state.profiles.map(profileEdit);
    if (extra) state.profiles = [...state.profiles, { ...extra, account: state.profiles.find(p => p.cli === extra.cli)?.account || extra.cli }];
    state.customRoles = [...customs(), { id, name, does: f.does, kind: f.kind, chain: [pid] }];
    state.chains = { ...state.chains, [key]: [pid] };
    state.efforts = { ...state.efforts, ...(f.effort ? { [key]: { [pid]: f.effort } } : {}) };
    const pl = payload(state.chains, state.efforts);
    vscode.postMessage(extra ? { type: 'saveProfiles', profiles: before.concat(extra), roles: pl.roles, customRoles: pl.customRoles } : { type: 'saveCustomRoles', roles: pl.customRoles });
    team.say = name + ' added to the team'; renderTeam();
  }
  function deleteRole(id) {
    const c = customs().find(x => x.id === id); if (!c) return;
    const chains = chainsOf(); delete chains['custom:' + id];
    state.customRoles = customs().filter(x => x.id !== id); state.chains = chains; state.efforts = pruned(chains, state.efforts);
    vscode.postMessage({ type: 'saveCustomRoles', roles: payload(chains, state.efforts).customRoles });
    team.menu = null; team.say = c.name + ' deleted'; renderTeam();
  }

  // ——— playbook ———
  function renderPlaybook() {
    const rules = state.playbook || [], r = team.rule;
    const form = i => {
      const v = r.i === i ? r : { title: '', text: '' };
      return '<form class="mform rform" id="pform" novalidate aria-label="' + (i < 0 ? 'New rule' : 'Edit rule') + '"><label>Title<input class="in" name="title" value="' + esc(v.title) + '" maxlength="' + T.TITLE_MAX + '" autocomplete="off"></label>' +
        '<label>Rule<textarea class="in" name="text" rows="3" maxlength="' + T.TEXT_MAX + '">' + esc(v.text) + '</textarea><small>' + (T.TEXT_MAX - String(v.text).length) + ' left</small></label>' +
        '<div class="ferr" role="alert">' + esc(r.error || '') + '</div><div class="row-actions"><button class="btn primary" type="submit">Save</button><button class="btn" type="button" data-cancelrule="1">Cancel</button>' +
        (i >= 0 ? '<button class="btn danger" type="button" data-rmrule="' + i + '">Remove</button>' : '') + '</div></form>';
    };
    const items = rules.map((x, i) => '<li>' + (r && r.i === i ? form(i) : '<button class="rule" data-rule="' + i + '" aria-label="Edit rule: ' + esc(x.title) + '"><b>' + esc(x.title) + '</b><span>' + esc(x.text) + '</span></button>') + '</li>').join('') +
      (r && r.i === -1 ? '<li>' + form(-1) + '</li>' : '') +
      '<li class="fixed"><div class="rule"><b>' + esc((state.safety || {}).title) + '</b><span>' + esc((state.safety || {}).text) + ' <em class="lock"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>Always on</em></span></div></li>';
    const confirm = team.reset ? '<div class="confirm" role="alertdialog" aria-label="Reset the playbook"><span>Replace your rules with the defaults?</span><button class="btn primary" data-resetgo="1">Reset</button><button class="btn" data-resetno="1">Cancel</button></div>' : '';
    return '<div class="section-head"><h2>Playbook</h2><span class="hint">Sent to every model</span></div>' + '<ul class="rules">' + items + '</ul>' +
      '<div class="row-actions"><button class="btn" data-addrule="1"' + (rules.length >= T.MAX_RULES ? ' disabled title="At most ' + T.MAX_RULES + ' rules"' : '') + '>+ Add rule</button><button class="btn" data-resetrules="1">Reset to defaults</button></div>' + confirm;
  }
  const savePlaybook = rules => { state.playbook = rules; vscode.postMessage({ type: 'savePlaybook', rules }); };
  function submitRule() {
    const fm = $('pform'); if (!fm) return;
    const v = { i: team.rule.i, title: fm.title.value.trim(), text: fm.text.value.replace(/\s+/g, ' ').trim() }, err = T.validateRule(v);
    if (err) { team.rule = { ...v, error: err }; return renderTeam(); }
    const rules = (state.playbook || []).slice();
    if (v.i < 0) rules.push({ title: v.title, text: v.text }); else rules[v.i] = { title: v.title, text: v.text };
    team.rule = null; team.say = 'Rule ' + v.title + ' saved'; savePlaybook(rules); renderTeam();
  }

  const closeMenu = () => { if (team.menu) { const o = team.menu; team.menu = null; renderTeam(); const b = $('team').querySelector(o.startsWith('m:') ? '[data-more="' + CSS.escape(o.slice(2)) + '"]' : o.startsWith('r:') ? '[data-rmore="' + CSS.escape(o.slice(2)) + '"]' : '[data-menu="' + CSS.escape(o) + '"]'); if (b) b.focus(); } };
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
    vscode.postMessage({ type: 'saveProfiles', roles: payload(chains, state.efforts).roles, profiles: edits.concat({ id, label: name, cli: f.cli, model: f.model, effort: f.effort, configDir: f.configDir, roles: f.roles, enabled: true }) });
    renderTeam();
  }

  const teamEl = () => $('team');
  const togglePop = (role, id) => { team.menu = null; team.pop = team.pop?.role === role && team.pop.id === id ? null : { role, id }; renderTeam(); if (!team.pop) { const c = document.querySelector('.chip[data-role="' + CSS.escape(role) + '"][data-id="' + CSS.escape(id) + '"]'); if (c) c.focus(); } };
  teamEl().addEventListener('click', e => {
    const chip = e.target.closest('.chip[data-id]');
    if (chip && !e.target.closest('.pop')) return togglePop(chip.dataset.role, chip.dataset.id);
    const t = e.target.closest('button'); if (!t) { return; }
    const d = t.dataset;
    if (d.prm) { const c = chainsOf(); c[d.role] = c[d.role].filter(id => id !== d.id); team.pop = null; return setRoles(c, { say: label(d.id) + ' removed from ' + roleName(d.role) }); }
    if (d.pmove) {
      const c = chainsOf(), i = c[d.role].indexOf(d.id), to = i + Number(d.pmove); if (i < 0 || to < 0 || to >= c[d.role].length) return;
      c[d.role] = T.move(c[d.role], i, Number(d.pmove) < 0 ? i - 1 : i + 2); team.keepFocus = '[data-pmove="' + d.pmove + '"]:not([disabled])';
      return setRoles(c, { say: label(d.id) + ' moved to position ' + (to + 1) + ' of ' + c[d.role].length + ' in ' + roleName(d.role) });
    }
    if (d.menu) { team.pop = null; team.menu = team.menu === d.menu ? null : d.menu; return renderTeam(); }
    if (d.addto) { const c = chainsOf(); c[d.addto].push(d.id); team.menu = null; return setRoles(c, { role: d.addto, id: d.id, say: label(d.id) + ' added to ' + roleName(d.addto) }); }
    if (d.addnew) return addNew(d.addnew, d.cli, d.model);
    if (d.newrole) { team.menu = null; team.pop = null; team.role = { edit: '', name: '', does: '', kind: 'build', model: '', effort: '', error: '', focus: 'name' }; return renderTeam(); }
    if (d.cancelrole) { team.role = null; return renderTeam(); }
    if (d.rmore) { team.pop = null; team.menu = team.menu === 'r:' + d.rmore ? null : 'r:' + d.rmore; return renderTeam(); }
    if (d.redit) { const c = customs().find(x => x.id === d.redit); if (!c) return; team.menu = null; team.role = { edit: c.id, name: c.name, does: c.does, kind: c.kind, model: '', effort: '', error: '', focus: 'name' }; return renderTeam(); }
    if (d.rdel) { team.menu = null; team.rdel = d.rdel; return renderTeam(); }
    if (d.rdelno) { team.rdel = null; return renderTeam(); }
    if (d.rdelgo) { team.rdel = null; return deleteRole(d.rdelgo); }
    if (d.rule != null) { const x = (state.playbook || [])[Number(d.rule)]; if (!x) return; team.rule = { i: Number(d.rule), title: x.title, text: x.text, error: '' }; team.focusRule = true; return renderTeam(); }
    if (d.addrule) { team.rule = { i: -1, title: '', text: '', error: '' }; team.focusRule = true; return renderTeam(); }
    if (d.cancelrule) { team.rule = null; return renderTeam(); }
    if (d.rmrule) { const rules = (state.playbook || []).filter((_, i) => i !== Number(d.rmrule)); team.rule = null; team.say = 'Rule removed'; savePlaybook(rules); return renderTeam(); }
    if (d.resetrules) { team.reset = true; team.focusConfirm = true; return renderTeam(); }
    if (d.resetno) { team.reset = false; renderTeam(); const b = $('team').querySelector('[data-resetrules]'); if (b) b.focus(); return; }
    if (d.resetgo) { team.reset = false; state.playbook = null; vscode.postMessage({ type: 'savePlaybook', reset: true }); team.say = 'Playbook reset to the defaults'; return renderTeam(); }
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
  teamEl().addEventListener('input', e => {
    const n = e.target.name, max = n === 'does' ? T.DOES_MAX : n === 'text' ? T.TEXT_MAX : 0;
    if (!max) return;
    const small = e.target.parentElement.querySelector('small'); if (small) small.textContent = small.textContent.replace(/\d+ left/, (max - e.target.value.length) + ' left');
  });
  teamEl().addEventListener('submit', e => { e.preventDefault(); if (e.target.id === 'rform') submitRole(); else if (e.target.id === 'pform') submitRule(); else submitForm(); });
  teamEl().addEventListener('change', e => {
    const n = e.target.name;
    if (n === 'peffort') {
      const { role, id } = e.target.dataset, v = e.target.value, efforts = JSON.parse(JSON.stringify(state.efforts || {}));
      if (v) (efforts[role] = efforts[role] || {})[id] = v; else if (efforts[role]) delete efforts[role][id];
      team.keepFocus = 'select[name="peffort"]';
      return setRoles(chainsOf(), { say: label(id) + ' set to ' + (v ? effortLabel(v) : 'its default effort') + ' in ' + roleName(role) }, efforts);
    }
    if (n === 'kind' || n === 'rmodel') { team.role = { ...readRoleForm(), error: '', focus: n === 'kind' ? 'kind' : 'rmodel' }; return renderTeam(); }
    if (n === 'cli') { team.form = { ...readForm(), model: '', effort: '', other: false, error: '', focus: 'msel' }; renderTeam(); }
    else if (n === 'msel') { const f = readForm(); team.form = { ...f, error: '', focus: f.other ? 'mother' : 'msel' }; renderTeam(); }
    else if (n === 'effort') team.form = { ...readForm(), error: '', focus: '' };
    else if (n === 'configDir') { team.form = { ...readForm(), error: '', focus: '' }; renderTeam(); }
  });
  teamEl().addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (team.pop) { e.preventDefault(); return closePop(); }
      if (team.role) { team.role = null; return renderTeam(); }
      if (team.rule) { team.rule = null; return renderTeam(); }
      if (team.reset) { team.reset = false; return renderTeam(); }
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
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); return togglePop(chip.dataset.role, chip.dataset.id); }
    const r = chip.dataset.role, i = Number(chip.dataset.i), c = chainsOf();
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      const to = e.key === 'ArrowLeft' ? i - 1 : i + 1;
      if (to < 0 || to >= c[r].length) return;
      c[r] = T.move(c[r], i, e.key === 'ArrowLeft' ? i - 1 : i + 2);
      return setRoles(c, { role: r, id: chip.dataset.id, say: label(chip.dataset.id) + ' moved to position ' + (to + 1) + ' of ' + c[r].length + ' in ' + roleName(r) });
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && c[r].length > 1) { e.preventDefault(); c[r].splice(i, 1); setRoles(c, { say: label(chip.dataset.id) + ' removed from ' + roleName(r) }); }
  });
  document.addEventListener('click', e => {
    if (team.pop && !e.target.closest('.pop, .chip[data-id]')) { team.pop = null; renderTeam(); }
    else if (team.menu && !e.target.closest('.menu, [data-menu], [data-more], [data-rmore]')) { team.menu = null; renderTeam(); }
  });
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
    setRoles(c, { say: label(id) + ' moved in ' + roleName(from.role) });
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
      changesHtml(h.files) + costHtml(h.cost) + DC.html('history', h, state) + '</div>' +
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
      case 'user': return '<li class="e-user"><span class="meta">' + (e.mode === 'direct' ? 'Chat' : 'Orchestrate') + (e.preference && e.preference !== 'auto' ? ' · ' + esc(label(e.preference)) : '') + '</span><span class="t">' + esc(e.text) + '</span></li>';
      case 'agent': {
        const same = prev && prev.kind === 'agent' && prev.profile === e.profile;
        return '<li class="e-agent">' + (same ? '' : '<div class="who"><b>' + esc(label(e.profile)) + '</b></div>') + '<div class="body">' + markdown(e.text) + '</div>' + DC.html('agent', e, state) + '</li>';
      }
      case 'plan': return '<li><div class="report plan"><h3>Plan</h3><div class="body">' + markdown(e.text) + '</div><ol>' + e.packages.map(k => '<li>' + esc(k.goal) + '</li>').join('') + '</ol>' + DC.html('plan', e, state) + '</div></li>';
      case 'command': return '<li><details class="cmd" data-id="' + esc(e.id) + '" data-status="' + esc(e.status || 'running') + '"><summary><span class="sd"></span><span class="c">$ ' + escRaw(e.text) + '</span><span class="x">' + (e.exitCode != null ? 'exit ' + e.exitCode : '') + '</span></summary><pre>' + escRaw(e.output || '') + '</pre></details></li>';
      case 'tool': return '<li class="line e-tool">' + ICON.tool + '<span class="t">' + p + esc(e.text) + '</span></li>';
      case 'route': return '<li class="line e-route">' + ICON.arrow + '<span class="t">' + p + esc((e.phase && e.phase !== 'direct' ? phaseName(e.phase, e.index) + ' · ' : '') + e.text) + '</span></li>';
      case 'step': return '<li class="line e-step">' + ICON.check + '<span class="t">' + p + esc(e.text) + '</span></li>';
      case 'warn': return '<li class="line e-warn">' + ICON.warn + '<span class="t">' + p + esc(e.text) + '</span></li>';
      case 'wait': return '<li class="line e-wait">' + ICON.clock + '<span class="t">' + esc(e.text) + '</span></li>';
      case 'error': return '<li class="line e-error">' + ICON.x + '<span class="t">' + p + esc(e.text) + '</span></li>';
      case 'result': case 'blocked': return '<li><div class="report ' + (e.kind === 'blocked' ? 'blocked' : '') + '"><h3>' + (e.kind === 'blocked' ? 'Blocked' : 'Final report') + '</h3><div class="body">' + markdown(e.text) + '</div>' +
        (e.firstLook ? '<div class="look"><strong>Look at first:</strong> ' + esc(e.firstLook) + '</div>' : '') +
        (e.deferred?.length ? '<div class="left"><strong>Left for you</strong><ul>' + e.deferred.map(d => '<li>' + esc(d) + '</li>').join('') + '</ul></div>' : '') + changesHtml(e.files, e) + costHtml(e.cost) + DC.html('report', e, state) + '</div></li>';
      case 'changes': return '<li><div class="report plain">' + changesHtml(e.files, e) + costHtml(e.cost) + DC.html('report', e, state) + '</div></li>';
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
    markGoal(!$('task').hidden);
    if (state) renderEmpty();
  }
  function appendEntry(e) {
    const stick = nearBottom();
    entries.push(e);
    if (entries.length > 300) { entries.splice(0, entries.length - 300); renderLog(); }
    else {
      const log = $('log'), n = log.children.length;
      log.insertAdjacentHTML('beforeend', entryHtml(e, entries[entries.length - 2]));
      if (e.kind === 'user') markGoal(!$('task').hidden);
      if (log.children.length > n) log.lastElementChild.classList.add('new');
    }
    if (state) renderEmpty();
    if (stick) toBottom();
  }

  // ——— input ———
  function updateSend() {
    const v = $('prompt').value.trim() || DC.html('attachments', state).trim();
    $('btn-send').disabled = !v || !state?.cwd || !state?.trusted || state?.running || state?.busyElsewhere;
  }
  function grow() { const t = $('prompt'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, window.innerHeight * 0.4) + 'px'; }
  function send() {
    // Features may attach context (dropped files) that is sent after the typed text.
    const text = [$('prompt').value.trim(), DC.html('attachments', state).trim()].filter(Boolean).join('\n\n');
    if (!text || $('btn-send').disabled) return;
    vscode.postMessage(state.job?.awaitingApproval ? { type: 'revise', text } : { type: 'run', prompt: text, mode: ui.mode, preference: ui.preference });
    $('prompt').value = ''; DC.emit('sent'); grow(); persist(); updateSend();
    const go = $('btn-send'); go.classList.add('go'); setTimeout(() => go.classList.remove('go'), 400);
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
    moreOpen = false;
    if (q.chat) { ui.mode = 'direct'; persist(); render(); } else renderEmpty();
    fillTask(text, true);
  }
  const TABS = ['session', 'usage', 'team', 'history'];
  function moveInd() {
    const t = $('tab-' + ui.tab), ind = $('tab-ind');
    if (!t || !t.offsetWidth) return;
    ind.style.width = t.offsetWidth + 'px'; ind.style.transform = 'translateX(' + t.offsetLeft + 'px)';
    if (!ind.classList.contains('ready')) requestAnimationFrame(() => requestAnimationFrame(() => ind.classList.add('ready')));
  }
  // Header "+": open Usage and bring the add card into view, its first button focused.
  function showAdd() {
    selectTab('usage');
    requestAnimationFrame(() => {
      const card = $('acct-add'); if (!card) return;
      card.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      card.classList.remove('flash'); void card.offsetWidth; card.classList.add('flash');
      card.querySelector('button')?.focus({ preventScroll: true });
    });
  }
  function selectTab(name) {
    const changed = ui.tab !== name;
    ui.tab = name; persist(); moveInd();
    if (changed) { const pn = $('panel-' + name); pn.classList.remove('enter'); void pn.offsetWidth; pn.classList.add('enter'); }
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
    // Feature controls carry data-dc="<action>"; the owning feature script handles them.
    const dcEl = e.target.closest('[data-dc]');
    if (dcEl && DC.emit('action:' + dcEl.dataset.dc, dcEl, e)) return;
    const head = e.target.closest('.pk-head');
    if (head) return togglePkg(head);
    const row = e.target.closest('.pkg.ask');
    if (row) row.classList.toggle('open');
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.install) return vscode.postMessage({ type: 'install', profile: t.dataset.install });
    if (t.dataset.signin) return vscode.postMessage({ type: 'signin', profile: t.dataset.signin });
    if (t.dataset.addacct) { t.disabled = true; setTimeout(() => { t.disabled = false; }, 2000); addMenu = false; return vscode.postMessage({ type: 'addAccount', cli: t.dataset.addacct }); }
    if (t.dataset.addother !== undefined) { addMenu = !addMenu; addCustom = null; renderUsage(); if (addMenu) document.querySelector('.add-menu button:not([disabled])')?.focus({ preventScroll: true }); return; }
    if (t.dataset.addcustom !== undefined) { addMenu = false; addCustom = { label: '', command: '' }; renderUsage(); $('add-form')?.label.focus(); return; }
    if (t.dataset.addcancel !== undefined) { addCustom = null; renderUsage(); document.querySelector('[data-addother]')?.focus(); return; }
    if (t.dataset.rmacct) return vscode.postMessage({ type: 'removeAccount', account: t.dataset.rmacct });
    if (t.id === 'btn-addacct') return showAdd();
    if (t.dataset.open) return vscode.postMessage({ type: 'openChange', path: t.dataset.open, status: t.dataset.status });
    if (t.dataset.all) { const box = t.closest('.changes'); const on = box.classList.toggle('all'); t.textContent = on ? 'Show fewer' : 'Show all ' + box.querySelectorAll('.fl').length; return; }
    if (t.dataset.hopen) return openHistory(t.dataset.hopen);
    if (t.dataset.hback) { hist.open = ''; renderHistory(); $('scroll').scrollTop = 0; return; }
    if (t.dataset.hagain) { const h = histItem(); if (!h) return; if (h.mode === 'direct' || h.mode === 'workflow') { ui.mode = h.mode; persist(); render(); } return fillTask(h.goal, true); }
    if (t.dataset.hcopy) { const h = histItem(); if (!h) return; return navigator.clipboard.writeText(histText(h)).then(() => toast('Copied'), () => toast('Could not copy')); }
    if (t.dataset.more) return setMore(!moreOpen, moreOpen);
    if (t.dataset.dismiss) { ui.dismiss[t.dataset.dismiss] = true; persist(); return renderEmpty(); }
    if (t.dataset.acct && t.classList.contains('seat')) return selectTab('usage');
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
  $('run-chip').addEventListener('click', () => setRun(!runOpen, false));
  // Capture phase: a feature may re-render its chip inside the popover before a bubbling handler could tell where the click began.
  document.addEventListener('click', e => {
    if (runOpen && !e.target.closest('.runwrap')) setRun(false, false);
    if (moreOpen && !e.target.closest('.morepop, .sc.more')) setMore(false, false);
  }, true);
  let nestedOpen = false;
  document.addEventListener('keydown', e => { if (e.key === 'Escape') nestedOpen = !!document.querySelector('.tm-menu, .tk-pop'); }, true);
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (runOpen && !nestedOpen) { e.preventDefault(); setRun(false, true); }
    else if (moreOpen) { e.preventDefault(); setMore(false, true); }
  });
  window.addEventListener('resize', moveInd);
  if (window.ResizeObserver) new ResizeObserver(moveInd).observe($('tabs'));
  $('btn-stop').addEventListener('click', () => vscode.postMessage({ type: 'stop' }));
  $('btn-settings').addEventListener('click', () => vscode.postMessage({ type: 'settings' }));
  $('btn-refresh').addEventListener('click', () => { probing = true; $('btn-refresh').classList.add('spin'); vscode.postMessage({ type: 'refresh' }); });
  $('preference').addEventListener('change', e => { ui.preference = e.target.value; persist(); if (state) renderRun(); });
  $('prompt').addEventListener('input', () => { grow(); updateSend(); persist(); });
  $('accounts').addEventListener('submit', e => { if (e.target.id === 'add-form') { e.preventDefault(); submitCustom(e.target); } });
  $('accounts').addEventListener('keydown', e => {
    if (e.key !== 'Escape' || (!addMenu && !addCustom)) return;
    e.stopPropagation(); addMenu = false; addCustom = null; renderUsage(); document.querySelector('[data-addother]')?.focus();
  });
  $('prompt').addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.altKey && !e.isComposing) { e.preventDefault(); DC.emit('action:q-add'); return; }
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

  DC.api = { post: m => vscode.postMessage(m), updateSend: () => updateSend(), esc, markdown, duration, ago, clock, toast, render, fillTask, selectTab, ui, persist, label,
    get state() { return state; }, get entries() { return entries; } };
  window.addEventListener('message', ({ data: m }) => {
    if (DC.emit('message', m)) return;
    switch (m.type) {
      case 'state': { const first = !state, u = state?.undo?.available + state?.undo?.entryId; state = m.state; render(); if (first && entries.length || u !== state.undo?.available + state.undo?.entryId) renderLog(); } if (probing) { probing = false; $('btn-refresh').classList.remove('spin'); } break;
      case 'running': runProfile = m.profile || ''; if (state) renderSeats(); break;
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
      case 'added': addMenu = false; addCustom = null; if (state) renderUsage(); break;
      case 'prefill': if (m.text?.quick === 'tests') runQuick(QUICK.find(q => q.id === 'tests')); else fillTask(m.text, false); break;
      case 'saved': break;
      case 'models': cats[catKey(m.cli, m.configDir)] = m.catalog || null; if (state) { if (team.form) { team.form = { ...(readForm() || team.form), focus: '' }; renderTeam(); } else if (!teamBusy()) renderTeam(); } break;
    }
  });

  // Countdowns and "updated … ago" stay honest without new data.
  setInterval(() => { if (state) { renderSeats(); renderUsage(); renderTask(); if (ui.tab === 'history') renderHistory(); } }, 30000);

  $('prompt').value = ui.draft; grow();
  selectTab(ui.tab);
  vscode.postMessage({ type: 'ready' });
})();
