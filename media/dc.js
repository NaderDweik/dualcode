// Feature bus for the panel. Loaded first; feature scripts in media/features/ register hooks, panel.js calls them.
// DC.html(point, ...args) joins the HTML every hook returns; DC.emit(event, ...args) notifies; DC.api is filled by panel.js.
(function () {
  'use strict';
  const hooks = {};
  const safe = (fn, args) => { try { return fn(...args); } catch (e) { console.error('[dualcode feature]', e); return ''; } };
  window.DC = {
    api: null,
    on(point, fn) { (hooks[point] = hooks[point] || []).push(fn); },
    html(point, ...args) { return (hooks[point] || []).map(fn => safe(fn, args) || '').join(''); },
    emit(point, ...args) { let handled = false; for (const fn of hooks[point] || []) if (safe(fn, args) === true) handled = true; return handled; }
  };
})();
