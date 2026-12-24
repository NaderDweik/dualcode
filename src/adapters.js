'use strict';
// Codex runs every command as /bin/zsh -lc "…": show (and learn permissions from) the command inside.
function unshell(cmd) {
  const m = /^(?:\/(?:usr\/)?bin\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1\s*$/.exec(String(cmd || ''));
  if (!m) return cmd;
  return m[1] === '"' ? m[2].replace(/\\(["\\$`])/g, '$1') : m[2].replace(/'\\''/g, "'");
}

// One adapter per CLI: command-line arguments plus a parser for that CLI's JSON event stream.
// Parsers only report what the stream says; the runner decides what it means.

const { mcpArgs } = require('./mcp');
const MUTATING_CLAUDE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const MUTATING_CURSOR_TOOLS = new Set(['write', 'edit', 'delete', 'applyPatch', 'shell']);
const MUTATING_OPENCODE_TOOLS = new Set(['bash', 'edit', 'write', 'patch', 'multiedit']);
const MUTATING_GEMINI_TOOLS = new Set(['write_file', 'replace', 'edit', 'run_shell_command']);
const MUTATING_AGY_TOOLS = new Set(['write_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content', 'edit_file', 'delete_file', 'run_command']);
const AGY_EFFORT = /-(?:low|medium|high|xhigh|max)$/;
// Headless agy cannot ask before a command, so it declines every one, and agy 1.6 then ends with an empty answer.
// Let it run read-only checks and tests (alone or joined by &&); redirects, pipes, ; and $(…) still need approval.
// The rule syntax (command(regex:…) under permissions.allow, passed with --settings) was checked against agy 1.6.2.
const AGY_SAFE = '(?:git (?:diff|status|log|show)|(?:npm|pnpm|yarn|bun) (?:run )?test|node --test|pytest|go test|cargo test|ls|cat|head|tail|wc|grep|rg)(?: [^;&|`$<>]*)?';
const AGY_SETTINGS = JSON.stringify({ permissions: { allow: ['command(regex:^' + AGY_SAFE + '(?: *&& *' + AGY_SAFE + ')*$)'] } });
const LIMIT_TEXT = /usage limit|rate[_ -]?limit|limit reached|hit your .{0,20}limit|quota (?:exceeded|exhausted)|resource[_ ]exhausted|too many requests|ratelimiterror|\b429\b/i;
// Google stopped serving Gemini CLI for personal accounts on 18 June 2026 and points users to Antigravity CLI.
const RETIRED_TEXT = /no longer supported for Gemini Code Assist for individuals|migrate to (?:the )?Antigravity/i;
const AUTH_TEXT = /not (?:logged|signed) in|please (?:log|sign) in|invalid api key|authentication (?:failed|required)|\/login|unauthori[sz]ed|incorrect api key|authenticationerror|not authenticated|api key (?:not found|required|missing)|\b401\b/i;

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
      // Full access (dualcode.fullAccess) is Claude Code's --dangerously-skip-permissions; plan and review steps stay read-only.
      '--permission-mode', readOnly ? 'plan' : p.fullAccess ? 'bypassPermissions' : 'acceptEdits', '--permission-prompts', 'none', ...mcpArgs(p, 'claude'),
      ...(p.model ? ['--model', p.model] : []), ...(p.effort ? ['--effort', p.effort] : []), ...(p.addDirs || []).flatMap(d => ['--add-dir', d]),
      ...(p.disableMcp ? ['--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'] : []),
      // Commands Claude may run without a prompt during build steps (for example "Bash(npm test:*)").
      ...(!readOnly && !p.fullAccess && p.allowedTools?.length ? ['--allowedTools', ...p.allowedTools] : []),
      ...(p.disallowedTools?.length ? ['--disallowedTools', ...p.disallowedTools] : []),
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
      // Calls refused for want of approval (headless runs cannot ask): the session offers to allow them.
      if (Array.isArray(e.permission_denials) && e.permission_denials.length && r.denied)
        r.denied(e.permission_denials.map(d => ({ tool: d.tool_name, command: d.tool_input?.command || d.tool_input?.file_path || d.tool_input?.url || '' })));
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
    effort.push(...mcpArgs(p, 'codex'), ...(p.addDirs || []).flatMap(d => ['--add-dir', d]));
    // --sandbox belongs to `exec`; `exec resume` has no flag of its own, so it goes before the subcommand.
    // Headless runs have no one to approve an escalation; "never" keeps every command inside the sandbox
    // instead of Codex rejecting approval requests mid-turn (verified with codex-cli 0.179).
    // Full access: no sandbox, so builders can also start servers and reach the network.
    const access = !readOnly && p.fullAccess ? ['--dangerously-bypass-approvals-and-sandbox'] : ['--sandbox', readOnly ? 'read-only' : 'workspace-write', '-c', 'approval_policy="never"'];
    return ['exec', ...access, ...effort,
      ...(p.toolOutputLimit ? ['-c', 'tool_output_token_limit=' + p.toolOutputLimit] : []),
      ...(p.disableMcp ? ['-c', 'mcp_servers={}'] : []), ...(session ? ['resume'] : []),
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
        r.command(it.id, unshell(it.command));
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
    return ['-o', 'stream-json', '--approval-mode', readOnly ? 'plan' : p.fullAccess ? 'yolo' : 'auto_edit', '--skip-trust',
      ...(p.model ? ['-m', p.model] : []), ...(p.addDirs?.length ? ['--include-directories', p.addDirs.join(',')] : []), '-p', 'Complete the task described above.'];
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

// Antigravity CLI (agy): Google's successor to Gemini CLI for personal accounts (Gemini CLI stopped serving them on 18 June 2026).
// Docs: https://antigravity.google/docs/cli/headless/ . Flags and event shapes below were checked against a live run of agy 1.4.2.
// The prompt goes on stdin (with -p the next argument would be taken as the prompt). --mode plan reads only; accept-edits may edit
// files, while commands are soft-denied in a headless run (DualCode runs the project's checks itself). --conversation <id> resumes.
// A model slug carries its effort (gemini-helium-high); a bare model plus an effort is joined into one.
// Events: init {conversation_id, init.model}, step_update {step_index, state ACTIVE|DONE, step_type user_input|agent_response|tool|
// error_message, text_delta, tool_name, tool_info.parameters/output/error, usage}, result {status SUCCESS|ERROR|…, response, error, usage}.
const agyState = new WeakMap();
const state = r => { let v = agyState.get(r); if (!v) agyState.set(r, v = { seen: new Set(), text: false }); return v; };
const antigravity = {
  id: 'antigravity',
  args(p, { session, readOnly }) {
    const model = p.model ? (p.effort && !AGY_EFFORT.test(p.model) ? p.model + '-' + p.effort : p.model) : '';
    return ['--output-format', 'stream-json', '--mode', readOnly ? 'plan' : 'accept-edits', '--settings', AGY_SETTINGS, ...(!readOnly && p.fullAccess ? ['--dangerously-skip-permissions'] : []),
      ...(model ? ['--model', model] : p.effort ? ['--effort', p.effort] : []), ...(session ? ['--conversation', session] : [])];
  },
  stdinPrompt: true,
  handle(e, r) {
    if (e.event === 'init') { if (e.conversation_id) r.session(e.conversation_id); if (e.init?.model) r.model(e.init.model); return; }
    const s = e.event === 'step_update' && e.step_update;
    if (s) {
      if (s.step_type === 'agent_response' && typeof s.text_delta === 'string') { r.delta(s.text_delta); if (s.text_delta.trim()) state(r).text = true; }
      if (s.usage) r.context(tokens(s.usage.input_tokens) + tokens(s.usage.cache_read_tokens));
      if (s.step_type === 'tool' && s.tool_name) {
        const seen = state(r).seen;
        const id = String(s.step_index), prm = s.tool_info?.parameters || {}, first = !seen.has(id);
        seen.add(id);
        if (first) {
          if (s.tool_name === 'run_command') r.command(id, prm.CommandLine || prm.command || '');
          else r.tool(s.tool_name, prm.Path || prm.TargetFile || prm.AbsolutePath || prm.path || '');
        }
        if (s.state === 'DONE' || s.state === 'ERROR') {
          const err = s.tool_info?.error;
          if (s.tool_name === 'run_command') r.commandEnd(id, String(s.tool_info?.output || err?.message || ''), null, !!err);
          if (MUTATING_AGY_TOOLS.has(s.tool_name) && !err) r.touch();
        }
      }
      return;
    }
    if (e.event === 'result' && e.result) {
      const u = e.result.usage || {};
      r.usage({ input: tokens(u.input_tokens), output: tokens(u.output_tokens), cacheRead: tokens(u.cache_read_tokens), cacheWrite: 0 });
      // agy reports SUCCESS with an empty answer when a declined command left it with nothing to say.
      if (e.result.status === 'SUCCESS' && (String(e.result.response || '').trim() || state(r).text)) r.complete();
      else if (e.result.status === 'SUCCESS') r.error('Antigravity CLI ended without an answer (a command it wanted to run was declined in headless mode).');
      else r.error(e.result.error || 'Antigravity CLI ended with status ' + (e.result.status || 'unknown') + '.');
    }
  }
};

// Cursor Agent CLI. Docs: https://cursor.com/docs/cli/headless and https://cursor.com/docs/cli/reference/output-format
// (those pages moved while this was written; flags and event shapes are from them as last read plus the CLI's --help, not a live run).
// `cursor-agent -p "<prompt>" --output-format stream-json`; --force allows edits and commands, --mode plan is read-only,
// --resume <chatId> continues a chat, --model picks the model. The prompt is an argument, not stdin.
// Events: system/init, assistant (message.content[].text), tool_call (subtype started|completed, call_id, tool_call.<name>ToolCall), result.
const cursor = {
  id: 'cursor',
  args(p, { session, readOnly, prompt }) {
    return ['-p', '--output-format', 'stream-json', ...(readOnly ? ['--mode', 'plan'] : ['--force']),
      ...(p.model ? ['--model', p.model] : []), ...(session ? ['--resume', session] : []), prompt];
  },
  stdinPrompt: false,
  handle(e, r) {
    if (e.type === 'system' && e.subtype === 'init') { if (e.session_id) r.session(e.session_id); if (e.model) r.model(e.model); }
    if (e.type === 'assistant') for (const part of e.message?.content || []) if (part.type === 'text') r.text(part.text);
    if (e.type === 'tool_call') {
      const key = Object.keys(e.tool_call || {})[0] || '';
      const name = key.replace(/ToolCall$/, '');
      const call = e.tool_call?.[key] || {};
      if (MUTATING_CURSOR_TOOLS.has(name)) r.touch();
      if (name === 'shell') {
        if (e.subtype === 'started') r.command(e.call_id, call.args?.command);
        else if (e.subtype === 'completed') {
          const res = call.result?.success || call.result?.failure || {};
          r.commandEnd(e.call_id, [res.stdout, res.stderr].filter(Boolean).join('\n'), res.exitCode ?? null, !!call.result?.failure || (res.exitCode != null && res.exitCode !== 0));
        }
      } else if (e.subtype === 'started') r.tool(name || 'Tool', call.args?.path || call.args?.pattern || '');
    }
    if (e.type === 'result') {
      const u = e.usage || {};
      r.usage({ input: tokens(u.inputTokens), output: tokens(u.outputTokens), cacheRead: tokens(u.cacheReadTokens), cacheWrite: tokens(u.cacheWriteTokens) });
      if (e.session_id) r.session(e.session_id);
      if (typeof e.result === 'string' && e.result) r.final(e.result);
      if (!e.is_error && (!e.subtype || e.subtype === 'success')) r.complete();
      else r.error(String(e.result || e.subtype || 'Cursor Agent reported an error.'));
    }
    if (e.type === 'error') r.error(e.message || e.error?.message || 'Cursor Agent reported an error.');
  }
};

// OpenCode. Docs: https://opencode.ai/docs/cli/ (`opencode run`); the --format json event stream is documented by third-party
// runners (https://takopi.pages.dev/reference/runners/opencode/stream-json-cheatsheet), not by opencode.ai itself.
// `opencode run --format json [-m provider/model] [-s ses_id] [--agent plan] "<prompt>"`. Every event has type, sessionID and a part:
// step_start, text, tool_use (emitted once finished), step_finish (reason "stop" on the last step; tokens, cost), error.
const opencode = {
  id: 'opencode',
  args(p, { session, readOnly, prompt }) {
    return ['run', '--format', 'json', ...(p.model ? ['--model', p.model] : []), ...(readOnly ? ['--agent', 'plan'] : []),
      ...(session ? ['--session', session] : []), prompt];
  },
  stdinPrompt: false,
  handle(e, r) {
    if (e.sessionID) r.session(e.sessionID);
    const part = e.part || {};
    if (e.type === 'text' && typeof part.text === 'string') r.text(part.text);
    if (e.type === 'tool_use') {
      const tool = String(part.tool || '');
      const st = part.state || {};
      if (MUTATING_OPENCODE_TOOLS.has(tool)) r.touch();
      if (tool === 'bash') { r.command(part.callID, st.input?.command); r.commandEnd(part.callID, st.output || '', st.metadata?.exit ?? null, st.status === 'error' || (st.metadata?.exit != null && st.metadata.exit !== 0)); }
      else r.tool(tool || 'Tool', st.input?.filePath || st.input?.path || st.input?.pattern || '');
    }
    if (e.type === 'step_finish') {
      const t = part.tokens || {};
      r.usage({ input: tokens(t.input), output: tokens(t.output) + tokens(t.reasoning), cacheRead: tokens(t.cache?.read), cacheWrite: tokens(t.cache?.write) });
      r.context(tokens(t.input) + tokens(t.cache?.read));
      if (part.reason === 'stop') r.complete();
    }
    if (e.type === 'error') r.error(e.error?.data?.message || e.error?.message || e.error?.name || 'OpenCode reported an error.');
  }
};

// GitHub Copilot CLI. Docs: https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference
// `copilot -p "<prompt>" -s --no-ask-user --allow-all-tools`: -s prints only the answer, so this is a plain adapter. The docs show
// --output-format json (JSONL) but not its event shape, so it is not used. Read-only is not a documented mode: deny rules override
// --allow-all-tools, so readOnly denies the write and shell tool kinds (an inference from the docs; unverified). No session id is exposed.
const copilot = {
  id: 'copilot',
  args(p, { readOnly, prompt }) {
    return ['-p', prompt, '-s', '--no-ask-user', '--allow-all-tools', ...(readOnly ? ['--deny-tool=write', '--deny-tool=shell'] : []),
      ...(p.model ? ['--model', p.model] : [])];
  },
  stdinPrompt: false,
  plain: true,
  handle() {}
};

// Qwen Code (a Gemini CLI fork). Docs: https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/
// Its stream-json is Claude-shaped (system/init, assistant, user, result with subtype, is_error, session_id, usage), not Gemini's,
// so it reuses the Claude parser. Flags: -o stream-json, --approval-mode plan|default|auto-edit|auto|yolo, -m, --resume <id>.
// Like gemini it takes a short -p instruction and the real prompt on stdin (assumed from the fork; the page does not say).
const qwen = {
  id: 'qwen',
  args(p, { session, readOnly }) {
    return ['-o', 'stream-json', '--approval-mode', readOnly ? 'plan' : p.fullAccess ? 'yolo' : 'auto-edit',
      ...(p.model ? ['-m', p.model] : []), ...(session ? ['--resume', session] : []), '-p', 'Complete the task described above.'];
  },
  stdinPrompt: true,
  handle: (e, r) => claude.handle(e, r)
};

// Aider. Docs: https://aider.chat/docs/scripting.html and https://aider.chat/docs/config/options.html
// `aider --message "<prompt>"` applies the edits and exits. Output is plain text. Aider has no documented read-only mode for editing
// (it has chat modes, but they are not part of the scripting docs), so `readOnly: false` tells the router never to pick it for read-only steps.
const aider = {
  id: 'aider',
  args(p, { prompt }) {
    return ['--message', prompt, '--yes-always', '--no-stream', '--no-pretty', '--no-auto-commits', '--no-check-update', '--no-analytics',
      ...(p.model ? ['--model', p.model] : [])];
  },
  stdinPrompt: false,
  plain: true,
  readOnly: false,
  handle() {}
};

// Ollama. `ollama run <model>` reads the prompt on stdin and prints plain text. It cannot edit files or run commands,
// so `edits: false` keeps it away from build steps: it serves as reviewer, check role and chat model.
const ollama = {
  id: 'ollama',
  args(p) { return ['run', p.model || 'llama3.2', '--nowordwrap']; },
  stdinPrompt: true,
  plain: true,
  edits: false,
  handle() {}
};

// LM Studio through its OpenAI-compatible server (default http://localhost:1234/v1), via the small bridge in lmstudio-cli.js.
// Same limits as Ollama: text in, text out, no file edits.
const lmstudio = {
  id: 'lmstudio',
  // Inside the terminal binary there is no script on disk: the binary runs the bridge itself (`dualcode __lmstudio`).
  args(p) { return [process.env.DUALCODE_SELF ? '__lmstudio' : require('node:path').join(__dirname, 'lmstudio-cli.js'), '--model', p.model || '', ...(p.env?.LMSTUDIO_URL ? ['--url', p.env.LMSTUDIO_URL] : [])]; },
  stdinPrompt: true,
  plain: true,
  edits: false,
  handle() {}
};

const stdio = {
  id: 'stdio',
  args(p) { return p.args; },
  stdinPrompt: true,
  plain: true,
  handle() {}
};

const ADAPTERS = { claude, codex, gemini, antigravity, cursor, opencode, copilot, qwen, aider, ollama, lmstudio, stdio };

module.exports = { unshell, ADAPTERS, parseReset, LIMIT_TEXT, AUTH_TEXT, RETIRED_TEXT };
