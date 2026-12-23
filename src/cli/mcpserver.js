'use strict';
// `dualcode mcp`: DualCode as an MCP server (stdio, newline-delimited JSON-RPC 2.0). Any MCP client (Claude Desktop,
// Cursor, Zed, another agent) can hand DualCode a task or a question and get the report back. Each call runs the
// normal CLI in the folder it names, so plans, limits, reviews and the run log are exactly what the terminal shows.
const path = require('node:path');
const cp = require('node:child_process');
const VERSION = require('../../package.json').version;
const BIN = path.join(__dirname, '..', '..', 'bin', 'dualcode.js');

const TOOLS = [
  { name: 'dualcode_run', description: 'Give DualCode a coding task or a question about a project. Small asks are answered directly; bigger tasks are planned, built and reviewed by the team of coding CLIs the user connected. Returns the report: what changed, checks, review.',
    inputSchema: { type: 'object', properties: { prompt: { type: 'string', description: 'The task or question, as you would type it in the terminal.' }, folder: { type: 'string', description: 'Absolute path of the project. Defaults to the folder the server started in.' }, team: { type: 'boolean', description: 'Always plan, build and review as a team.' } }, required: ['prompt'] } },
  { name: 'dualcode_status', description: 'Which coding CLIs and plans DualCode can use right now, and how much of each plan is left.',
    inputSchema: { type: 'object', properties: { folder: { type: 'string' } } } }
];

function summarize(entries) {
  const last = [...entries].reverse().find(e => e.kind === 'result' || e.kind === 'blocked' || e.kind === 'answer');
  const out = [];
  if (last?.text) out.push(last.text.trim());
  if (last?.files?.length) out.push('', 'Files changed:', ...last.files.slice(0, 50).map(f => '- ' + f.path + (f.added || f.removed ? ` (+${f.added || 0} −${f.removed || 0})` : '')));
  if (last?.report?.confidence?.text) out.push('', 'Confidence: ' + last.report.confidence.text);
  const errs = entries.filter(e => e.kind === 'error').slice(-2).map(e => e.text);
  if (!out.length) out.push(errs.length ? errs.join('\n') : 'DualCode finished without a report.');
  return { text: out.join('\n'), failed: !last || last.kind === 'blocked' };
}

function runCli(args, cwd, signal) {
  return new Promise(resolve => {
    const child = cp.spawn(process.execPath, [BIN, ...args], { cwd, env: { ...process.env, NO_COLOR: '1', DUALCODE_MCP: '1' }, stdio: ['ignore', 'pipe', 'pipe'], signal });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; if (out.length > 4e6) out = out.slice(-2e6); });
    child.stderr.on('data', d => { err = (err + d).slice(-4000); });
    child.on('error', e => resolve({ code: 1, out, err: err + e.message }));
    child.on('close', code => resolve({ code, out, err }));
  });
}

async function call(name, args, root) {
  const folder = path.resolve(root, String(args?.folder || '.'));
  if (!require('node:fs').existsSync(folder)) return { content: [{ type: 'text', text: 'No such folder: ' + folder }], isError: true };
  if (name === 'dualcode_status') {
    const r = await runCli(['status', '--no-color'], folder);
    return { content: [{ type: 'text', text: (r.out || r.err).trim() }], isError: r.code !== 0 };
  }
  if (name === 'dualcode_run') {
    const prompt = String(args?.prompt || '').trim();
    if (!prompt) return { content: [{ type: 'text', text: 'prompt is empty.' }], isError: true };
    const r = await runCli(['--json', ...(args.team ? ['--team'] : []), prompt], folder);
    const entries = r.out.split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const s = summarize(entries);
    return { content: [{ type: 'text', text: s.text + (r.code && !entries.length ? '\n' + r.err.trim() : '') }], isError: s.failed && r.code !== 0 };
  }
  return null;
}

// io: { stdin, stdout, cwd } — returns a promise that settles when stdin closes.
function serve({ stdin = process.stdin, stdout = process.stdout, cwd = process.cwd(), handle = call } = {}) {
  const send = m => stdout.write(JSON.stringify(m) + '\n');
  const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
  const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });
  let buf = '';
  const pending = new Set();
  const onMessage = async m => {
    if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return m && m.id !== undefined ? fail(m.id, -32600, 'Invalid request') : undefined;
    const isCall = m.id !== undefined && m.id !== null;
    switch (m.method) {
      case 'initialize': return reply(m.id, { protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'dualcode', version: VERSION } });
      case 'ping': return isCall && reply(m.id, {});
      case 'tools/list': return reply(m.id, { tools: TOOLS });
      case 'tools/call': {
        const r = await handle(m.params?.name, m.params?.arguments || {}, cwd).catch(e => ({ content: [{ type: 'text', text: String(e?.message || e) }], isError: true }));
        return r ? reply(m.id, r) : fail(m.id, -32602, 'Unknown tool: ' + m.params?.name);
      }
      default: return isCall ? fail(m.id, -32601, 'Method not found: ' + m.method) : undefined;
    }
  };
  return new Promise(resolve => {
    stdin.setEncoding?.('utf8');
    stdin.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let m; try { m = JSON.parse(line); } catch { fail(null, -32700, 'Parse error'); continue; }
        const p = Promise.resolve(onMessage(m)); pending.add(p); p.finally(() => pending.delete(p));
      }
    });
    stdin.on('end', () => Promise.allSettled([...pending]).then(resolve));
  });
}
module.exports = { serve, call, summarize, TOOLS };
