'use strict';
// Your own shell commands at points of a task, in Claude Code's hook format ("dualcode.hooks" / "hooks"):
//   { "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "./check-prompt.sh" }] }],
//     "PostToolUse": [{ "matcher": "Bash|Edit", "hooks": [{ "type": "command", "command": "./audit.sh" }] }],
//     "SubagentStop": [...], "Stop": [...] }
// ({ "command": "..." } entries without the "hooks" wrapper work too.)
// Each command gets the event as JSON on stdin (hook_event_name, cwd, and the prompt, tool or report) and runs in the
// project folder with a time limit (timeout in seconds, default 60).
//   UserPromptSubmit  before a task starts. Exit 2 blocks it (stderr says why); anything on stdout is added as context.
//   PostToolUse       as the coding CLI uses a tool or runs a command (matcher: a regex on the tool name, "Bash" for
//                     commands). Exit 2 stops the step and the task, with stderr in the log. (The CLI streams its tools,
//                     so the tool has already started: use your CLI's own hooks to block before it runs.)
//   SubagentStop      after each step (plan, build, review). Stop: when the task ends.
// User settings only: a project's settings never add hooks (they would run commands on your machine).
const cp = require('node:child_process');

const EVENTS = ['UserPromptSubmit', 'PostToolUse', 'PreToolUse', 'SubagentStop', 'Stop'];

function commandsFor(cfg, event, name = '') {
  const all = cfg?.shellHooks?.[event] || (event === 'PostToolUse' ? cfg?.shellHooks?.PreToolUse : null);
  const out = [];
  for (const group of Array.isArray(all) ? all : []) {
    if (!group || typeof group !== 'object') continue;
    if (group.matcher && name) { try { if (!new RegExp('^(?:' + group.matcher + ')$', 'i').test(name)) continue; } catch { continue; } }
    else if (group.matcher && group.matcher !== '*' && !name) continue;
    for (const h of Array.isArray(group.hooks) ? group.hooks : [group]) if (h && typeof h.command === 'string' && h.command.trim()) out.push({ command: h.command, timeout: Math.min(Math.max(Number(h.timeout) || 60, 1), 600) });
  }
  return out;
}

function runOne({ command, timeout }, input, cwd, spawn = cp.spawn) {
  return new Promise(resolve => {
    let out = '', err = '', done = false;
    const finish = r => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    let child;
    try { child = spawn(process.platform === 'win32' ? 'cmd.exe' : '/bin/sh', process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-c', command], { cwd, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, DUALCODE_PROJECT_DIR: cwd, CLAUDE_PROJECT_DIR: cwd } }); }
    catch (e) { resolve({ code: -1, out: '', err: e.message }); return; }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} finish({ code: -1, out, err: err + '\nTimed out after ' + timeout + 's.' }); }, timeout * 1000);
    child.stdout?.on('data', d => { if (out.length < 20000) out += d; });
    child.stderr?.on('data', d => { if (err.length < 20000) err += d; });
    child.on('error', e => finish({ code: -1, out, err: e.message }));
    child.on('close', code => finish({ code, out, err }));
    child.stdin?.on('error', () => {}); // a hook that exits without reading its input
    try { child.stdin.end(JSON.stringify(input)); } catch {}
  });
}

async function fire(cfg, event, input, cwd, name, spawn) {
  const list = commandsFor(cfg, event, name);
  const results = [];
  for (const h of list) results.push({ ...(await runOne(h, { hook_event_name: event, cwd, ...input }, cwd, spawn)), command: h.command });
  return results;
}
const brief = s => String(s || '').trim().split('\n').slice(-6).join('\n').slice(0, 600);

const hooks = {
  async request(ctx) {
    if (!ctx.cfg?.shellHooks || !ctx.message?.prompt || ctx.message.type !== 'run') return;
    const rs = await fire(ctx.cfg, 'UserPromptSubmit', { prompt: ctx.message.prompt }, ctx.cwd, '', hooks.spawn);
    const blocked = rs.find(r => r.code === 2);
    if (blocked) throw new Error('A hook blocked this: ' + (brief(blocked.err) || blocked.command));
    const extra = rs.filter(r => r.code === 0 && r.out.trim()).map(r => r.out.trim()).join('\n\n');
    if (extra) ctx.message.prompt += '\n\nContext from your hooks:\n' + extra.slice(0, 4000);
  },
  async event(ctx) {
    if (!ctx.cfg?.shellHooks || ctx.type === 'command-update') return;
    const name = ctx.type === 'command' ? 'Bash' : String(ctx.data?.name || '');
    const input = ctx.type === 'command' ? { tool_name: 'Bash', tool_input: { command: ctx.data?.command } } : { tool_name: name, tool_input: { detail: ctx.data?.detail } };
    const rs = await fire(ctx.cfg, 'PostToolUse', { ...input, step: ctx.step?.title }, ctx.cwd, name, hooks.spawn);
    const blocked = rs.find(r => r.code === 2);
    if (blocked) { ctx.log?.({ kind: 'error', text: 'A hook stopped the task after ' + name + ': ' + (brief(blocked.err) || blocked.command) }); ctx.halt?.(Promise.resolve('stop')); }
  },
  async stepEnd(ctx) {
    if (!ctx.cfg?.shellHooks) return;
    await fire(ctx.cfg, 'SubagentStop', { step: ctx.step?.title, phase: ctx.step?.phase, profile: ctx.profile?.id, ok: !!ctx.result?.ok }, ctx.cwd, '', hooks.spawn);
  },
  async taskEnd(ctx) {
    const cfg = ctx.job?.cfgHooks || hooks.lastCfg;
    if (!cfg?.shellHooks) return;
    await fire(cfg, 'Stop', { goal: ctx.job?.goal, files: ctx.files || [], outcome: ctx.report?.outcome || '' }, ctx.cwd, '', hooks.spawn);
  },
  // taskEnd has no cfg: remember it from the route of the same process.
  route(ctx) { if (ctx.cfg?.shellHooks) hooks.lastCfg = ctx.cfg; }
};
hooks.spawn = cp.spawn;

// Normalise the raw setting: only known events, arrays of groups.
function clean(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  for (const k of EVENTS) if (Array.isArray(raw[k]) && raw[k].length) out[k] = raw[k];
  return Object.keys(out).length ? out : null;
}

module.exports = { hooks: { request: hooks.request, event: hooks.event, stepEnd: hooks.stepEnd, taskEnd: hooks.taskEnd, route: hooks.route }, clean, commandsFor, fire, _h: hooks };
