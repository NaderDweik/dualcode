// Dev-only: shared setup for scripts/preview.js and scripts/demo.js (theme variables + a page that hosts the real panel files).
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const media = path.join(__dirname, '..', 'media');
const THEMES = {
  dark: { bg: '#181818', vars: { foreground: '#cccccc', descriptionForeground: '#9d9d9d', 'editor-background': '#1f1f1f', 'sideBar-background': '#181818',
    'input-background': '#313131', 'input-border': '#3c3c3c', 'input-foreground': '#cccccc', 'input-placeholderForeground': '#989898',
    'button-background': '#0078d4', 'button-foreground': '#ffffff', 'button-hoverBackground': '#026ec1', focusBorder: '#0078d4',
    'progressBar-background': '#0078d4', 'textLink-foreground': '#4daafc', errorForeground: '#f85149', 'editorWarning-foreground': '#cca700',
    'testing-iconPassed': '#73c991', 'textCodeBlock-background': '#2b2b2b', 'dropdown-background': '#313131', 'dropdown-foreground': '#cccccc',
    'notifications-background': '#1f1f1f', 'notifications-foreground': '#cccccc' } },
  light: { bg: '#f8f8f8', vars: { foreground: '#3b3b3b', descriptionForeground: '#717171', 'editor-background': '#ffffff', 'sideBar-background': '#f8f8f8',
    'input-background': '#ffffff', 'input-border': '#cecece', 'input-foreground': '#3b3b3b', 'input-placeholderForeground': '#767676',
    'button-background': '#005fb8', 'button-foreground': '#ffffff', 'button-hoverBackground': '#0258a8', focusBorder: '#005fb8',
    'progressBar-background': '#005fb8', 'textLink-foreground': '#005fb8', errorForeground: '#e51400', 'editorWarning-foreground': '#bf8803',
    'testing-iconPassed': '#388a34', 'textCodeBlock-background': '#f2f2f2', 'dropdown-background': '#ffffff', 'dropdown-foreground': '#3b3b3b',
    'notifications-background': '#ffffff', 'notifications-foreground': '#3b3b3b' } }
};

const harness = (theme, extraCss = '') => `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
:root{${Object.entries(THEMES[theme].vars).map(([k, v]) => `--vscode-${k}:${v}`).join(';')};--vscode-font-family:-apple-system,"Segoe UI",Inter,"Helvetica Neue",Arial,sans-serif;--vscode-editor-font-family:"SF Mono",Menlo,"DejaVu Sans Mono",monospace}
html,body{background:${THEMES[theme].bg}}${extraCss}</style><link rel="stylesheet" href="panel.css">${featureFiles('.css').map(f => `<link rel="stylesheet" href="${f}">`).join('')}</head><body>
${fs.readFileSync(path.join(media, 'panel.html'), 'utf8').split('<body>')[1].split('{{FEATURES}}')[0].split('<script')[0]}
<script>window.acquireVsCodeApi=()=>({postMessage:m=>{window.__sent=(window.__sent||[]).concat(m)},getState:()=>window.__ui||null,setState:()=>{}});</script>
${['dc.js', ...featureFiles('.js')].map(f => `<script src="${f}"></script>`).join('')}<script src="team.js"></script><script src="panel.js"></script></body></html>`;
// Same order as the extension: every file in media/features by name.
function featureFiles(ext) { try { return fs.readdirSync(path.join(media, 'features')).filter(f => f.endsWith(ext)).sort().map(f => 'features/' + f); } catch { return []; } }


module.exports = { THEMES, harness, media };
