'use strict';
// Git and GitHub from the terminal: commit the last task (whole or one commit per package), a draft PR, a cheap
// read-only review of the branch for CI and the pre-push hook, merge-conflict tasks and a changelog draft.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const sh = (cwd, bin, args, run) => new Promise((resolve, reject) => {
  (run || execFile)(bin, args, { cwd, windowsHide: true, timeout: 60000, maxBuffer: 32 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' } },
    (e, out, err) => (e ? reject(Object.assign(Error(String(err || e.message).trim()), { code: e.code })) : resolve(String(out || ''))));
});
const git = (cwd, args, run) => sh(cwd, 'git', args, run);
const MAX_DIFF = 60000;

// The last report that has changes to ship.
function lastShippable(entries = [], { any = false } = {}) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.kind === 'user' && !e.quick && !any) return null; // a newer task started and shipped nothing
    if ((e.kind === 'result' || e.kind === 'changes') && e.shipping && e.files?.length) return e;
  }
  return null;
}

// One group per package, by the files the plan gave it; files no package named go in a last group.
function groups(entry, workflow) {
  const files = (entry.files || []).map(f => f.path), left = new Set(files), out = [];
  for (const p of workflow?.packages || []) {
    const mine = files.filter(f => left.has(f) && (p.files || []).some(x => f === x || f.startsWith(String(x).replace(/\/?$/, '/'))));
    if (!mine.length) continue;
    mine.forEach(f => left.delete(f));
    out.push({ subject: subject(p.goal), files: mine });
  }
  if (left.size) out.push({ subject: out.length ? 'chore: remaining changes' : String(entry.shipping?.message || '').split('\n')[0], files: [...left] });
  return out;
}
const subject = goal => {
  const g = String(goal || '').split(/\r?\n/)[0].trim().replace(/[.]+$/, '');
  const type = /^(fix|repair|resolve|correct)\b/i.test(g) ? 'fix' : /^(docs?|document)\b/i.test(g) ? 'docs' : /^(test|refactor|perf)\b/i.exec(g)?.[0].toLowerCase() || 'feat';
  return (type + ': ' + g.charAt(0).toLowerCase() + g.slice(1)).slice(0, 72).trimEnd();
};

async function commitGroups(cwd, list, run) {
  const made = [];
  for (const g of list) {
    await git(cwd, ['--literal-pathspecs', 'add', '-A', '--', ...g.files], run);
    await git(cwd, ['--literal-pathspecs', 'commit', '--only', '-m', g.subject, '--', ...g.files], run);
    made.push((await git(cwd, ['rev-parse', '--short', 'HEAD'], run)).trim() + ' ' + g.subject);
  }
  return made;
}

const slug = s => String(s || 'change').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'change';

// The base for a branch review: the upstream, else origin's default branch, else main/master.
async function base(cwd, want, run) {
  const tries = want ? [want] : ['@{upstream}', 'origin/HEAD', 'origin/main', 'origin/master', 'main', 'master'];
  for (const b of tries) {
    try { const mb = (await git(cwd, ['merge-base', 'HEAD', b], run)).trim(); if (mb) return { ref: b, sha: mb }; } catch {}
  }
  return null;
}
async function branchDiff(cwd, want, run) {
  const b = await base(cwd, want, run);
  const range = b ? [b.sha] : ['HEAD'];
  const files = (await git(cwd, ['diff', '--name-only', ...range], run)).split('\n').filter(Boolean);
  let diff = await git(cwd, ['diff', '--unified=3', ...range], run);
  const cut = diff.length > MAX_DIFF;
  if (cut) diff = diff.slice(0, MAX_DIFF);
  return { base: b?.ref || 'HEAD', files, diff, cut };
}
const ciPrompt = d => 'Review this change for real bugs before it is pushed. Use Read/Grep to check callers and context when the diff is not enough.\n' +
  'Report only problems that would break something or lose data, each with path:line and one sentence. Skip style and nits.\n' +
  'End with exactly one line: VERDICT: PASS (nothing blocking) or VERDICT: FAIL (at least one blocking bug).\n\n' +
  'Files (' + d.files.length + '): ' + d.files.slice(0, 60).join(', ') + (d.cut ? '\n(The diff is cut at ' + MAX_DIFF + ' characters.)' : '') + '\n\n```diff\n' + d.diff + '\n```';
function verdict(text) {
  const m = String(text || '').match(/VERDICT:\s*(PASS|FAIL)/gi);
  return m ? /FAIL/i.test(m[m.length - 1]) ? 'fail' : 'pass' : null;
}

const HOOK_MARK = '# dualcode pre-push review';
async function installHook(cwd, { remove = false, run } = {}) {
  const dir = path.resolve(cwd, (await git(cwd, ['rev-parse', '--git-path', 'hooks'], run)).trim());
  const file = path.join(dir, 'pre-push');
  const ours = fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(HOOK_MARK);
  if (remove) { if (ours) fs.unlinkSync(file); return { file, removed: ours }; }
  if (fs.existsSync(file) && !ours) return { file, exists: true };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, '#!/bin/sh\n' + HOOK_MARK + ' (skip once with DUALCODE_SKIP=1 git push)\n' +
    '[ -n "$DUALCODE_SKIP" ] && exit 0\ncommand -v dualcode >/dev/null 2>&1 || exit 0\nexec dualcode ci </dev/null\n', { mode: 0o755 });
  return { file, installed: true };
}

async function conflicts(cwd, run) {
  return (await git(cwd, ['diff', '--name-only', '--diff-filter=U'], run)).split('\n').filter(Boolean);
}
const resolvePrompt = files => 'Resolve the merge conflicts in ' + files.join(', ') + '. Read both sides of every conflict block, keep the intent of both ' +
  'changes, remove every conflict marker, and run the project checks. Do not commit. If a conflict needs a decision only a person can make, stop and say which.';

async function changelogPrompt(cwd, run) {
  let tag = '';
  try { tag = (await git(cwd, ['describe', '--tags', '--abbrev=0'], run)).trim(); } catch {}
  const log = (await git(cwd, ['log', '--no-merges', '--format=- %s', ...(tag ? [tag + '..HEAD'] : ['-50'])], run)).trim();
  if (!log) return null;
  return { tag, prompt: 'Add an entry at the top of CHANGELOG.md (create it if missing, keep its existing style) for the changes ' + (tag ? 'since ' + tag : 'below') +
    '. Group them under Added, Changed and Fixed, written for users in plain words, one line each; merge duplicates and leave out internal chores. ' +
    'Use "Unreleased" as the heading. Change no other file.\n\nCommits:\n' + log.slice(0, 20000) };
}

module.exports = { lastShippable, groups, subject, commitGroups, slug, base, branchDiff, ciPrompt, verdict, installHook, HOOK_MARK, conflicts, resolvePrompt, changelogPrompt, git };
