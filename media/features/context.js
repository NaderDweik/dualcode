(function () {
  'use strict';
  DC.on('agent', entry => entry.cachedQuestion
    ? '<div class="cached-answer"><span>From an earlier answer · code unchanged</span><button class="link" data-dc="askAgain" data-id="' + DC.api.esc(entry.id) + '">Ask again</button></div>' : '');
  DC.on('action:askAgain', el => {
    DC.api.post({ type: 'askAgain', id: el.dataset.id });
    return true;
  });
})();
