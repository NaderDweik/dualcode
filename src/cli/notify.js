'use strict';
// Desktop notifications: a task finished, a plan waits for a yes, every plan is full, a comeback run is done.
// Inside a terminal, the terminal's own notification is used (it shows only when the window is not in front):
// OSC 777 (VTE: GNOME Terminal, Ptyxis, Tilix), OSC 9 (iTerm2, WezTerm, Ghostty, Windows Terminal), OSC 99 (kitty).
// Without one, or when DualCode runs in the background, the system's: notify-send, osascript, a Windows toast.
// "notify": "off" turns them off; "always" also uses the system one in a terminal.
const cp = require('node:child_process');

function terminalKind(env = process.env) {
  if (env.KITTY_WINDOW_ID || env.TERM === 'xterm-kitty') return 'kitty';
  if (env.VTE_VERSION && !env.TMUX) return 'vte';
  if (/iTerm|WezTerm|ghostty/i.test(env.TERM_PROGRAM || '') || env.WT_SESSION || env.TERM === 'xterm-ghostty') return 'osc9';
  return '';
}

const clean = s => String(s || '').replace(/[\x00-\x1f\x7f;]/g, ' ').slice(0, 240);

function osc(kind, title, body) {
  if (kind === 'vte') return '\x1b]777;notify;' + clean(title) + ';' + clean(body) + '\x07';
  if (kind === 'osc9') return '\x1b]9;' + clean(title) + ': ' + clean(body) + '\x07';
  if (kind === 'kitty') return '\x1b]99;i=dc:d=0;' + clean(title) + '\x1b\\\x1b]99;i=dc:d=1:p=body;' + clean(body) + '\x1b\\';
  return '';
}

function system(title, body, { platform = process.platform, spawn = cp.spawn } = {}) {
  const go = (bin, args) => { try { const p = spawn(bin, args, { stdio: 'ignore', detached: true }); p.on?.('error', () => {}); p.unref?.(); return true; } catch { return false; } };
  if (platform === 'darwin') return go('osascript', ['-e', 'display notification ' + JSON.stringify(String(body)) + ' with title ' + JSON.stringify(String(title))]);
  if (platform === 'win32') {
    const x = s => String(s).replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);
    const ps = "[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]>$null;$x=[Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]::new();" +
      "$x.LoadXml('<toast><visual><binding template=\"ToastGeneric\"><text>" + x(title) + "</text><text>" + x(body) + "</text></binding></visual></toast>');" +
      "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('DualCode').Show([Windows.UI.Notifications.ToastNotification]::new($x))";
    return go('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps]);
  }
  return go('notify-send', ['--app-name=DualCode', '--icon=utilities-terminal', String(title), String(body)]);
}

// write: the terminal stream (null when there is none). Returns how it was sent, or '' when it was not.
function notify(title, body, { setting = 'auto', env = process.env, write = null, platform, spawn } = {}) {
  if (setting === 'off' || setting === false || env.DUALCODE_NO_NOTIFY) return '';
  const kind = write ? terminalKind(env) : '';
  let how = '';
  if (kind) { try { write(osc(kind, title, body)); how = kind; } catch {} }
  if (!kind || setting === 'always') { if (system(title, body, { platform, spawn })) how = how ? how + '+system' : 'system'; }
  return how;
}

module.exports = { notify, osc, terminalKind, system };
