'use strict';
// Small talk ("hi", "thanks") without the full coding agent. A plain Claude Code call with no tools, no MCP servers,
// no skills and a two-line system prompt costs about 1k tokens instead of ~30k, and answers in about a second.
// The reply streams in as it is written. Returns null when no Claude profile can take it (the caller falls back).

const cp = require('node:child_process');

const SYSTEM = 'You are DualCode, a terminal app that runs several coding agents (Claude Code, Codex and others) as one team: a lead plans, workers build, reviewers check. ' +
  'This is small talk inside a DualCode session in the folder {cwd}. Reply in one or two short, warm sentences, plain text, no markdown. ' +
  'If it fits, invite the user to ask a question about the code or describe a task.';

const RANK = m => (/haiku/i.test(m) ? 0 : /sonnet/i.test(m) ? 1 : /opus/i.test(m) ? 3 : 2);

// The cheapest signed-in Claude Code profile that is not resting after a plan limit.
function pickProfile(profiles, accounts = {}) {
  return profiles.filter(p => p.enabled && p.cli === 'claude' && !(accounts[p.account]?.cooldownUntil > Date.now()) && accounts[p.account]?.connected !== false)
    .sort((a, b) => RANK(a.model || a.id) - RANK(b.model || b.id))[0] || null;
}

function quickReply({ profile, text, cwd, recent = [], onText = () => {}, signal, spawn = cp.spawn }) {
  const { findCli, envFor } = require('../profiles');
  const bin = findCli(profile.command || 'claude');
  if (!bin) return Promise.resolve(null);
  const convo = recent.slice(-6).map(m => (m.role === 'user' ? 'User: ' : 'You: ') + m.text).join('\n');
  const prompt = (convo ? 'Earlier in this session:\n' + convo + '\n\nUser now: ' : '') + text;
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--model', profile.model || 'haiku', '--tools', '', '--system-prompt', SYSTEM.replace('{cwd}', cwd),
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--disable-slash-commands', '--no-session-persistence'];
  return new Promise(resolve => {
    const started = Date.now();
    let child;
    try { child = spawn(bin, args, { cwd, env: { ...process.env, ...envFor(profile) }, stdio: ['pipe', 'pipe', 'ignore'] }); }
    catch { resolve(null); return; }
    let buf = '', said = '', final = null, usage = null;
    const abort = () => child.kill('SIGTERM');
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

module.exports = { quickReply, pickProfile, SYSTEM };
