'use strict';
// Small talk ("hi", "thanks") without the full coding agent. A plain Claude Code call with no tools, no MCP servers,
// no skills and a two-line system prompt costs about 1k tokens instead of ~30k, and answers in about a second.
// The reply streams in as it is written. Returns null when no Claude profile can take it (the caller falls back).

const cp = require('node:child_process');

const SYSTEM = 'You are DualCode, a terminal app that runs several coding agents (Claude Code, Codex and others) as one team: a lead plans, workers build, reviewers check. ' +
  'This is small talk inside a DualCode session in the folder {cwd}. Reply in one or two short, warm sentences, plain text, no markdown. ' +
  'If it fits, invite the user to ask a question about the code or describe a task.';

// Questions about the code: the same lean call, with read-only tools (Read, Grep, Glob) and a short system prompt instead
// of the full agent's (~25k tokens of tools, MCP and instructions). It can look at files but never change them.
const ASK = 'You are DualCode, answering a question about the project in {cwd}. Use the Read, Grep and Glob tools to look at the code ' +
  'before you answer; never guess at code you have not read. Answer directly and briefly in plain words. Name files as path:line. ' +
  'Say how you know (read the code, or inferred). You cannot change files here: if the user wants a change, say they can ask for it as a task.';
const ASK_TOOLS = 'Read,Grep,Glob';
const { STYLES } = require('../playbook');
const RANK = m => (/haiku/i.test(m) ? 0 : /sonnet/i.test(m) ? 1 : /opus/i.test(m) ? 3 : 2);

// The cheapest signed-in Claude Code profile that is not resting after a plan limit.
function pickProfile(profiles, accounts = {}, kind = 'small') {
  const rank = kind === 'ask' ? m => (/sonnet/i.test(m) ? 0 : /haiku/i.test(m) ? 1 : /opus/i.test(m) ? 2 : 3) : RANK;
  return profiles.filter(p => p.enabled && p.cli === 'claude' && !(accounts[p.account]?.cooldownUntil > Date.now()) && accounts[p.account]?.connected !== false)
    .sort((a, b) => rank(a.model || a.id) - rank(b.model || b.id))[0] || null;
}

// Quick answers run while DualCode is open only: a closed terminal (SIGHUP), a kill or /exit stops them too, so a CLI
// never keeps answering (and spending) after DualCode is gone.
const live = new Set();
const killAll = () => { for (const ch of live) { try { ch.kill('SIGTERM'); } catch {} } live.clear(); };
let hooked = false;

function quickReply({ profile, text, cwd, recent = [], kind = 'small', onText = () => {}, signal, spawn = cp.spawn, style = '', effort = '' }) {
  const { findCli, envFor } = require('../profiles');
  const bin = findCli(profile.command || 'claude');
  if (!bin) return Promise.resolve(null);
  const convo = recent.slice(-6).map(m => (m.role === 'user' ? 'User: ' : 'You: ') + m.text).join('\n');
  const prompt = (convo ? 'Earlier in this session:\n' + convo + '\n\nUser now: ' : '') + text;
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--model', profile.model || 'haiku', '--tools', kind === 'ask' ? ASK_TOOLS : '', '--system-prompt', (kind === 'ask' ? ASK + (STYLES[style] ? ' ' + STYLES[style] : '') : SYSTEM).replace('{cwd}', cwd),
    ...(kind === 'ask' && ['high', 'xhigh', 'max', 'low'].includes(effort) ? ['--effort', effort] : []),
    ...(kind === 'ask' ? ['--allowedTools', ASK_TOOLS, '--permission-mode', 'default'] : []),
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--disable-slash-commands', '--no-session-persistence'];
  return new Promise(resolve => {
    const started = Date.now();
    let child;
    try { child = spawn(bin, args, { cwd, env: { ...process.env, ...envFor(profile) }, stdio: ['pipe', 'pipe', 'ignore'] }); }
    catch { resolve(null); return; }
    live.add(child);
    if (!hooked) { hooked = true; process.once('exit', killAll); }
    let buf = '', said = '', final = null, usage = null;
    // Esc answers at once: the CLI gets SIGTERM (SIGKILL if it lingers) and the prompt comes back without waiting for it.
    const abort = () => { try { child.kill('SIGTERM'); } catch {} setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 1500).unref?.(); resolve(null); };
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', d => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        let e; try { e = JSON.parse(line); } catch { continue; }
        if (e.type === 'stream_event' && e.event?.type === 'content_block_delta' && e.event.delta?.type === 'text_delta') { said += e.event.delta.text; onText(e.event.delta.text, said); }
        if (e.type === 'result') { final = e.is_error ? null : e.result; usage = e.usage || null; }
      }
    });
    child.on('error', () => resolve(null));
    child.on('close', () => {
      live.delete(child);
      signal?.removeEventListener('abort', abort);
      const answer = (final ?? said).trim();
      if (!answer) { resolve(null); return; }
      const tok = n => Number(n) || 0;
      resolve({ text: answer, ms: Date.now() - started, profile: profile.id,
        tokens: { read: tok(usage?.input_tokens) + tok(usage?.cache_creation_input_tokens), cached: tok(usage?.cache_read_input_tokens), written: tok(usage?.output_tokens) } });
    });
    child.stdin.end(prompt);
  });
}

module.exports = { killAll, quickReply, pickProfile, SYSTEM, ASK, ASK_TOOLS };
