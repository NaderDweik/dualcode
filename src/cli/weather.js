'use strict';
// Opt-in weather for the sky scenes (setting `weather`: on). One small request to wttr.in at most every 30 minutes,
// cached in the global store under 'cli.weather'. now() never waits: it returns the cached kind and refreshes behind.

const TTL = 30 * 60 * 1000;
const kindOf = desc => {
  const d = String(desc || '').toLowerCase();
  return /thunder/.test(d) ? 'storm' : /snow|sleet|blizzard|ice pellets/.test(d) ? 'snow' : /rain|drizzle|shower/.test(d) ? 'rain' : /fog|mist|haze/.test(d) ? 'fog' : null;
};
let pending = null;
function now(store, { fetch: get = globalThis.fetch, at = Date.now() } = {}) {
  const c = store?.get?.('cli.weather', null);
  if ((!c || at - c.at > TTL) && !pending && get) {
    pending = get('https://wttr.in/?format=j1', { signal: AbortSignal.timeout?.(4000), headers: { 'user-agent': 'curl/8' } })
      .then(r => (r.ok ? r.json() : null))
      .then(j => { const desc = j?.current_condition?.[0]?.weatherDesc?.[0]?.value; try { store?.update?.('cli.weather', { at: Date.now(), kind: kindOf(desc), desc: desc || '' }); } catch {} })
      .catch(() => { try { store?.update?.('cli.weather', { at: Date.now(), kind: c?.kind || null, desc: c?.desc || '' }); } catch {} })
      .finally(() => { pending = null; });
  }
  return c?.kind || null;
}
module.exports = { now, kindOf, TTL };
