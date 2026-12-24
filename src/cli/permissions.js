'use strict';
// What Claude Code builders may run without asking. Headless runs cannot ask, so a command that needs approval is
// refused and the step ends blocked. After such a run the session shows the refused commands and offers to allow them
// (like Claude Code's own prompt); the rule is saved to dualcode.claudeAllowedTools and the task continues by itself.
// /permissions lists the rules and removes them.

// Tools whose first two words make a useful rule: "npm test", "git diff", not just "npm" or "git".
const TWO_WORD = new Set(['npm', 'npx', 'pnpm', 'yarn', 'bun', 'git', 'cargo', 'go', 'uv', 'pip', 'pip3', 'docker', 'make', 'deno', 'dotnet', 'gradle', 'mvn']);

const { validRule } = require('../profiles');

// Splits a shell line into its commands at &&, ||, ;, |, & and new lines, but never inside quotes, $( ), ( ) or { }:
// node -e "const a = 1; for (…) …" is one command, node, not three.
function commandsOf(line) {
  const s = String(line || ''), out = [];
  let cur = '', quote = '', depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) { cur += ch; if (ch === '\\' && quote === '"') { cur += s[++i] || ''; } else if (ch === quote) quote = ''; continue; }
    if (ch === '\\') { cur += ch + (s[++i] || ''); continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; cur += ch; continue; }
    if (ch === '(' || ch === '{') { depth++; cur += ch; continue; }
    if ((ch === ')' || ch === '}') && depth) { depth--; cur += ch; continue; }
    if (ch === '&' && (s[i - 1] === '>' || s[i + 1] === '>')) { cur += ch; continue; } // 2>&1, &> file
    if (!depth && (ch === ';' || ch === '|' || ch === '&' || ch === '\n')) { out.push(cur); cur = ''; if (s[i + 1] === ch && ch !== ';') i++; continue; }
    cur += ch;
  }
  out.push(cur);
  // A ( … ) or { …; } group: the commands inside it.
  return out.map(x => x.trim()).filter(Boolean).flatMap(x => /^\(.*\)$|^\{.*\}$/s.test(x) && !/^\$/.test(x) ? commandsOf(x.slice(1, -1).replace(/;\s*$/, '')) : [x]);
}

// The rule for one command, in Claude Code's --allowedTools syntax: "npm test" → Bash(npm test:*), "systemd-run …" →
// Bash(systemd-run:*). Leading VAR=value assignments are skipped. '' when the command has no plain name to allow.
function ruleForCommand(command) {
  const words = String(command || '').trim().replace(/^[({]+\s*/, '').split(/\s+/).filter(Boolean);
  // x=$(git rev-parse HEAD): the command is the one inside $( ).
  if (words.length && /^[A-Za-z_][A-Za-z0-9_]*=\$\(/.test(words[0])) { words[0] = words[0].replace(/^[^=]*=\$\(/, ''); if (!words[0]) words.shift(); }
  // Skip what comes before the command: VAR=value, a loop's do/then/else, !, time.
  while (words.length > 1 && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]) || ['do', 'then', 'else', '!', 'time'].includes(words[0]))) words.shift();
  if (!words.length || /^(for|while|until|if|elif|case|done|fi|esac|select|function)$/.test(words[0])) return '';
  const n = TWO_WORD.has(words[0]) && words[1] && /^[a-z][\w:-]*$/.test(words[1]) ? 2 : 1;
  const rule = 'Bash(' + words.slice(0, n).join(' ') + ':*)';
  return validRule(rule) ? rule : n === 2 && validRule('Bash(' + words[0] + ':*)') ? 'Bash(' + words[0] + ':*)' : '';
}
// The rules that allow one refused call. A chain (a && b | c; d) needs a rule for each command, as Claude Code checks each.
function rulesFor(d) {
  if (d.tool !== 'Bash') return validRule(d.tool) ? [d.tool] : [];
  const parts = commandsOf(d.command).map(ruleForCommand).filter(Boolean);
  return parts.length ? [...new Set(parts)] : ['Bash']; // nothing nameable: only "every shell command" covers it
}
const ruleFor = d => rulesFor(d)[0];
const plain = rule => (rule === 'Bash' ? 'every shell command' : /^Bash\((.*):\*\)$/.test(rule) ? '`' + RegExp.$1 + '` commands' : rule);

const PRESET = ['Bash(npm run:*)', 'Bash(npm test:*)', 'Bash(npx:*)', 'Bash(node:*)', 'Bash(pnpm:*)', 'Bash(yarn:*)', 'Bash(bun:*)',
  'Bash(python3:*)', 'Bash(pytest:*)', 'Bash(cargo:*)', 'Bash(go:*)', 'Bash(make:*)', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)'];

const interactive = ctx => !!ctx.pick || (!!ctx.stdin?.isTTY && typeof ctx.stdin.setRawMode === 'function');
const ask = (ctx, opts) => (ctx.pick || require('./picker').pick)({ stdin: ctx.stdin, stdout: ctx.stdout, c: ctx.c, ...opts });
const current = ctx => (ctx.conf.get('claudeAllowedTools') || []).filter(t => typeof t === 'string' && validRule(t));
const full = ctx => ctx.conf.get('fullAccess') === true;
const FULL_NOTE = 'Every builder runs any command, with no sandbox: Claude Code --dangerously-skip-permissions, Codex --dangerously-bypass-approvals-and-sandbox, Gemini and Qwen yolo. Plans and reviews stay read-only.';
// Turns full access on or off (asking first when turning it on). true when it is on afterwards.
async function setFull(ctx, on) {
  const c = ctx.c;
  if (on && interactive(ctx)) {
    const got = await ask(ctx, { title: 'Give builders full access?', rows: [
      { label: 'Yes, skip all permission checks', note: 'For every project, until you turn it off', value: true, tone: 'red' },
      { label: 'No', note: 'Keep asking before commands', value: false }], verbs: { enter: 'choose' }, hint: FULL_NOTE + ' Use it on projects you trust; turn it off in /permissions.' });
    if (!got?.row.value) return full(ctx);
  }
  ctx.save({ fullAccess: on }); ctx.reload();
  ctx.print([on ? c.red('  ⚠ ') + 'Full access is on' + c.gray(' · builders skip every permission check · /permissions turns it off') : c.green('  ✓ ') + 'Full access is off' + c.gray(' · builders ask again before commands')]);
  return on;
}
function allow(ctx, rules) {
  const now = current(ctx), add = rules.filter(r => !now.includes(r));
  if (add.length) { ctx.save({ claudeAllowedTools: [...now, ...add] }); ctx.reload(); }
  return add;
}

// After a run that ended blocked on refused calls. Resolves true when something was allowed (the caller resumes).
async function offer(ctx, denied, { resume = true } = {}) {
  const c = ctx.c, rules = [...new Set(denied.flatMap(rulesFor))].filter(r => !current(ctx).includes(r));
  const shown = denied.slice(0, 4).map(d => '    ' + c.gray(d.tool === 'Bash' ? '$ ' : d.tool + ' ') + require('./tui').truncate(d.command || '', (ctx.cols?.() || 100) - 8));
  ctx.print(['', '  ' + c.yellow('!') + ' ' + c.bold('A builder needed approval for ' + (denied.length === 1 ? 'this' : 'these') + ':'), ...shown,
    ...(denied.length > 4 ? [c.gray('    … and ' + (denied.length - 4) + ' more')] : []), '']);
  if (!rules.length) { ctx.print([c.gray('  It is allowed now. /resume continues the task.')]); return false; }
  if (!interactive(ctx)) { ctx.print([c.gray('  Allow it with /permissions, then /resume.')]); return false; }
  const rows = rules.slice(0, 6).map(r => ({ label: 'Allow ' + plain(r), note: r + ' · for builders in every project', value: [r], tone: 'green' }));
  if (rules.length > 1) rows.unshift({ label: 'Allow all of these', note: rules.join(', '), value: rules, tone: 'green' });
  rows.push({ label: 'Allow every shell command', note: 'Builders run any command without asking (Bash)', value: ['Bash'], tone: 'yellow' });
  rows.push({ label: 'Full access', note: 'Never ask again: builders skip every permission check (like --dangerously-skip-permissions)', value: 'full', tone: 'red' });
  rows.push({ label: 'Not now', note: resume ? 'The task stays open: /permissions, then /resume' : '/permissions allows it later', value: null });
  const got = await ask(ctx, { title: resume ? 'Allow it and continue?' : 'Allow it from now on?', rows, verbs: { enter: 'choose' },
    hint: 'Saved in ~/.dualcode/settings.json (claudeAllowedTools). Codex runs commands in its own sandbox and needs nothing here.' });
  if (!got?.row.value) { ctx.print([c.gray('  Not allowed. The task stays open; /resume after /permissions.')]); return false; }
  if (got.row.value === 'full') return (await setFull(ctx, true)) && (ctx.print([c.gray(resume ? '  Continuing the task.' : '  From the next task on.'), '']), true);
  const added = allow(ctx, got.row.value);
  ctx.print([c.green('  ✓ ') + 'Allowed ' + (added.length ? added.map(plain).join(', ') : 'already') + c.gray(resume ? ' · continuing the task' : ' · from the next task on'), '']);
  return true;
}

async function command(ctx) {
  const c = ctx.c;
  for (;;) {
    const rules = current(ctx);
    if (!interactive(ctx)) {
      ctx.print(['', '  ' + (full(ctx) ? c.red('Full access is on') + c.gray(' · builders skip every permission check') : c.gray('Full access is off · dualcode.fullAccess')), '  ' + c.bold('Claude Code builders may run'), ...(rules.length ? rules.map(r => '    ' + r) : [c.gray('    Only file edits: every command needs a rule.')]), '']);
      return;
    }
    const on = full(ctx);
    const rows = [{ group: 'Mode', label: on ? 'Full access is on' : 'Full access is off', current: on, tone: on ? 'red' : undefined,
      note: on ? '⏎ turns it off: builders ask again before commands' : '⏎ turns it on: builders skip every permission check, like --dangerously-skip-permissions', value: { full: !on } }];
    // The common dev tools are one row while all of them are allowed, so your own rules stand out.
    const presetOn = PRESET.every(r => rules.includes(r));
    if (presetOn) rows.push({ group: 'Allowed without asking', label: 'Common dev tools (' + PRESET.length + ')', note: 'npm, node, python3, cargo, go, make, git status/diff/log… · ⏎ removes them all', value: { removeAll: PRESET } });
    // Rules allowed one at a time pile up (grep, head, cut…). Read-only ones are one row; with full access on, all of them are.
    const own = rules.filter(r => !presetOn || !PRESET.includes(r));
    const READ = /^Bash\((?:cd|ls|cat|head|tail|grep|rg|find|cut|sort|uniq|wc|sed|awk|echo|printf|diff|file|stat|strings|sha1sum|sha256sum|md5sum|tree|pwd|which|git (?:show|ls-files|ls-tree|check-ignore|rev-parse|blame|branch|remote))(?::\*)?\)$/;
    const readOnly = own.filter(r => READ.test(r)), rest = own.filter(r => !READ.test(r));
    const group = presetOn ? 'Also allowed' : 'Allowed without asking';
    if (on && own.length > 3) rows.push({ group, label: 'Your rules (' + own.length + ')', note: 'not used while full access is on · ⏎ removes them all', value: { removeAll: own } });
    else {
      if (readOnly.length > 3) rows.push({ group, label: 'Read-only commands (' + readOnly.length + ')', note: readOnly.slice(0, 6).map(r => r.replace(/^Bash\((.*?)(?::\*)?\)$/, '$1')).join(', ') + '… · ⏎ removes them all', value: { removeAll: readOnly } });
      rows.push(...(readOnly.length > 3 ? rest : own).map(r => ({ group, label: plain(r), note: r + ' · ⏎ to remove', value: { remove: r } })));
    }
    const missing = PRESET.filter(r => !rules.includes(r));
    if (missing.length && !on) rows.push({ group: 'Add', label: 'Common dev tools', note: 'npm, npx, node, pnpm, yarn, bun, python3, pytest, cargo, go, make, git status/diff/log', value: { add: missing }, tone: 'green' });
    if (!rules.includes('Bash') && !on) rows.push({ group: 'Add', label: 'Every shell command', note: 'Builders run anything without asking', value: { add: ['Bash'] }, tone: 'yellow' });
    const got = await ask(ctx, { title: 'Permissions', rows, verbs: { enter: 'choose' },
      hint: on ? 'Full access is on: builders run everything without asking. Your rules apply again when you turn it off.'
        : 'What Claude Code builders may run without asking. Anything else is refused, and DualCode offers to allow it when that happens. File edits are always allowed inside the project.' });
    if (!got) return;
    const v = got.row.value;
    if ('full' in v) { await setFull(ctx, v.full); continue; }
    if (v.add) { allow(ctx, v.add); ctx.print([c.green('  ✓ ') + 'Allowed ' + (v.add.length > 2 ? 'the common dev tools' : v.add.map(plain).join(', '))]); continue; }
    if (v.removeAll) { ctx.save({ claudeAllowedTools: rules.filter(r => !v.removeAll.includes(r)) }); ctx.reload(); ctx.print([c.green('  ✓ ') + 'Removed ' + (v.removeAll === PRESET ? 'the common dev tools' : v.removeAll.length + ' rules')]); continue; }
    if (v.remove) { ctx.save({ claudeAllowedTools: rules.filter(r => r !== v.remove) }); ctx.reload(); ctx.print([c.green('  ✓ ') + 'Removed ' + plain(v.remove)]); }
  }
}

module.exports = { setFull, commandsOf, ruleFor, rulesFor, offer, command, PRESET };
