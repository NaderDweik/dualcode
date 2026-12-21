(function () {
  'use strict';
  DC.on('usage', state => {
    const data = state.ext?.overhead;
    if (!data || !(data.files.length || data.project || data.codex)) return '';
    const { esc } = DC.api;
    const rows = data.files.map(({ name, tokens }) => `<div class="oh-file">
      <span class="oh-name">${esc(name)}</span>
      <span class="num">≈ ${esc(tokens.toLocaleString('en-US'))} tokens</span>
      <button class="link" data-dc="openInstruction" data-name="${esc(name)}" aria-label="Open ${esc(name)}">Open</button>
      ${tokens > 2000 ? '<div class="oh-tip">Trim it or move rarely used parts to a separate doc</div>' : ''}
    </div>`).join('');
    return `<div class="section-head oh-title"><h2>Sent with every turn</h2></div>
      <div class="overhead">${rows}<div class="oh-mcp">MCP servers · ${esc(data.project)} project · ${esc(data.codex)} Codex</div></div>`;
  });
  DC.on('action:openInstruction', el => {
    DC.api.post({ type: 'openInstruction', name: el.dataset.name });
    return true;
  });
})();
