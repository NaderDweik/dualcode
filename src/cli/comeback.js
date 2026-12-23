'use strict';
// Comeback: a task waiting for a plan to reset continues even after you close DualCode. When the session ends with a
// task waiting, the OS is asked to run `dualcode resume -C <folder>` at the reset time:
//   Linux: a systemd user timer (systemd-run --on-calendar), else a detached waiter
//   macOS: a launchd agent · Windows: a scheduled task
// Opening DualCode in the folder first cancels it (the session continues the task itself). The resumed run sends a
// desktop notification when it finishes. "autoResume": false turns all of this off.
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const idOf = cwd => crypto.createHash('sha1').update(path.resolve(cwd)).digest('hex').slice(0, 12);
const dirOf = home => path.join(home, 'comeback');
const fileOf = (home, cwd) => path.join(dirOf(home), idOf(cwd) + '.json');
const has = (bin, env) => (env.PATH || '').split(path.delimiter).some(d => { try { return fs.statSync(path.join(d, bin)).isFile(); } catch { return false; } });
const pad = n => String(n).padStart(2, '0');
const local = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());

// The command that resumes the folder: this same DualCode (binary or node + script).
function command(cwd) {
  const script = require.main?.filename && /\.js$/.test(require.main.filename) ? [require.main.filename] : [];
  return [process.execPath, ...script, 'resume', '-C', path.resolve(cwd)];
}

function schedule({ cwd, at, home, env = process.env, platform = process.platform, run = cp.spawnSync, spawn = cp.spawn, argv = command(cwd) }) {
  cancel({ cwd, home, env, platform, run });
  const when = new Date(Math.max(at, Date.now() + 60000) + 30000); // a little after the reset, so the plan is really free
  const id = 'dualcode-resume-' + idOf(cwd);
  let how = null;
  if (platform === 'linux' && has('systemd-run', env)) {
    const r = run('systemd-run', ['--user', '--quiet', '--collect', '--unit', id, '--on-calendar', local(when), '--timer-property=AccuracySec=10s',
      '--working-directory', path.resolve(cwd), '--setenv=PATH=' + (env.PATH || ''), '--setenv=HOME=' + (env.HOME || os.homedir()),
      ...(env.DISPLAY ? ['--setenv=DISPLAY=' + env.DISPLAY] : []), ...(env.WAYLAND_DISPLAY ? ['--setenv=WAYLAND_DISPLAY=' + env.WAYLAND_DISPLAY] : []),
      ...(env.DBUS_SESSION_BUS_ADDRESS ? ['--setenv=DBUS_SESSION_BUS_ADDRESS=' + env.DBUS_SESSION_BUS_ADDRESS] : []),
      '--setenv=DUALCODE_COMEBACK=1', '--', ...argv], { encoding: 'utf8', timeout: 10000 });
    if (r && !r.error && r.status === 0) how = { kind: 'systemd', unit: id };
  } else if (platform === 'darwin') {
    const plist = path.join(env.HOME || os.homedir(), 'Library', 'LaunchAgents', 'com.dualcode.resume.' + idOf(cwd) + '.plist');
    const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>' +
      '<key>Label</key><string>com.dualcode.resume.' + idOf(cwd) + '</string><key>ProgramArguments</key><array>' + argv.map(a => '<string>' + esc(a) + '</string>').join('') + '</array>' +
      '<key>WorkingDirectory</key><string>' + esc(path.resolve(cwd)) + '</string><key>EnvironmentVariables</key><dict><key>PATH</key><string>' + esc(env.PATH || '') + '</string><key>DUALCODE_COMEBACK</key><string>1</string></dict>' +
      '<key>StartCalendarInterval</key><dict><key>Month</key><integer>' + (when.getMonth() + 1) + '</integer><key>Day</key><integer>' + when.getDate() + '</integer><key>Hour</key><integer>' + when.getHours() + '</integer><key>Minute</key><integer>' + when.getMinutes() + '</integer></dict></dict></plist>\n';
    try { fs.mkdirSync(path.dirname(plist), { recursive: true }); fs.writeFileSync(plist, xml); const r = run('launchctl', ['load', plist], { timeout: 10000 }); if (r && !r.error && r.status === 0) how = { kind: 'launchd', plist }; } catch {}
  } else if (platform === 'win32') {
    const q = s => "'" + String(s).replace(/'/g, "''") + "'";
    const ps = '$a = New-ScheduledTaskAction -Execute ' + q(argv[0]) + ' -Argument ' + q(argv.slice(1).map(a => (/\s/.test(a) ? '"' + a + '"' : a)).join(' ')) + ' -WorkingDirectory ' + q(path.resolve(cwd)) + ';' +
      '$t = New-ScheduledTaskTrigger -Once -At ([datetime]::Parse(' + q(when.toISOString()) + ')); Register-ScheduledTask -TaskName ' + q(id) + ' -Action $a -Trigger $t -Force | Out-Null';
    const r = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 20000 });
    if (r && !r.error && r.status === 0) how = { kind: 'schtasks', task: id };
  }
  if (!how) { // anywhere else: a detached waiter that sleeps until the reset (lives until logout or reboot)
    try {
      const child = spawn(argv[0], [...argv.slice(1), '--at', String(when.getTime())], { cwd, detached: true, stdio: 'ignore', env: { ...env, DUALCODE_COMEBACK: '1' } });
      child.on?.('error', () => {}); child.unref?.();
      if (child.pid) how = { kind: 'waiter', pid: child.pid };
    } catch {}
  }
  if (!how) return null;
  const rec = { cwd: path.resolve(cwd), at: when.getTime(), ...how };
  try { fs.mkdirSync(dirOf(home), { recursive: true }); fs.writeFileSync(fileOf(home, cwd), JSON.stringify(rec)); } catch {}
  return rec;
}

function pending({ cwd, home }) { try { return JSON.parse(fs.readFileSync(fileOf(home, cwd), 'utf8')); } catch { return null; } }

function cancel({ cwd, home, platform = process.platform, run = cp.spawnSync, self = false }) {
  const rec = pending({ cwd, home });
  if (!rec) return false;
  try {
    if (rec.kind === 'systemd' && !self) run('systemctl', ['--user', 'stop', rec.unit + '.timer'], { timeout: 10000 });
    else if (rec.kind === 'launchd') { run('launchctl', ['unload', rec.plist], { timeout: 10000 }); fs.rmSync(rec.plist, { force: true }); }
    else if (rec.kind === 'schtasks') run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Unregister-ScheduledTask -TaskName '" + rec.task + "' -Confirm:$false"], { timeout: 20000 });
    else if (rec.kind === 'waiter' && !self && rec.pid !== process.pid) { try { process.kill(rec.pid); } catch {} }
  } catch {}
  try { fs.rmSync(fileOf(home, cwd), { force: true }); } catch {}
  void platform;
  return true;
}

module.exports = { schedule, cancel, pending, command, idOf };
