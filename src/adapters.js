'use strict';

// One adapter per CLI: command-line arguments plus a parser for that CLI's JSON event stream.
// Parsers only report what the stream says; the runner decides what it means.

const MUTATING_CLAUDE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const MUTATING_GEMINI_TOOLS = new Set(['write_file', 'replace', 'edit', 'run_shell_command']);
const LIMIT_TEXT = /usage limit|rate[_ -]?limit|limit reached|hit your .{0,20}limit|quota (?:exceeded|exhausted)|resource[_ ]exhausted|too many requests|\b429\b/i;
const AUTH_TEXT = /not (?:logged|signed) in|please (?:log|sign) in|invalid api key|authentication (?:failed|required)|\/login|unauthori[sz]ed|\b401\b/i;

function tokens(n) { return Number.isFinite(n) && n > 0 ? n : 0; }

// "try again in 2 hours 5 minutes", "resets in 3h 20m", "|1735689600" (epoch seconds) → ISO time or null.
function parseReset(text, now = Date.now()) {
  if (!text) return null;
  const s = String(text);
  const epoch = s.match(/\|(\d{10})(?:\D|$)/);
  if (epoch) return new Date(Number(epoch[1]) * 1000).toISOString();
  const rel = s.match(/(?:in|after)\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b[\s,and]*)+)/i);
  if (rel) {
    let ms = 0;
    for (const [, n, unit] of rel[1].matchAll(/(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi)) {
      const u = unit.toLowerCase();
      ms += Number(n) * (u.startsWith('d') ? 864e5 : u.startsWith('h') ? 36e5 : u.startsWith('m') ? 6e4 : 1e3);
    }
    if (ms > 0) return new Date(now + ms).toISOString();
  }
  return null;
}

const claude = {
  id: 'claude',
  args(p, { session, readOnly }) {
    return ['-p', '--output-format', 'stream-json', '--verbose',
      '--permission-mode', readOnly ? 'plan' : 'acceptEdits', '--permission-prompts', 'none',
      ...(p.model ? ['--model', p.model] : []), ...(p.effort ? ['--effort', p.effort] : []),
      // Commands Claude may run without a prompt during build steps (for example "Bash(npm test:*)").
      ...(!readOnly && p.allowedTools?.length ? ['--allowedTools', ...p.allowedTools] : []),
      ...(session ? ['--resume', session] : [])];
  },
  stdinPrompt: true,
  handle(e, r) {
    if (e.type === 'system' && e.subtype === 'init') { if (e.session_id) r.session(e.session_id); if (e.model) r.model(e.model); }
    if (e.type === 'assistant') {
      const u = e.message?.usage;
      if (u) r.context(tokens(u.input_tokens) + tokens(u.cache_read_input_tokens) + tokens(u.cache_creation_input_tokens));
      for (const part of e.message?.content || []) {
        if (part.type === 'text') r.text(part.text);
        if (part.type === 'tool_use') {
          if (part.name === 'Bash') { r.touch(); r.command(part.id, part.input?.command); }
          else {
            if (MUTATING_CLAUDE_TOOLS.has(part.name)) r.touch();
            r.tool(part.name, part.input?.file_path || part.input?.path || part.input?.pattern || '');
          }
        }
      }
    }
    if (e.type === 'user') for (const part of e.message?.content || []) {
      if (part.type === 'tool_result') {
        const out = typeof part.content === 'string' ? part.content
          : Array.isArray(part.content) ? part.content.map(c => c.text || '').join('\n') : JSON.stringify(part.content || '');
        r.commandEnd(part.tool_use_id, out, null, !!part.is_error);
      }
    }
    if (e.type === 'rate_limit_event' && e.rate_limit_info) {
      const i = e.rate_limit_info;
      // Claude Code reports utilization as a fraction (0–1) and resetsAt in epoch seconds.
      if (i.rateLimitType && Number.isFinite(i.utilization)) r.window({ id: i.rateLimitType, usedPercent: i.utilization * 100, resetsAt: i.resetsAt });
      if (i.status === 'rejected') r.limit(i.resetsAt ? new Date(i.resetsAt * 1000).toISOString() : null, i.rateLimitType);
    }
    if (e.type === 'result') {
      const u = e.usage || {};
      r.usage({ input: tokens(u.input_tokens), output: tokens(u.output_tokens),
        cacheRead: tokens(u.cache_read_input_tokens), cacheWrite: tokens(u.cache_creation_input_tokens) });
      const ok = !e.is_error && e.subtype === 'success';
      if (typeof e.result === 'string' && e.result) r.final(e.result);
      if (ok) r.complete();
      else r.error(String(e.result || (Array.isArray(e.errors) ? e.errors.join('; ') : e.errors) || e.subtype || 'Claude Code reported an error.'));
    }
  }
};

const codex = {
  id: 'codex',
  args(p, { session, readOnly }) {
    const model = p.model ? ['-m', p.model] : [];
    const effort = p.effort ? ['-c', 'model_reasoning_effort=' + p.effort] : [];
    // --sandbox belongs to `exec`; `exec resume` has no flag of its own, so it goes before the subcommand.
    // Headless runs have no one to approve an escalation; "never" keeps every command inside the sandbox
    // instead of Codex rejecting approval requests mid-turn (verified with codex-cli 0.179).
    return ['exec', '--sandbox', readOnly ? 'read-only' : 'workspace-write', '-c', 'approval_policy="never"', ...effort, ...(session ? ['resume'] : []),
      '--skip-git-repo-check', '--json', ...model, ...(session ? [session] : []), '-'];
  },
  stdinPrompt: true,
  handle(e, r) {
    if (e.type === 'thread.started' && e.thread_id) r.session(e.thread_id);
    const it = e.item;
    if (it) {
      if (it.type === 'agent_message' && e.type === 'item.completed') r.text(it.text);
      if (it.type === 'file_change') { r.touch(); if (e.type === 'item.completed') for (const c of it.changes || []) r.tool('Edit', c.path || ''); }
      if (it.type === 'command_execution') {
        r.touch();
        r.command(it.id, it.command);
        if (e.type === 'item.completed') r.commandEnd(it.id, it.aggregated_output, it.exit_code, it.status === 'failed' || (it.exit_code != null && it.exit_code !== 0));
      }
      if (it.type === 'mcp_tool_call' && e.type === 'item.started') r.tool(it.tool || 'MCP', it.server || '');
      if (it.type === 'web_search' && e.type === 'item.started') r.tool('Web search', it.query || '');
    }
    if (e.type === 'turn.completed') {
      const u = e.usage || {};
      const cached = tokens(u.cached_input_tokens);
      // Codex counts cached tokens inside input_tokens; report the uncached part separately.
      r.usage({ input: Math.max(0, tokens(u.input_tokens) - cached), output: tokens(u.output_tokens), cacheRead: cached, cacheWrite: tokens(u.cache_write_input_tokens) });
      r.context(tokens(u.input_tokens));
      r.complete();
    }
    if (e.type === 'turn.failed' || e.type === 'error') r.error(e.error?.message || e.message || JSON.stringify(e));
  }
};

const gemini = {
  id: 'gemini',
  args(p, { readOnly }) {
    // Gemini resumes by list index, not id, so DualCode always starts fresh and passes its own handoff.
    return ['-o', 'stream-json', '--approval-mode', readOnly ? 'plan' : 'auto_edit', '--skip-trust',
      ...(p.model ? ['-m', p.model] : []), '-p', 'Complete the task described above.'];
  },
  stdinPrompt: true,
  handle(e, r) {
    if (e.type === 'init') { if (e.session_id) r.session(e.session_id); if (e.model) r.model(e.model); }
    if (e.type === 'message' && e.role === 'assistant' && typeof e.content === 'string') r.delta(e.content);
    if (e.type === 'tool_use') {
      if (MUTATING_GEMINI_TOOLS.has(e.tool_name)) r.touch();
      if (e.tool_name === 'run_shell_command') r.command(e.tool_id, e.parameters?.command);
      else r.tool(e.tool_name, e.parameters?.file_path || e.parameters?.path || '');
    }
    if (e.type === 'tool_result') r.commandEnd(e.tool_id, e.output || e.error?.message || '', null, e.status === 'error');
    if (e.type === 'error') r.error(e.message || 'Gemini CLI reported an error.');
    if (e.type === 'result') {
      const s = e.stats || {};
      r.usage({ input: Math.max(0, tokens(s.input_tokens) - tokens(s.cached)), output: tokens(s.output_tokens), cacheRead: tokens(s.cached), cacheWrite: 0 });
      r.context(tokens(s.input_tokens));
      if (e.status === 'success') r.complete();
      else r.error(e.error?.message || 'Gemini CLI reported an error.');
    }
  }
};

const stdio = {
  id: 'stdio',
  args(p) { return p.args; },
  stdinPrompt: true,
  plain: true,
  handle() {}
};

const ADAPTERS = { claude, codex, gemini, stdio };

module.exports = { ADAPTERS, parseReset, LIMIT_TEXT, AUTH_TEXT };
