'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { snapshotTree } = require('./continuity');
const { reviewWorkflow } = require('./review');

const exec = promisify(execFile);
const install = 'Install GitHub CLI from https://cli.github.com/ and sign in with gh auth login.';
const line = s => String(s || '').split(/\r?\n/)[0].trim();

function reference(input, type, command = false) {
  const text = String(input || '').trim();
  const url = text.match(/^https:\/\/github\.com\/([a-z0-9_.-]+\/[a-z0-9_.-]+)\/(issues|pull)\/([1-9]\d*)\/?(?:[?#]\S*)?(?=\s|$)/i);
  const id = text.match(command ? /^#?([1-9]\d*)$/ : /^#([1-9]\d*)(?=\s|$|:)/);
  if (id) return { number: id[1], rest: text.slice(id[0].length).replace(/^:\s*/, '').trim(), repo: [] };
  if (!url || url[2].toLowerCase() !== type || command && url[0] !== text) return null;
  return { number: url[3], rest: text.slice(url[0].length).trim(), repo: ['--repo', url[1]] };
}

function commitMessage(job, files) {
  const plan = job.workflow;
  const goal = line(plan?.goal || job.goal || plan?.summary).replace(/[.]+$/, '');
  const type = /^(fix|repair|resolve|correct|debug)\b/i.test(goal) ? 'fix'
    : /^(docs?|document)\b/i.test(goal) ? 'docs' : /^(test|refactor|perf|chore|style|build|ci)\b/i.exec(goal)?.[0].toLowerCase() || 'feat';
  const subject = (type + ': ' + goal.replace(/^(feat|fix|docs?|refactor|chore|test|perf|build|ci|style):\s*/i, '')).slice(0, 72).trimEnd();
  const details = [line(plan?.summary), ...(plan?.packages || []).map(p => line(p.goal)), ...files.map(f => f.status + ' ' + f.path)];
  return subject + '\n\n' + [...new Set(details.filter(Boolean))].map(d => '- ' + d).join('\n');
}

function taskEnd({ job, files, after, report }) {
  if (job.workflow?.pr) { report.pullRequest = job.workflow.pr.url; return; }
  if (job.workflow?.phase === 'blocked') return;
  if (job.source) report.issue = { number: job.source.number, title: job.source.title };
  if (!files.length && !after) return;
  report.shipping = {
    message: commitMessage(job, files), draft: !!after && job.mode === 'workflow',
    head: after?.head, hashes: files.map(f => after?.files[f.path]?.h),
    dirty: files.filter(f => job.baseline?.files[f.path]).map(f => f.path)
  };
}

function operations(run = exec, snapshot = snapshotTree) {
  async function call(cwd, bin, args) {
    try {
      const { stdout } = await run(bin, args, { cwd, windowsHide: true, timeout: 120000, maxBuffer: 16 << 20,
        env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' } });
      return stdout || '';
    } catch (e) {
      const output = (e.stdout || '') + (e.stderr || '') || e.message;
      const auth = bin === 'gh' && (e.code === 'ENOENT' || e.code === 4 || /auth login|not logged|authentication|HTTP 401|sign in|GH_TOKEN/i.test(output));
      throw Error((auth ? install + '\n' : '') + output);
    }
  }
  // Only a prompt that is just the reference ("#12", "Fix #12", an issue URL) is an issue; "#2 priority: …" is an ordinary task.
  async function request(ctx) {
    const { message, cwd } = ctx;
    const whole = /^(?:(?:fix(?:es)?|resolve[sd]?|close[sd]?)\s+)?(#[1-9]\d*|https:\/\/github\.com\/\S+)$/i.exec(String(message.prompt || '').trim());
    const ref = whole && reference(whole[1], 'issues', true);
    if (!ref) return;
    const { number, repo, rest } = ref;
    let info;
    try { info = JSON.parse(await call(cwd, 'gh', ['issue', 'view', number, '--json', 'title,body,comments,labels,url', ...repo])); }
    catch (e) { (ctx.notices ||= []).push('Could not read issue #' + number + ' from GitHub (' + String(e.message).replace(/\s+/g, ' ').trim().slice(0, 200) + '). Running the task as typed.'); return; }
    message.source = { number, title: info.title, url: info.url, body: info.body, labels: info.labels?.map(l => l.name), comments: info.comments?.map(c => c.body) };
    message.prompt = 'Fix #' + number + ': ' + info.title + (rest ? '\n' + rest : '');
    message.mode = 'workflow';
  }
  async function review(cwd, ref, cfg) {
    const { number, repo } = ref;
    const pr = JSON.parse(await call(cwd, 'gh', ['pr', 'view', number, '--json', 'title,body,url,baseRefName,headRefName', ...repo]));
    if (!reference(pr.url, 'pull', true)?.repo.length) throw Error('GitHub returned an invalid pull request URL.');
    const diff = await call(cwd, 'gh', ['pr', 'diff', number, ...repo]);
    if (!diff.trim()) throw Error('The pull request has no diff to review.');
    const prompt = 'Review PR #' + number + ': ' + pr.title;
    return { type: 'run', mode: 'workflow', prompt, workflow: reviewWorkflow(prompt, cfg, pr, diff) };
  }
  async function publish(cwd, entry, form) {
    if (form.action === 'comment' && reference(entry.pullRequest, 'pull', true)?.repo.length) {
      return call(cwd, 'gh', ['pr', 'comment', entry.pullRequest, '--body', entry.text]);
    }
    const draft = form.action === 'draft', { shipping, files } = entry;
    if (!shipping || !(draft ? shipping.draft : form.action === 'commit')) throw Error('Action unavailable for this report.');
    if (!files?.length) throw Error('There are no task changes to commit.');
    const paths = files.map(f => f.path);
    const { branch, message, title, body } = form;
    if (!message?.trim() || draft && (!title?.trim() || !body?.trim() || !/^[a-z0-9_][a-z0-9._/-]*$/i.test(branch || '')))
      throw Error('Enter a commit message and valid pull request details.');
    const git = (...args) => call(cwd, 'git', args);
    if (draft) await call(cwd, 'gh', ['auth', 'status']);
    const current = await snapshot(cwd, { write: false });
    if (!current || current.head !== shipping.head || paths.some((p, i) => !shipping.hashes[i] || current.files[p]?.h !== shipping.hashes[i]))
      throw Error('The repository or task files changed since this report. Review the changes in Source Control.');
    if (draft) await git('switch', '-c', branch);
    // Literal pathspecs also protect filenames containing globs or Git magic. --only leaves unrelated staged edits alone.
    await git('--literal-pathspecs', 'add', '-A', '--', ...paths);
    const output = await git('--literal-pathspecs', 'commit', '--only', '-m', message, '--', ...paths);
    if (!draft) return output;
    await git('push', '-u', 'origin', branch);
    return call(cwd, 'gh', ['pr', 'create', '--draft', '--head', branch, '--title', title, '--body', body]);
  }
  return { request, review, publish };
}

module.exports = { operations, reference, commitMessage, taskEnd };
