'use strict';

const cp = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { findCli, envFor, resolveCli } = require('./profiles');
const { ADAPTERS, parseReset, LIMIT_TEXT, AUTH_TEXT, RETIRED_TEXT } = require('./adapters');

const MAX_ANSWER = 96000;

// Runs one prompt through one profile's CLI and returns a normalized result.
// Never throws: spawn errors, stalls and aborts come back as {ok:false, ...}.
function runCli(profile, prompt, { cwd, session, readOnly, signal, onEvent = () => {}, idleMs = 20 * 60000, binary } = {}) {
  const adapter = ADAPTERS[profile.cli];
  const clean = require('./mcp').redactor(profile.mcpServers);
  const streamId = randomUUID().slice(0, 8);
  const started = Date.now();
  const commands = new Set();
  const out = { touched: false, completed: false, limit: null, answer: '', final: '', errors: '', sessionId: undefined,
    model: '', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: 0, windows: [], tools: 0, denied: [] };
  const emit = (type, fields) => { try { onEvent(type, { profile: profile.id, ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, clean(v)])) }); } catch {} };
  // The live meter: tokens this run has used so far, sent as 'meter' events (at most 4 a second) for the counter.
  // Claude Code reports its context after every turn, so the sum is real; for the others it is estimated the same way
  // the bill grows: the CLI's own system prompt and tools plus the prompt are read on the first turn, then every tool
  // call is another turn that re-reads a context grown by what the tool returned. The exact usage replaces it at the end.
  const meter = { base: 9000 + Math.ceil(String(prompt || '').length / 4), ctx: 0, sum: 0, out: 0, real: false, lastN: 0, at: 0, timer: null };
  const meterSend = () => { meter.at = Date.now(); meter.timer = null; emit('meter', { tokens: Math.round(meter.sum + meter.out), real: meter.real }); };
  const meterTick = () => { if (Date.now() - meter.at >= 250) meterSend(); else if (!meter.timer) meter.timer = setTimeout(meterSend, 250); };
  const meterTurn = () => { if (meter.real) return; meter.ctx = (meter.ctx || meter.base) + 900; meter.sum += meter.ctx; meterTick(); };
  meter.sum = meter.base; meter.ctx = meter.base;
  let pending = '';
  const flushDelta = () => { if (pending.trim()) emit('message', { text: pending }); pending = ''; };
  const r = {
    session: id => { out.sessionId = String(id); },
    model: m => { out.model = String(m); },
    text: t => { if (typeof t !== 'string' || !t) return; meter.out += t.length / 4; meterTick(); flushDelta(); out.answer = (out.answer + t + '\n').slice(-MAX_ANSWER); emit('message', { text: t }); },
    delta: t => { meter.out += String(t).length / 4; meterTick(); out.answer = (out.answer + t).slice(-MAX_ANSWER); pending += t; if (/\n\s*$/.test(pending) || pending.length > 400) flushDelta(); },
    final: t => { out.final = String(t).slice(-MAX_ANSWER); },
    tool: (name, detail) => { out.tools++; meterTurn(); emit('tool', { name: String(name || 'Tool'), detail: String(detail || '').slice(0, 200) }); },
    touch: () => { out.touched = true; },
    command: (id, text) => {
      if (!id || commands.has(id)) return;
      commands.add(id); meterTurn();
      emit('command', { id: streamId + ':' + id, command: String(text || '').slice(0, 4000), status: 'running' });
    },
    commandEnd: (id, output, exitCode, failed) => {
      if (!commands.has(id)) return;
      emit('command-update', { id: streamId + ':' + id, output: String(output || '').slice(-16000), exitCode, status: failed ? 'failed' : 'done' });
    },
    usage: u => { for (const k of Object.keys(out.usage)) out.usage[k] += u[k] || 0; },
    context: n => {
      if (!(n > 0)) return;
      out.contextTokens = n;
      if (!meter.real) { meter.real = true; meter.sum = 0; } // the first real figure replaces the estimate
      if (n !== meter.lastN) { meter.lastN = n; meter.sum += n; meterTick(); } // one figure per turn (its blocks repeat it)
    },
    window: w => { out.windows.push(w); },
    limit: (resetsAt, type) => { out.limit = { resetsAt: resetsAt || null, type: type || null }; },
    complete: () => { out.completed = true; },
    // Tool calls the CLI refused because they needed approval: [{ tool, command }].
    denied: list => { for (const d of list || []) if (d && !out.denied.some(x => x.tool === d.tool && x.command === d.command)) out.denied.push({ tool: String(d.tool || ''), command: String(d.command || '').slice(0, 2000) }); },
    error: text => { out.errors = (out.errors + String(text) + '\n').slice(-8000); }
  };

  if (!binary && !findCli(profile.command)) return Promise.resolve(finish({ missing: true, error: (profile.command || profile.cli) + ' is not installed or not on PATH.' }));
  // A wrong binary behaves like a missing one: the step moves on instead of failing in confusing ways.
  // The same resolution as the usage probe: the first binary on PATH that really is this CLI.
  const gate = binary ? Promise.resolve({ ok: true, bin: binary }) : resolveCli(profile.command, profile.cli, envFor(profile));
  return gate.then(fit => fit.ok ? start(fit.bin)
    : fit.timedOut ? finish({ error: fit.bin + ' did not answer in time.' })
    : finish({ missing: true, incompatible: !fit.missing, error: fit.bin + ' is not the official ' + profile.cli + ' CLI.' }));

  function start(bin) { return new Promise(resolve => {
    const detached = process.platform !== 'win32';
    let child;
    try {
      child = cp.spawn(bin, adapter.args(profile, { session, readOnly, prompt }), { cwd, detached, stdio: 'pipe', env: envFor(profile) });
    } catch (err) {
      resolve(finish({ missing: err.code === 'ENOENT', error: err.message }));
      return;
    }
    let killTimer, idleTimer, stalled = false, spawnError = null;
    const kill = sig => { try { if (detached && child.pid) process.kill(-child.pid, sig); else child.kill(sig); } catch {} };
    const abort = () => { kill('SIGTERM'); clearTimeout(killTimer); killTimer = setTimeout(() => kill('SIGKILL'), 2000); };
    const touchIdle = () => {
      clearTimeout(idleTimer);
      if (idleMs > 0) idleTimer = setTimeout(() => { stalled = true; abort(); }, idleMs);
    };
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    touchIdle();
    child.stdin.on('error', () => {});
    child.stdin.end(adapter.stdinPrompt === false ? '' : prompt);
    let buffer = '', oversized = false;
    const line = s => {
      if (!s.trim()) return;
      let e;
      try { e = JSON.parse(s); } catch { return; } // Non-protocol diagnostics are ignored.
      try { adapter.handle(e, r); } catch (err) { r.error('Could not read an event: ' + err.message); }
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      touchIdle();
      if (adapter.plain) { out.answer = (out.answer + chunk).slice(-MAX_ANSWER); emit('message', { text: chunk }); return; }
      for (const part of chunk.match(/[^\n]*\n|[^\n]+$/g) || []) {
        if (!oversized) buffer += part;
        if (buffer.length > 8 * 1024 * 1024) { buffer = ''; oversized = true; }
        if (part.endsWith('\n')) { if (!oversized) line(buffer); oversized = false; buffer = ''; }
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { touchIdle(); out.errors = (out.errors + chunk).slice(-8000); });
    child.on('error', err => { spawnError = err; out.errors += err.message; });
    child.on('close', code => {
      signal?.removeEventListener('abort', abort);
      clearTimeout(killTimer); clearTimeout(idleTimer); clearTimeout(meter.timer);
      if (buffer && !oversized) line(buffer);
      flushDelta();
      if (adapter.plain) out.completed = code === 0 && !!out.answer.trim();
      resolve(finish({ code, stalled, missing: spawnError?.code === 'ENOENT' }));
    });
  }); }

  function finish({ code = null, stalled = false, missing = false, incompatible = false, error = '' }) {
    const aborted = !!signal?.aborted && !stalled;
    const ok = !missing && code === 0 && out.completed && !aborted && !stalled;
    const errText = clean(error || out.errors).trim();
    let limit = null;
    if (!ok && !aborted) {
      if (out.limit) limit = { resetsAt: out.limit.resetsAt || parseReset(errText), type: out.limit.type };
      else if (LIMIT_TEXT.test(errText)) limit = { resetsAt: parseReset(errText), type: null };
    }
    const answer = clean(out.final || out.answer).trim();
    return {
      ok, aborted, stalled, missing, incompatible, limit,
      retired: !ok && !limit && RETIRED_TEXT.test(errText),
      authError: !ok && !limit && (AUTH_TEXT.test(errText) || RETIRED_TEXT.test(errText)),
      touched: out.touched || (adapter.plain && adapter.edits !== false && !readOnly),
      answer, sessionId: out.sessionId, model: out.model,
      error: stalled ? 'No output for ' + Math.round(idleMs / 60000) + ' minutes; stopped the process.' : errText.slice(-1200),
      commands: commands.size, tools: out.tools, usage: out.usage, contextTokens: out.contextTokens,
      windows: out.windows, denied: out.denied, durationMs: Date.now() - started, exitCode: code
    };
  }
}

module.exports = { runCli };
