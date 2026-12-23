'use strict';
// Your own status line, as in Claude Code: "statusLine": { "type": "command", "command": "~/bin/status.sh" } (or just
// the command as a string). It gets the session as JSON on stdin (cwd, model, mode, tokens, version) and its first line
// of output is shown in the status bar under the input. It runs in the background at most every 3 seconds, with a
// 2 second time limit, so a slow script never slows typing. ANSI colours in its output are kept.
const cp = require('node:child_process');

function create({ setting, cwd, spawn = cp.spawn, every = 3000, now = Date.now }) {
  const command = typeof setting === 'string' ? setting : setting && typeof setting.command === 'string' ? setting.command : '';
  const st = { text: '', at: 0, busy: false };
  if (!command.trim()) return { text: () => '', command: '' };
  const refresh = input => {
    if (st.busy || now() - st.at < every) return;
    st.busy = true; st.at = now();
    let out = '', child;
    const done = () => { st.busy = false; };
    try { child = spawn(process.platform === 'win32' ? 'cmd.exe' : '/bin/sh', process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-c', command], { cwd, stdio: ['pipe', 'pipe', 'ignore'] }); }
    catch { done(); return; }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 2000);
    child.stdout?.on('data', d => { if (out.length < 4000) out += d; });
    child.on('error', () => { clearTimeout(timer); done(); });
    child.on('close', code => {
      clearTimeout(timer); done();
      if (code === 0) st.text = out.split('\n')[0].replace(/[\x00-\x08\x0b-\x1a\x1c-\x1f\x7f]/g, '').replace(/\x1b(?!\[[0-9;]*m)/g, '').slice(0, 300);
    });
    child.stdin?.on('error', () => {});
    try { child.stdin.end(JSON.stringify({ hook_event_name: 'Status', cwd, workspace: { current_dir: cwd }, ...input })); } catch {}
  };
  return { command, text: input => { refresh(input); return st.text; } };
}

module.exports = { create };
