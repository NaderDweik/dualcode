'use strict';
// `dualcode demo`: a 30-second tour of one team task, played from a script. No model calls, no files changed, no
// sign-in needed, so a new user sees what a run looks like before connecting anything.
// `dualcode demo --cast file.cast` writes the same tour as an asciinema recording for a README or a launch post.
const PROFILES = [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }, { id: 'haiku', label: 'Claude Haiku' }];

function script(t0 = Date.parse('2026-12-24T09:00:00Z')) {
  let t = t0;
  const at = ms => (t += ms);
  const packages = [
    { goal: 'Add rate limiting to the /api/login route: 5 tries per minute per IP, then 429 with Retry-After', files: ['src/routes/login.js', 'src/lib/limiter.js'], checkCommand: 'npm test', by: 'codex', kind: 'feature' },
    { goal: 'Tests for the limiter: the 6th try is refused, the window resets, other IPs are not affected', files: ['test/limiter.test.js'], checkCommand: 'npm test', by: 'haiku', kind: 'test' }
  ];
  return [
    { kind: 'user', t: at(0), text: 'add rate limiting to login, 5 tries a minute, with tests' },
    { kind: 'route', t: at(900), phase: 'plan', role: 'lead', profile: 'claude', text: 'lead · 22% of Weekly, All models' },
    { kind: 'plan', t: at(6200), packages, complexity: 'medium', text: 'An in-memory sliding window keyed by IP is enough here: the app runs as one process (see `src/server.js`).' },
    { kind: 'route', t: at(700), phase: 'work', index: 0, profile: 'codex', text: 'builder · fastest for feature work' },
    { kind: 'notice', t: at(9000), text: 'Check: npm test passed (12 tests, 1.4 s)' },
    { kind: 'route', t: at(600), phase: 'review', index: 0, profile: 'claude', text: 'a different vendor checks the work' },
    { kind: 'notice', t: at(5200), text: 'Review 1 passed: Retry-After is set in seconds, the limiter is reset between tests' },
    { kind: 'route', t: at(600), phase: 'work', index: 1, profile: 'haiku', text: 'builder · small test package' },
    { kind: 'notice', t: at(5800), text: 'Proof: the new tests fail on the old code, so they test the change' },
    { kind: 'route', t: at(600), phase: 'review', index: 1, profile: 'claude', text: 'reviewer' },
    { kind: 'result', t: at(4400), text: 'Login now allows 5 tries per IP per minute. The 6th gets **429 Too Many Requests** with a `Retry-After` header. The limiter lives in `src/lib/limiter.js` and can be reused for other routes.',
      firstLook: '`src/lib/limiter.js`: the window is 60 s and is kept in memory, so it resets on restart.',
      confidence: { level: 'high', text: 'High confidence: checks ran, both reviews passed first time, the tests were proved against the old code.' },
      files: [{ path: 'src/lib/limiter.js', status: 'added', added: 38, removed: 0 }, { path: 'src/routes/login.js', added: 9, removed: 2 }, { path: 'test/limiter.test.js', status: 'added', added: 54, removed: 0 }],
      why: { 'src/lib/limiter.js': packages[0].goal.split(':')[0], 'src/routes/login.js': packages[0].goal.split(':')[0], 'test/limiter.test.js': 'Tests for the limiter' } }
  ];
}

const record = () => { const entries = script(); return { v: 1, id: 'demo', at: entries[0].t, goal: entries[0].text, entries }; };

async function play({ print, c, cols = 100, renderEntry, sleep = ms => new Promise(r => setTimeout(r, ms)), speed = 4 }) {
  const label = id => PROFILES.find(p => p.id === id)?.label || id;
  const steps = require('./replay').timeline(script(), { speed, min: 250, max: 1600 });
  print(['', c.gray('  A tour of one team task. Nothing runs and nothing changes; this is a recording.'), '']);
  let last = 0;
  for (const s of steps) {
    await sleep(s.at - last); last = s.at;
    const lines = s.entry.kind === 'user' ? [c.bold(c.blue('❯ ') + s.entry.text)] : renderEntry(s.entry, { color: true, label, cols });
    print(lines);
  }
  print(['', c.gray('  That is the whole loop: plan → build → check → review, each step on the plan that suits it.'), c.gray('  ') + c.accent('dualcode connect') + c.gray(' adds your own subscriptions; then type a task.'), '']);
}

module.exports = { script, record, play, PROFILES };
