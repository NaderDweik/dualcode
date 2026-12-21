'use strict';
// Steer a running task: notes queue on the job and ride along with the next step that runs for that package
// (or for any package, when the note is for the whole team). "Apply now" restarts just that package's current step.
const MAX_NOTES = 20;
let ctx = null;

const pending = (job, step) => (job?.notes || []).filter(n => !n.done && (n.index == null ? !n.sent || n.sent === step.id : n.index === step.index));

function deliver({ step, profile, job, text }, c = ctx) {
  const due = pending(job, step);
  if (!due.length) return;
  const note = '\n\nNotes from the user (follow them):\n' + due.map(n => '- ' + n.text).join('\n');
  const fresh = due.filter(n => n.sent !== step.id);
  for (const n of due) n.sent = step.id;
  if (fresh.length) c?.engine.addLog(c.root(), { kind: 'notice', profile: profile.id, text: 'Note delivered to ' + (profile.label || profile.id) + (fresh.length > 1 ? ' (' + fresh.length + ' notes)' : '') });
  return note;
}

function queue(m, c = ctx) {
  const root = c.root(), job = root && c.engine.live(root);
  const text = String(m?.text || '').trim().slice(0, 2000);
  if (!text) return;
  if (!job) return c.post('toast', { text: 'No task is running. Start a new one instead.' });
  const index = Number.isInteger(m.index) && job.workflow?.packages[m.index] ? m.index : null;
  job.notes = (job.notes || []).filter(n => !n.done).concat({ text, index, at: Date.now() }).slice(-MAX_NOTES);
  const where = index == null ? 'the team' : 'package ' + (index + 1);
  c.engine.addLog(root, { kind: 'notice', text: 'Note queued for ' + where + ': ' + text.slice(0, 160) + (text.length > 160 ? '…' : '') });
  if (m.apply && index != null) {
    const who = c.engine.restartStep(root, index);
    c.engine.addLog(root, { kind: 'notice', text: who ? 'Restarting package ' + (index + 1) + ' with your note.' : 'Package ' + (index + 1) + ' is not running right now, so the note waits for its next step.' });
  }
}

module.exports = {
  deliver, queue,
  activate(c) { ctx = c; },
  hooks: {
    prompt(c) { const note = deliver(c); if (note) c.text += note; },
    result({ step, job, result }) { if (result.ok) for (const n of job.notes || []) if (n.sent === step.id) n.done = Date.now(); },
    view({ view, cwd }) {
      const job = (cwd && ctx?.engine.live(cwd)) || null;
      view.ext.steer = { notes: (job?.notes || []).filter(n => !n.done).map(n => ({ index: n.index, text: n.text, sent: !!n.sent })) };
    }
  },
  messages: { steer: (m, c) => queue(m, c) }
};
