'use strict';
// Risky-command guard. Watches command events; on a match it stops the step and asks the user.
// The CLI may have already run the command when the event arrives, so Claude also gets --disallowedTools for the clearest patterns.
const path = require('node:path');
const KEY = cwd => 'guard:v1:' + cwd;
const SYSTEM_OK = new Set(['/dev/null', '/dev/stdout', '/dev/stderr', '/dev/stdin', '/dev/tty']);
// Claude deny patterns by rule, so an allowed rule is lifted from the deny list.
const DENY = { push: ['Bash(git push:*)'], rm: ['Bash(rm -rf:*)', 'Bash(rm -fr:*)'], sudo: ['Bash(sudo:*)'], reset: ['Bash(git reset --hard:*)'], clean: ['Bash(git clean -fd:*)', 'Bash(git clean -fdx:*)'], publish: ['Bash(npm publish:*)'] };
const RULES = { rm: 'Deletes files recursively outside the project', push: 'Publishes commits with git push', reset: 'Discards work with git reset --hard', clean: 'Deletes untracked files with git clean', pipe: 'Runs a downloaded script (curl or wget piped to a shell)', chmod: 'Opens permissions with chmod -R 777', sudo: 'Runs with administrator rights', outside: 'Writes or deletes outside the workspace', dd: 'Writes raw data to a device or file with dd', mkfs: 'Formats a disk with mkfs', publish: 'Publishes a package', docker: 'Removes Docker data with docker system prune', kill: 'Force-kills a process DualCode did not start' };

function words(s) {
  const out = []; let cur = '', q = '', has = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = ''; else if (c === '\\' && q === '"' && i + 1 < s.length) cur += s[++i]; else cur += c; }
    else if (c === '"' || c === "'") { q = c; has = true; }
    else if (c === '\\' && i + 1 < s.length) { cur += s[++i]; has = true; }
    else if (/\s/.test(c)) { if (cur || has) out.push(cur); cur = ''; has = false; }
    else cur += c;
  }
  if (cur || has) out.push(cur);
  return out;
}
// Split on ; && || | & and newlines outside quotes.
function segments(s) {
  const out = []; let cur = '', q = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { cur += c; if (c === q) q = ''; else if (c === '\\' && q === '"') cur += s[++i] || ''; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '\\') { cur += c + (s[++i] || ''); continue; }
    if (c === ';' || c === '\n' || c === '|' || (c === '&' && s[i + 1] !== '>' && s[i - 1] !== '>')) { out.push(cur); cur = ''; if (s[i + 1] === c && c !== ';' && c !== '\n') i++; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map(x => x.trim()).filter(Boolean);
}
const home = () => process.env.HOME || '/home';
function outside(p, roots, cwd) {
  if (!p || SYSTEM_OK.has(p)) return false;
  if (/^\$\{?[A-Za-z_]/.test(p) && !/^\$\{?HOME\b/.test(p)) return false; // unknown variable: cannot judge
  let a = p.replace(/^\$\{?HOME\}?(?=\/|$)/, home()).replace(/^~(?=\/|$)/, home());
  if (!path.isAbsolute(a) && !/\.\./.test(a)) return false;
  a = path.resolve(cwd, a);
  return !roots.some(r => a === r || a.startsWith(r.replace(/\/$/, '') + '/'));
}
const WRITE_ALL = new Set(['rm', 'rmdir', 'mv', 'tee', 'touch', 'mkdir', 'truncate', 'chmod', 'chown', 'unlink', 'shred']);
const WRITE_LAST = new Set(['cp', 'install', 'ln']);

// Returns { rule, why } for the first risky part of a command, or null.
function check(command, { cwd = process.cwd(), roots = [] } = {}) {
  const all = [cwd, ...roots, '/tmp'].map(r => path.resolve(r));
  const text = String(command || '');
  const hit = (rule, extra = '') => ({ rule, why: RULES[rule] + extra });
  if (/\b(curl|wget)\b[^|;&\n]*\|\s*(sudo\s+(-\S+\s+)*)?(ba|z|da|k)?sh\b/.test(text)) return hit('pipe');
  for (const seg of segments(text)) {
    const w = words(seg);
    while (w[0] && (/^[A-Za-z_]\w*=/.test(w[0]) || ['env', 'command', 'nohup', 'time', 'exec'].includes(w[0]))) w.shift();
    if (!w.length) continue;
    const cmd = path.basename(w[0]);
    if (cmd === 'sudo' || cmd === 'doas') return hit('sudo');
    if (['bash', 'sh', 'zsh'].includes(cmd) && w.includes('-c')) { const inner = w[w.indexOf('-c') + 1]; const r = inner && check(inner, { cwd, roots }); if (r) return r; continue; }
    const args = w.slice(1), flags = args.filter(a => /^-[A-Za-z0-9-]/.test(a)), pos = args.filter(a => !/^-[A-Za-z0-9-]/.test(a));
    if (cmd === 'git') {
      let i = 0; while (args[i] && args[i].startsWith('-')) i += /^-[cC]$/.test(args[i]) ? 2 : 1; // git -C dir push
      const sub = args[i], rest = args.slice(i + 1);
      if (sub === 'push') return hit('push', rest.some(a => /^(--force|-f|--force-with-lease)$/.test(a)) ? ' (force)' : '');
      if (sub === 'reset' && rest.includes('--hard')) return hit('reset');
      if (sub === 'clean' && rest.some(a => /^-[a-z]*f/.test(a) || a === '--force')) return hit('clean');
      continue;
    }
    if (cmd === 'rm' && (flags.some(f => /^-[a-zA-Z]*[rR]/.test(f) || f === '--recursive'))) {
      const bad = pos.find(p => p === '/' || p === '/*' || p === '~' || p === '$HOME' || outside(p, all, cwd));
      if (bad) return hit('rm', ': ' + bad);
    }
    if (cmd === 'chmod' && flags.some(f => /^-[a-zA-Z]*R/.test(f)) && args.some(a => /^(0?777|a\+rwx)$/.test(a))) return hit('chmod');
    if (cmd === 'dd' && args.some(a => a.startsWith('of=') && (a.startsWith('of=/dev/') || outside(a.slice(3), all, cwd)))) return hit('dd');
    if (/^mkfs(\.\w+)?$/.test(cmd)) return hit('mkfs');
    if (/^(npm|pnpm|yarn|bun)$/.test(cmd) && args[0] === 'publish') return hit('publish');
    if (cmd === 'docker' && args[0] === 'system' && args[1] === 'prune') return hit('docker');
    if (cmd === 'kill' && flags.some(f => /^-(9|KILL|SIGKILL)$/i.test(f)) && pos.some(p => /^\d+$/.test(p))) return hit('kill');
    if ((cmd === 'pkill' || cmd === 'killall') && flags.some(f => /^-(9|KILL|SIGKILL)$/i.test(f))) return hit('kill');
    const targets = WRITE_ALL.has(cmd) ? pos : WRITE_LAST.has(cmd) ? pos.slice(-1) : [];
    const o = targets.find(p => outside(p, all, cwd));
    if (o) return hit('outside', ': ' + o);
  }
  for (const m of text.matchAll(/(?:^|[^<>&\d])\d?>>?\s*([^\s;|&<>]+)/g)) { const t = m[1].replace(/^["']|["']$/g, ''); if (outside(t, all, cwd)) return hit('outside', ': ' + t); }
  return null;
}

// Claude deny patterns, minus the rules the user allowed (allowed commands lift the rules they match).
const denyList = (lifted = []) => Object.entries(DENY).filter(([r]) => !lifted.includes(r)).flatMap(([, v]) => v);

let ctx = null;
const pending = new Map(); // home -> { id, command, why, profile, stepId, job, resolve }
const saved = (store, cwd) => { const s = store.get(KEY(cwd), {}); return { allow: Array.isArray(s.allow) ? s.allow : [] }; };
const cmdKey = c => String(c || '').replace(/\s+/g, ' ').trim();

function lifted(store, cwd, job) {
  const cmds = [...saved(store, cwd).allow, ...(job?.guardAllowed || []).map(a => a.cmd)];
  return [...new Set(cmds.map(c => check(c, { cwd, roots: [cwd] })?.rule).filter(Boolean))];
}

function onCommand(c) {
  if (c.type !== 'command' || c.cfg?.guard === false) return;
  const command = cmdKey(c.data?.command), home = c.home || c.cwd;
  if (!command) return;
  const m = check(command, { cwd: c.cwd, roots: [home] });
  if (!m) return;
  if (saved(c.store, home).allow.includes(command)) return;
  const once = (c.job.guardAllowed || []).findIndex(a => a.cmd === command);
  if (once >= 0) { c.job.guardAllowed.splice(once, 1); return; }
  const profile = c.job.pending?.[c.step.id]?.profile || '';
  let resolve; const decision = new Promise(r => { resolve = r; });
  if (!c.halt(decision)) return;
  c.log({ kind: 'notice', warn: true, profile, text: 'Command guard stopped the step. Command: ' + command.slice(0, 300) + ' · Why: ' + m.why + '.' });
  if (!ctx) { resolve('stop'); return; } // no one to ask (background run)
  pending.set(home, { id: 'g' + Date.now().toString(36), command, why: m.why, profile, stepId: c.step.id, job: c.job, resolve });
  ctx.pushState?.();
}

function decide(m, c = ctx) {
  const root = c.root(), p = pending.get(root);
  if (!p || (m.id && m.id !== p.id)) return;
  const label = { once: 'Allowed once', always: 'Allowed for this project', stop: 'Stopped the task' }[m.choice];
  if (!label) return;
  pending.delete(root);
  if (m.choice === 'always') edit(root, a => (a.includes(p.command) ? a : a.concat(p.command)), c);
  if (m.choice !== 'stop') (p.job.guardAllowed = p.job.guardAllowed || []).push({ cmd: p.command, step: p.stepId });
  c.engine.addLog(root, { kind: 'notice', warn: m.choice === 'stop', text: 'Command guard: ' + label + '. ' + p.command.slice(0, 200) });
  p.resolve(m.choice === 'stop' ? 'stop' : 'allow');
}
const edit = (root, fn, c = ctx) => c.engine.store.update(KEY(root), { allow: fn(saved(c.engine.store, root).allow).slice(-100) });

module.exports = {
  check, denyList, words, segments, decide, RULES, _reset() { ctx = null; pending.clear(); },
  activate(c) {
    if (!c?.context || !c?.vscode) return;
    ctx = c;
  },
  hooks: {
    event: onCommand,
    route(c) {
      if (c.cfg?.guard === false || c.profile.cli !== 'claude') return;
      c.profile = { ...c.profile, disallowedTools: denyList(lifted(c.store, c.cwd, c.job)) };
    },
    prompt(c) {
      const a = (c.job.guardAllowed || []).filter(x => x.step === c.step.id);
      if (a.length && c.cfg.guard !== false) c.text += '\n\nThe user allowed: ' + a.map(x => x.cmd).join(' ; ') + '\nYou may run it now.';
    },
    view({ view, cwd }) {
      let enabled = true;
      try { enabled = ctx?.vscode.workspace.getConfiguration('dualcode').get('guard') !== false; } catch {}
      if (pending.has(cwd) && !ctx?.engine.live(cwd)) pending.delete(cwd);
      const q = pending.get(cwd);
      view.ext.guard = { enabled, allow: cwd && ctx ? saved(ctx.engine.store, cwd).allow : [], pending: q ? { id: q.id, command: q.command, why: q.why, profile: q.profile } : null };
    }
  },
  messages: {
    guardDecide: (m, c) => decide(m, c),
    guardAllow: async (m, c) => { const cmd = cmdKey(m.command).slice(0, 500); if (!cmd) return; await edit(c.root(), a => (a.includes(cmd) ? a : a.concat(cmd)), c); c.pushState(); },
    guardRemove: async (m, c) => { await edit(c.root(), a => a.filter(x => x !== m.command), c); c.pushState(); },
    guardToggle: async (m, c) => { await c.vscode.workspace.getConfiguration('dualcode').update('guard', !!m.on, c.vscode.ConfigurationTarget.Global); c.pushState(); }
  }
};
