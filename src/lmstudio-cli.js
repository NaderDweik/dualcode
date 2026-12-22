'use strict';
// Tiny bridge for LM Studio's OpenAI-compatible server: reads the prompt on stdin, prints the reply on stdout.
// Usage: node lmstudio-cli.js --model <id> [--url http://localhost:1234/v1]
let args = process.argv.slice(2);
const opt = n => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : ''; };
let base = (opt('url') || process.env.LMSTUDIO_URL || 'http://localhost:1234/v1').replace(/\/+$/, '');
async function main(argv) {
  if (argv) { args = argv; base = (opt('url') || process.env.LMSTUDIO_URL || 'http://localhost:1234/v1').replace(/\/+$/, ''); }
  let prompt = '';
  for await (const c of process.stdin) prompt += c;
  const res = await fetch(base + '/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: opt('model') || undefined, messages: [{ role: 'user', content: prompt }], stream: false }) });
  if (!res.ok) throw new Error('LM Studio answered ' + res.status + ' ' + (await res.text()).slice(0, 300));
  const data = await res.json();
  process.stdout.write(String(data.choices?.[0]?.message?.content || ''));
}
if (require.main === module) main().catch(e => { process.stderr.write('Could not reach LM Studio at ' + base + ': ' + (e.message || e) + '\n'); process.exit(1); });
module.exports = { base, main };
