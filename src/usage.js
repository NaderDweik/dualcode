'use strict';

// Account usage: the real plan windows (5-hour session, weekly, per-model weekly) for each subscription.
// These are account-wide numbers, identical in every workspace. Workspace activity lives in stats.js.
// DualCode never reads credential files: it asks each CLI, which uses its own sign-in.

const cp = require('node:child_process');
const { findCli, envFor, resolveCli, CLI_INFO } = require('./profiles');

const CLAUDE_WINDOWS = {
  five_hour: { label: 'Current session', span: '5 hours', appliesTo: 'all', order: 0 },
  seven_day: { label: 'Weekly · All models', span: '7 days', appliesTo: 'all', order: 1 },
  seven_day_opus: { label: 'Weekly · Opus only', span: '7 days', appliesTo: 'opus', order: 2 },
  seven_day_sonnet: { label: 'Weekly · Sonnet only', span: '7 days', appliesTo: 'sonnet', order: 3 },
  seven_day_oauth_apps: { label: 'Weekly · Apps', span: '7 days', appliesTo: 'none', order: 4 },
  extra_usage: { label: 'Extra usage', span: 'monthly', appliesTo: 'none', order: 5 },
  overage: { label: 'Extra usage', span: 'monthly', appliesTo: 'none', order: 5 }
};

function iso(value) {
  if (value == null || value === '') return null;
  const ms = typeof value === 'number' ? (value < 1e12 ? value * 1000 : value) : Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function win(id, meta, usedPercent, resetsAt, observedAt) {
  const pct = Number(usedPercent);
  if (!Number.isFinite(pct) || pct < 0) return null;
  return { id, label: meta.label, span: meta.span || '', appliesTo: meta.appliesTo || 'all', order: meta.order ?? 9,
    usedPercent: Math.min(100, Math.round(pct * 10) / 10), resetsAt: iso(resetsAt), observedAt };
}

// Response of Claude Code's get_usage control request. Utilization here is already a percentage.
function claudeWindows(result, observedAt = new Date().toISOString()) {
  const limits = result?.rate_limits_available === false ? null : (result?.rate_limits || result?.rateLimits);
  const out = [];
  for (const [id, info] of Object.entries(limits || {})) {
    if (!info || typeof info !== 'object') continue;
    if ((id === 'extra_usage' || id === 'overage') && info.is_enabled === false) continue;
    const meta = CLAUDE_WINDOWS[id] || (/^seven_day_/.test(id) ? { label: 'Weekly · ' + id.slice(9).replaceAll('_', ' '), span: '7 days', appliesTo: id.slice(10), order: 6 } : null);
    if (!meta) continue;
    const pct = info.utilization_precise ?? info.utilization ?? info.used_percentage ?? info.usedPercent;
    const w = win(id, meta, pct, info.resets_at ?? info.resetsAt, observedAt);
    if (w) out.push(w);
  }
  return out.sort((a, b) => a.order - b.order);
}

// Codex app-server account/rateLimits/read. usedPercent is a percentage, resetsAt epoch seconds.
function codexWindows(result, observedAt = new Date().toISOString()) {
  const buckets = result?.rateLimitsByLimitId && Object.keys(result.rateLimitsByLimitId).length
    ? result.rateLimitsByLimitId : { codex: result?.rateLimits };
  const out = [];
  for (const [limitId, snap] of Object.entries(buckets)) {
    if (!snap) continue;
    const prefix = limitId === 'codex' ? '' : (snap.limitName || limitId) + ' · ';
    for (const slot of ['primary', 'secondary']) {
      const item = snap[slot];
      if (!item) continue;
      const mins = item.windowDurationMins;
      const label = mins === 300 ? 'Current session' : mins === 10080 ? 'Weekly · All models'
        : Number.isFinite(mins) && mins > 0 ? (mins % 1440 === 0 ? mins / 1440 + '-day' : mins % 60 === 0 ? mins / 60 + '-hour' : mins + '-minute') + ' limit'
        : slot === 'primary' ? 'Primary limit' : 'Secondary limit';
      const span = mins === 300 ? '5 hours' : mins === 10080 ? '7 days' : '';
      const w = win(limitId + ':' + slot, { label: prefix + label, span, appliesTo: limitId === 'codex' ? 'all' : (snap.normalModelSlug || limitId), order: slot === 'primary' ? 0 : 1 },
        item.usedPercent, item.resetsAt, observedAt);
      if (w) out.push(w);
    }
  }
  return out.sort((a, b) => a.order - b.order);
}

function planName(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const v = raw.toLowerCase();
  const names = { max: 'Max', pro: 'Pro', plus: 'Plus', team: 'Team', enterprise: 'Enterprise', business: 'Business', free: 'Free', edu: 'Edu' };
  for (const [k, n] of Object.entries(names)) if (v.includes(k)) return n;
  return raw.length < 24 ? raw : '';
}

// Merge newly observed windows into an account snapshot. Each window keeps its own observation time.
function merge(snapshot, windows, patch = {}) {
  const base = snapshot || { windows: [] };
  const byId = new Map((base.windows || []).map(w => [w.id, w]));
  for (const w of windows) {
    const old = byId.get(w.id);
    if (!old || !old.observedAt || !w.observedAt || w.observedAt >= old.observedAt) byId.set(w.id, { ...old, ...w, resetsAt: w.resetsAt || old?.resetsAt || null });
  }
  const list = [...byId.values()].sort((a, b) => a.order - b.order);
  const observedAt = list.reduce((m, w) => (w.observedAt && (!m || w.observedAt > m) ? w.observedAt : m), base.observedAt || null);
  return { ...base, ...patch, windows: list, observedAt };
}

// Windows Claude Code streams during a run: utilization is a fraction there; runner already scaled it.
function streamWindows(cli, events, observedAt = new Date().toISOString()) {
  if (cli !== 'claude') return [];
  return events.map(e => {
    const meta = CLAUDE_WINDOWS[e.id] || { label: e.id, appliesTo: 'all', order: 9 };
    return win(e.id, meta, e.usedPercent, e.resetsAt, observedAt);
  }).filter(Boolean);
}

// A window whose reset time has passed no longer limits anything until it is read again.
function liveWindows(snapshot, now = Date.now()) {
  return (snapshot?.windows || []).map(w => {
    const reset = w.resetsAt ? Date.parse(w.resetsAt) : 0;
    return reset && reset <= now ? { ...w, usedPercent: 0, expired: true } : w;
  });
}

function headroomFor(snapshot, fam, now = Date.now()) {
  const windows = liveWindows(snapshot, now).filter(w => w.appliesTo === 'all' || w.appliesTo === fam);
  if (!windows.length) return { used: null, binding: null };
  const binding = windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
  return { used: binding.usedPercent, binding };
}

// ——— Probes (talk to the CLIs; never send a user prompt) ———

function protocol(bin, args, env, start, receive, timeoutMs = 20000) {
  return new Promise(resolve => {
    let child;
    try { child = cp.spawn(bin, args, { stdio: ['pipe', 'pipe', 'ignore'], env }); } catch { resolve(null); return; }
    const timer = setTimeout(() => finish(null), timeoutMs);
    let done = false, buffer = '';
    function finish(value) {
      if (done) return;
      done = true; clearTimeout(timer);
      try { child.stdin.end(); child.kill(); } catch {}
      resolve(value);
    }
    const send = m => { if (!done) child.stdin.write(JSON.stringify(m) + '\n'); };
    child.on('error', () => finish(null));
    child.stdin.on('error', () => finish(null));
    child.on('close', () => finish(null));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 1 << 20) return finish(null);
      let end;
      while (!done && (end = buffer.indexOf('\n')) >= 0) {
        const lineText = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        let ev; try { ev = JSON.parse(lineText); } catch { continue; }
        if (ev) receive(ev, send, finish);
      }
    });
    send(start);
  });
}

function execText(bin, args, env, timeout = 8000) {
  return new Promise(resolve => cp.execFile(bin, args, { timeout, maxBuffer: 1 << 16, env }, (err, stdout, stderr) =>
    resolve({ err, text: String(stdout || '') + String(stderr || '') })));
}

async function claudeAuth(bin, env) {
  const { err, text } = await execText(bin, ['auth', 'status', '--json'], env);
  if (err?.code === 'ENOENT') return { installed: false, connected: false, detail: 'Not installed' };
  try {
    const info = JSON.parse(text.slice(text.indexOf('{')));
    return { installed: true, connected: !!info.loggedIn,
      plan: planName(info.subscriptionType || info.subscription_type || info.plan || ''),
      detail: info.loggedIn ? (info.authMethod === 'claude.ai' || /oauth|claude/i.test(info.authMethod || '') ? 'Subscription' : String(info.authMethod || 'Signed in')) : 'Sign in required' };
  } catch { return { installed: true, connected: null, detail: 'Sign-in status unavailable' }; }
}

async function codexAuth(bin, env) {
  const { err, text } = await execText(bin, ['login', 'status'], env);
  if (err?.code === 'ENOENT') return { installed: false, connected: false, detail: 'Not installed' };
  if (/logged in/i.test(text) && !/not logged in/i.test(text)) return { installed: true, connected: true, detail: /chatgpt/i.test(text) ? 'Subscription' : 'API key' };
  return { installed: true, connected: err ? false : null, detail: err ? 'Sign in required' : 'Sign-in status unavailable' };
}

async function readClaudeUsage(bin, env) {
  const result = await protocol(bin, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--safe-mode', '--no-session-persistence'], env,
  { type: 'control_request', request_id: 'dualcode-usage', request: { subtype: 'get_usage', skip_behaviors: true } },
  (ev, send, finish) => {
    const res = ev.response;
    if (ev.type === 'control_response' && res?.request_id === 'dualcode-usage') finish(res.subtype === 'success' ? res.response : { error: res.error || 'refused' });
  });
  if (!result) return { windows: [], detail: 'Claude Code did not answer the usage request.' };
  if (result.error) return { windows: [], detail: 'Claude Code refused the usage request: ' + String(result.error).slice(0, 120) };
  const windows = claudeWindows(result);
  return { windows, detail: windows.length ? '' : result.rate_limits_available === false ? 'This sign-in has no plan limits to report.' : 'Claude Code returned no plan limits.' };
}

async function readCodexUsage(bin, env) {
  const result = await protocol(bin, ['app-server'], env,
    { id: 0, method: 'initialize', params: { clientInfo: { name: 'dualcode', title: 'DualCode', version: '0.4.0' }, capabilities: null } },
    (ev, send, finish) => {
      if (ev.id === 0) {
        if (ev.error) return finish(null);
        send({ method: 'initialized' });
        send({ id: 1, method: 'account/rateLimits/read' });
      } else if (ev.id === 1) finish(ev.result || null);
    });
  if (!result) return { windows: [], detail: 'Codex did not answer the rate-limit request.' };
  const windows = codexWindows(result);
  const plan = planName(result.rateLimits?.planType || result.rateLimitsByLimitId?.codex?.planType || '');
  return { windows, plan, detail: windows.length ? '' : 'Codex returned no plan limits.' };
}

// One probe per account, using the first profile that belongs to it.
async function probeAccount(profile) {
  let bin = findCli(profile.command);
  const env = envFor(profile);
  const base = { account: profile.account, cli: profile.cli, checkedAt: new Date().toISOString(), timedOut: false };
  if (CLI_INFO[profile.cli]?.local) return { ...base, installed: !!bin, compatible: true, connected: bin ? true : false, detail: bin ? 'Local · no plan limits' : 'Not installed', windows: [] };
  if (profile.cli === 'stdio') return { ...base, installed: !!bin, connected: bin ? null : false, detail: bin ? 'Custom command' : 'Not installed', windows: [] };
  if (!bin) return { ...base, installed: false, connected: false, detail: 'Not installed', windows: [] };
  const fit = await resolveCli(profile.command, profile.cli, env);
  if (fit.missing) return { ...base, installed: false, connected: false, detail: 'Not installed', windows: [] };
  if (fit.timedOut) return { ...base, installed: true, timedOut: true, connected: null, detail: 'Didn\'t answer in time', windows: [],
    usageDetail: fit.bin + ' did not answer in time. Press Refresh to try again.' };
  if (!fit.ok) return { ...base, installed: true, compatible: false, connected: false, detail: 'Not compatible', windows: [],
    usageDetail: 'Found ' + fit.bin + ', but it is not ' + CLI_INFO[profile.cli].label + '. Install the official CLI, or point the profile\'s "command" at it.' };
  bin = fit.bin;
  if (profile.cli !== 'claude' && profile.cli !== 'codex') return { ...base, installed: true, compatible: true, connected: null, detail: 'Ready · ' + CLI_INFO[profile.cli].label + ' shows no usage numbers', windows: [] };
  const auth = await (profile.cli === 'claude' ? claudeAuth : codexAuth)(bin, env);
  if (!auth.connected) return { ...base, ...auth, windows: [] };
  let usage = { windows: [], detail: '' };
  try { usage = await (profile.cli === 'claude' ? readClaudeUsage : readCodexUsage)(bin, env); } catch {}
  return { ...base, ...auth, compatible: true, plan: usage.plan || auth.plan || '', windows: usage.windows, usageDetail: usage.detail, source: usage.windows.length ? 'probe' : '' };
}

module.exports = { CLAUDE_WINDOWS, claudeWindows, codexWindows, streamWindows, merge, liveWindows, headroomFor, planName, probeAccount, iso };
