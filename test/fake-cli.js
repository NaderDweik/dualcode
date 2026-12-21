#!/usr/bin/env node
'use strict';
// Stands in for claude / codex / gemini in tests. FAKE_SCENARIO picks the script; FAKE_LOG records argv and stdin.
const fs = require('node:fs');
const scenario = process.env.FAKE_SCENARIO || 'claude-ok';
const out = o => process.stdout.write(JSON.stringify(o) + '\n');
let input = '';
process.stdin.on('data', c => { input += c; });
process.stdin.on('end', () => {
  if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ argv: process.argv.slice(2), input, env: { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR || '' } }) + '\n');
  const s = scenarios[scenario];
  if (!s) { process.stderr.write('unknown scenario'); process.exit(2); }
  s();
});
const reset = Math.floor(Date.UTC(2030, 0, 1, 12) / 1000);
const scenarios = {
  'claude-ok'() {
    out({ type: 'system', subtype: 'init', session_id: 'sess-claude-1', model: 'claude-sonnet' });
    out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.34, resetsAt: reset } });
    out({ type: 'assistant', message: { usage: { input_tokens: 10, cache_read_input_tokens: 5000, cache_creation_input_tokens: 200 }, content: [
      { type: 'text', text: 'Looking at the file.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } },
      { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: 'src/a.js' } }] } });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok 3 tests' }] } });
    process.stdout.write('not json diagnostic line\n');
    out({ type: 'result', subtype: 'success', is_error: false, result: process.env.FAKE_ANSWER || 'All done.', usage: { input_tokens: 12, output_tokens: 340, cache_read_input_tokens: 5000, cache_creation_input_tokens: 200 } });
    process.exit(0);
  },
  'claude-limit'() {
    out({ type: 'system', subtype: 'init', session_id: 'sess-claude-2' });
    out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day_opus', utilization: 1, resetsAt: reset } });
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: "You've hit your Opus limit", usage: {} });
    process.exit(1);
  },
  'codex-ok'() {
    out({ type: 'thread.started', thread_id: 'thread-xyz' });
    out({ type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'ls', status: 'in_progress' } });
    out({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'ls', aggregated_output: 'a.js\n', exit_code: 0, status: 'completed' } });
    out({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: process.env.FAKE_ANSWER || 'Codex finished.' } });
    out({ type: 'turn.completed', usage: { input_tokens: 9000, cached_input_tokens: 8000, output_tokens: 120 } });
    process.exit(0);
  },
  'codex-limit'() {
    out({ type: 'thread.started', thread_id: 'thread-lim' });
    out({ type: 'error', message: "You've hit your usage limit. Upgrade to Pro or try again in 2 hours 5 minutes." });
    out({ type: 'turn.failed', error: { message: 'usage limit reached' } });
    process.exit(1);
  },
  'gemini-ok'() {
    out({ type: 'init', session_id: 'g-1', model: 'gemini-2.5-pro' });
    out({ type: 'message', role: 'user', content: 'x' });
    out({ type: 'message', role: 'assistant', content: 'Gemini ', delta: true });
    out({ type: 'message', role: 'assistant', content: 'answer.\n', delta: true });
    out({ type: 'tool_use', tool_name: 'write_file', tool_id: 'w1', parameters: { file_path: 'b.js' } });
    out({ type: 'tool_result', tool_id: 'w1', status: 'success', output: 'written' });
    out({ type: 'result', status: 'success', stats: { input_tokens: 300, output_tokens: 20, cached: 100 } });
    process.exit(0);
  },
  'auth'() { process.stderr.write('Invalid API key · Please run /login\n'); process.exit(1); },
  'stall'() { setTimeout(() => process.exit(0), 60000); },
  'stdio-ok'() { process.stdout.write('plain answer\n'); process.exit(0); }
};
