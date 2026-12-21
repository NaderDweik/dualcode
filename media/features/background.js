// "Running in the background" banner with Stop, and the setting switch on the Team tab.
(function () {
  'use strict';
  const A = () => DC.api;
  DC.on('top', state => {
    const b = state.ext?.background;
    if (!b?.running) return '';
    return '<section class="bg-card" role="status"><span class="bg-dot" aria-hidden="true"></span><div class="bg-t"><b>Running in the background</b>' +
      '<span>Started ' + A().esc(A().ago ? A().ago(b.since) : '') + ' · you can close the editor. Reopen it to see the result.</span></div>' +
      '<button class="btn" type="button" data-dc="bg-stop">Stop</button></section>';
  });
  DC.on('team', state => {
    const b = state.ext?.background;
    if (!b) return '';
    return '<div class="section-head"><h2>Background runs</h2></div><div class="gd-team"><label class="gd-switch"><input type="checkbox" data-dc="bg-toggle"' + (b.on ? ' checked' : '') + '><span>Keep running when the editor closes</span></label>' +
      '<p class="gd-note">Each task runs in a separate process for this folder, with its own copy of the state in .dualcode/state/. It cannot ask questions, so a risky command stops it. Stop ends it and saves a checkpoint.</p></div>';
  });
  DC.on('action:bg-stop', () => { A().post({ type: 'stop' }); return true; });
  DC.on('action:bg-toggle', el => { A().post({ type: 'bgSetting', on: el.checked }); return true; });
})();
