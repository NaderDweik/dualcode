'use strict';
// /mcp: the MCP servers DualCode gives its Claude Code and Codex builders (dualcode.mcpServers), like Claude Code's /mcp.
// Each server is checked live (started, initialized, tools listed), can be added from a list of well-known servers or
// from any command, limited to some roles, checked again or removed. Saved in ~/.dualcode/settings.json.
const cp = require('node:child_process');
const { valid } = require('../mcp');

const ROLES = ['lead', 'supervisor', 'worker', 'reviewer'];
const ROLE_NOTE = { lead: 'plans and the final pass', supervisor: 'checks packages', worker: 'builds packages', reviewer: 'reviews changes' };
// Well-known local servers. {cwd} becomes the project folder.
const POPULAR = [
  { name: 'playwright', command: 'npx', args: ['-y', '@playwright/mcp@latest'], does: 'Drive a real browser: open pages, click, fill forms, take screenshots' },
  { name: 'chrome-devtools', command: 'npx', args: ['-y', 'chrome-devtools-mcp@latest'], does: 'Inspect pages in Chrome: console, network, performance traces' },
  { name: 'context7', command: 'npx', args: ['-y', '@upstash/context7-mcp@latest'], does: 'Current docs and examples for libraries and frameworks' },
  { name: 'filesystem', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '{cwd}'], does: 'Read, write and search files in this folder' },
  { name: 'memory', command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'], does: 'A knowledge graph the agents keep between tasks' },
  { name: 'sequential-thinking', command: 'npx', args: ['-y', '@modelcontextprotocol/server-sequential-thinking'], does: 'Step-by-step thinking for hard problems' },
  { name: 'fetch', command: 'uvx', args: ['mcp-server-fetch'], does: 'Fetch web pages as markdown (needs uv)' }
];

const interactive = ctx => !!ctx.pick || (!!ctx.stdin?.isTTY && typeof ctx.stdin.setRawMode === 'function');
const ask = (ctx, opts) => (ctx.pick || require('./picker').pick)({ stdin: ctx.stdin, stdout: ctx.stdout, c: ctx.c, ...opts });
// One line of text, or null on Esc.
async function text(ctx, { title, placeholder = '', hint = '' }) {
  if (ctx.input) return ctx.input({ title, placeholder });
  const c = ctx.c;
  ctx.print(['', '  ' + c.bold(title) + (hint ? c.gray('  ' + hint) : '')]);
  const r = await require('./editor').prompt({ stdin: ctx.stdin, stdout: ctx.stdout, c, history: [], suggest: () => [], escCancels: true,
    decorate: () => ({ prompt: '❯ ', placeholder, accent: 'accent', status: [c.gray('  ⏎ save · esc cancel'), c.gray('  esc cancel')] }) });
  return r.submit !== undefined ? r.submit.trim() : null;
}

// Splits a command line into words, keeping quoted parts whole: npx -y "@scope/pkg" "/my dir" → 4 words.
function words(line) {
  const out = [];
  String(line || '').replace(/"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g, (_, d, s, w) => { out.push(d !== undefined ? d.replace(/\\(.)/g, '$1') : s !== undefined ? s : w); return ''; });
  return out;
}

// Starts a server and asks for its tools over stdio (MCP initialize, then tools/list). Never throws.
function probe(server, { cwd, timeout = 45000, spawn = cp.spawn } = {}) {
  return new Promise(resolve => {
    let child, done = false, buf = '', err = '';
    const end = result => {
      if (done) return;
      done = true; clearTimeout(timer);
      try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child?.kill('SIGTERM'); } catch {} }
      resolve(result);
    };
    const timer = setTimeout(() => end({ ok: false, error: 'No answer in ' + Math.round(timeout / 1000) + 's' + (err.trim() ? ': ' + last(err) : '') }), timeout);
    try {
      child = spawn(server.command, server.args || [], { cwd, env: { ...process.env, ...(server.env || {}) }, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    } catch (e) { return end({ ok: false, error: e.message }); }
    const send = msg => { try { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n'); } catch {} };
    child.on('error', e => end({ ok: false, error: e.code === 'ENOENT' ? '`' + server.command + '` is not installed or not on PATH' : e.message }));
    child.on('exit', code => end({ ok: false, error: 'Stopped (exit ' + code + ')' + (err.trim() ? ': ' + last(err) : '') }));
    child.stderr.on('data', d => { err = (err + d).slice(-4000); });
    child.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.id === 1) {
          if (m.error) return end({ ok: false, error: m.error.message || 'initialize failed' });
          send({ method: 'notifications/initialized' });
          send({ id: 2, method: 'tools/list', params: {} });
          child.info = m.result?.serverInfo || {};
        } else if (m.id === 2) {
          return end(m.error ? { ok: false, error: m.error.message || 'tools/list failed' } : { ok: true, tools: (m.result?.tools || []).map(t => t.name), info: child.info });
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'dualcode', version: require('../../package.json').version } } });
  });
}
const last = s => String(s).trim().split('\n').filter(Boolean).pop()?.slice(0, 200) || '';

const servers = ctx => ({ ...(ctx.conf.get('mcpServers') || {}) });
// Claude Code asks before an MCP tool runs, and headless builders cannot answer: a server added here is allowed with
// its server rule (mcp__<name>), which covers all its tools, and the rule goes when the server goes.
const save = (ctx, list) => {
  const rules = (ctx.conf.get('claudeAllowedTools') || []).filter(r => typeof r === 'string');
  const mcp = r => /^mcp__[\w-]+$/.test(r);
  const want = Object.keys(list).map(n => 'mcp__' + n);
  const next = [...rules.filter(r => !mcp(r) || want.includes(r) || !(r.slice(5) in servers(ctx))), ...want.filter(r => !rules.includes(r))];
  ctx.save({ mcpServers: list, ...(next.join('\n') !== rules.join('\n') ? { claudeAllowedTools: next } : {}) });
  ctx.reload();
};
const status = new Map(); // command line → last check, for this session
const keyOf = s => JSON.stringify([s.command, s.args || [], s.env || {}]);
const said = (r, c) => (!r ? c.gray('not checked') : r.ok ? c.green('✓ ' + r.tools.length + ' tool' + (r.tools.length === 1 ? '' : 's')) : c.red('✖ ' + r.error));
const cmdline = s => [s.command, ...(s.args || [])].map(w => (/\s/.test(w) ? JSON.stringify(w) : w)).join(' ');

async function check(ctx, list, names = Object.keys(list)) {
  const todo = names.filter(n => valid(n, list[n]));
  if (!todo.length) return;
  ctx.print([ctx.c.gray('  Checking ' + (todo.length === 1 ? todo[0] : todo.length + ' servers') + '… (the first start can download the server)')]);
  await Promise.all(todo.map(async n => status.set(keyOf(list[n]), await (ctx.probe || probe)(list[n], { cwd: ctx.cwd }))));
}
function report(ctx, name, s) {
  const c = ctx.c, r = status.get(keyOf(s)), W = (ctx.cols?.() || 100) - 6;
  if (!r) return;
  ctx.print([r.ok ? c.green('  ✓ ') + c.bold(name) + c.gray(' works · ' + r.tools.length + ' tools') : c.red('  ✖ ') + c.bold(name) + c.gray(' · ') + r.error,
    ...(r.ok && r.tools.length ? require('./tui').wrap(r.tools.join(', '), W, '    ', '    ').map(l => c.gray(l)) : []), '']);
}

async function add(ctx, name, server) {
  const c = ctx.c, list = servers(ctx);
  if (!valid(name, server)) { ctx.print([c.red('  ✖ ') + 'That command cannot be used. Use a program name (npx, uvx, node…) or a full path, then its arguments.']); return false; }
  list[name] = server;
  save(ctx, list);
  await check(ctx, list, [name]);
  report(ctx, name, server);
  ctx.print([c.gray('  Builders get it from the next task on · roles: ' + server.roles.join(', ') + ' · /mcp to change')]);
  return true;
}

async function roles(ctx, name) {
  for (;;) {
    const list = servers(ctx), s = list[name];
    if (!s) return;
    const rows = ROLES.map(r => ({ label: r, current: s.roles.includes(r), note: (s.roles.includes(r) ? 'uses it · ' : '') + ROLE_NOTE[r] + ' · ⏎ to switch', value: r }));
    rows.push({ label: 'Done', note: s.roles.length ? 'Used by ' + s.roles.join(', ') : 'No role uses it yet', value: null });
    const got = await ask(ctx, { title: 'Who uses ' + name + '?', rows, verbs: { enter: 'switch' }, start: rows.length - 1 });
    if (!got?.row.value) return;
    const r = got.row.value;
    s.roles = s.roles.includes(r) ? s.roles.filter(x => x !== r) : ROLES.filter(x => x === r || s.roles.includes(x));
    save(ctx, list);
  }
}

async function manage(ctx, name) {
  const c = ctx.c;
  for (;;) {
    const s = servers(ctx)[name];
    if (!s) return;
    const r = status.get(keyOf(s));
    const got = await ask(ctx, { title: name + ' · ' + cmdline(s), rows: [
      { label: 'Check again', note: said(r, c) + c.gray(' · starts it and lists its tools'), value: 'check' },
      ...(r?.ok ? [{ label: 'Tools', note: r.tools.slice(0, 8).join(', ') + (r.tools.length > 8 ? ' …' : ''), value: 'tools' }] : []),
      { label: 'Roles', note: s.roles.join(', ') || 'none', value: 'roles' },
      { label: 'Remove', note: 'Builders stop getting it', value: 'remove', tone: 'red' }], verbs: { enter: 'choose' } });
    const v = got?.row.value;
    if (!v) return;
    if (v === 'check') { status.delete(keyOf(s)); await check(ctx, { [name]: s }); report(ctx, name, s); }
    if (v === 'tools') report(ctx, name, s);
    if (v === 'roles') await roles(ctx, name);
    if (v === 'remove') { const list = servers(ctx); delete list[name]; save(ctx, list); ctx.print([c.green('  ✓ ') + 'Removed ' + name]); return; }
  }
}

async function custom(ctx) {
  const c = ctx.c;
  const line = await text(ctx, { title: 'Server command', placeholder: 'npx -y @modelcontextprotocol/server-everything', hint: 'the program and its arguments; it must speak MCP over stdio' });
  if (!line) return;
  const [command, ...args] = words(line);
  const guess = (args.find(a => /^@?[\w.-]+\/[\w.-]+|^[\w-]+mcp|mcp[\w-]*$/i.test(a)) || command).replace(/@[\w.^~-]*$/, '').split('/').pop().replace(/^(server-|mcp-server-|mcp-)/, '').replace(/[^\w-]/g, '-').slice(0, 40) || 'server';
  const name = (await text(ctx, { title: 'Name', placeholder: guess, hint: 'letters, numbers, - and _ · ⏎ keeps ' + guess })) ?? null;
  if (name === null) return;
  const id = name || guess;
  if (!/^[\w-]+$/.test(id)) { ctx.print([c.red('  ✖ ') + 'A name uses letters, numbers, - and _ only.']); return; }
  if (servers(ctx)[id] && !(await require('./commands').sure?.(ctx, 'Replace ' + id + '?', 'Replace it', 'A server with this name exists'))) return;
  await add(ctx, id, { command, args, roles: [...ROLES] });
}

async function command(ctx, arg) {
  const c = ctx.c;
  if (!interactive(ctx)) {
    const list = servers(ctx);
    ctx.print(['', '  ' + c.bold('MCP servers for builders'), ...(Object.keys(list).length ? Object.entries(list).map(([n, s]) => '    ' + n + c.gray('  ' + (valid(n, s) ? cmdline(s) + ' · ' + s.roles.join(', ') : 'not usable: check its command'))) : [c.gray('    None. /mcp in a terminal adds one.')]), '']);
    return;
  }
  const first = servers(ctx);
  if (Object.keys(first).some(n => valid(n, first[n]) && !status.has(keyOf(first[n])))) await check(ctx, first, Object.keys(first).filter(n => valid(n, first[n]) && !status.has(keyOf(first[n]))));
  for (;;) {
    const list = servers(ctx);
    const rows = Object.entries(list).map(([n, s]) => {
      const ok = valid(n, s), r = ok ? status.get(keyOf(s)) : { ok: false, error: 'not usable: check its command' };
      return { group: 'Servers', label: n, tone: r ? (r.ok ? 'green' : 'red') : undefined, note: said(r, c) + c.gray(' · ' + (s.roles || []).join(', ') + ' · ' + cmdline(s)), value: { name: n } };
    });
    const have = new Set(Object.keys(list));
    const popular = POPULAR.filter(p => !have.has(p.name));
    if (popular.length) rows.push({ group: 'Add', label: 'Popular servers', note: popular.map(p => p.name).join(', '), value: { popular: true }, tone: 'accent' });
    rows.push({ group: 'Add', label: 'Your own command', note: 'Any MCP server that runs on this computer (stdio)', value: { custom: true } });
    const got = await ask(ctx, { title: 'MCP servers', rows, verbs: { enter: 'choose' }, labelMax: 26,
      hint: 'Tools for Claude Code and Codex builders, chosen per role. Claude Code builders also keep the servers you added with `claude mcp add`.' });
    const v = got?.row.value;
    if (!v) return;
    if (v.name) await manage(ctx, v.name);
    if (v.custom) await custom(ctx);
    if (v.popular) {
      const p = await ask(ctx, { title: 'Add a server', rows: popular.map(p => ({ label: p.name, note: p.does + c.gray(' · ' + cmdline(p)), value: p })), verbs: { enter: 'add' }, labelMax: 22 });
      if (p?.row.value) { const s = p.row.value; await add(ctx, s.name, { command: s.command, args: s.args.map(a => (a === '{cwd}' ? ctx.cwd : a)), roles: [...ROLES] }); }
    }
  }
}

module.exports = { command, probe, words, POPULAR, ROLES };
