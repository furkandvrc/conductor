'use strict';
// Finding and starting a worker's CLI the same way on macOS, Linux and Windows.
//
// On Windows a CLI is rarely a bare file: npm installs `copilot.cmd` and `copilot.ps1` (plus a
// `copilot` shell script for Git Bash that Windows cannot run), other installers ship `agy.exe`, and
// PowerShell install scripts may leave only a .ps1. So the PATH is searched
// with PATHEXT, and a .cmd is never started by name: Node refuses to spawn .cmd/.bat without a
// shell, and a shell would put the task text (passed as an argument to most workers) through
// cmd.exe, which mangles newlines and quotes and would run anything after a `&`. Instead, an npm
// shim is read and its real target started directly: the CLI's .js with this Node, or its .exe.
// Only a .cmd that is not an npm shim goes through cmd.exe, with every argument escaped.
const fs = require('fs');
const path = require('path');

const isFile = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const pathKey = env => Object.keys(env).find(k => k.toUpperCase() === 'PATH') || 'PATH';

// env with extra folders appended to its PATH, keeping the variable's own spelling (Path on Windows).
function withPath(env, extra) {
  const k = pathKey(env);
  return { ...env, [k]: [env[k] || '', ...extra].filter(Boolean).join(path.delimiter) };
}

function which(cmd, env = process.env, platform = process.platform) {
  if (!cmd) return null;
  const win = platform === 'win32';
  // PowerShell installers often leave only a .ps1 launcher; Windows' PATHEXT does not list it.
  const exts = win ? [...new Set([...String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map(e => e.toLowerCase()), '.ps1'])] : [''];
  const own = win && exts.includes(path.extname(cmd).toLowerCase());
  const cands = base => (own ? [base] : exts.map(e => base + e));
  const ok = p => {
    if (!isFile(p)) return false;
    if (win) return true;
    try { fs.accessSync(p, fs.constants.X_OK); return true; } catch { return false; }
  };
  if (/[\\/]/.test(cmd)) return cands(cmd).find(ok) || null;
  for (let d of String(env[pathKey(env)] || '').split(path.delimiter)) {
    d = d.trim().replace(/^"(.*)"$/, '$1');
    if (!d) continue;
    const hit = cands(path.join(d, cmd)).find(ok);
    if (hit) return hit;
  }
  return null;
}

// npm's cmd-shim ends in:  "%_prog%"  "%dp0%\node_modules\pkg\cli.js" %*   (or the .exe itself)
// npm's PowerShell shim:  & "$basedir/node$exe"  "$basedir/node_modules/pkg/cli.js" $args
function shimTarget(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  if (text.length > 64 * 1024) return null;
  const all = path.extname(file).toLowerCase() === '.ps1'
    ? [...text.matchAll(/"\$basedir[\\/]([^"$]+)"\s*\$args/gi)]
    : [...text.matchAll(/"%~?dp0%?\\([^"%]+)"\s*%\*/gi)];
  if (!all.length) return null;
  const target = path.join(path.dirname(file), ...all[all.length - 1][1].split(/[\\/]/));
  if (!isFile(target)) return null;
  const ext = path.extname(target).toLowerCase();
  if (ext === '.js' || ext === '.cjs' || ext === '.mjs') return { node: true, path: target };
  if (ext === '.exe') return { node: false, path: target };
  return null;
}

// cmd.exe quoting (as cross-spawn does it): quote for the program's own parser, then ^-escape
// cmd's metacharacters, twice for a batch file that passes %* on.
const META = /([()\][%!^"`<>&|;, *?])/g;
function escArg(arg, twice) {
  let a = String(arg).replace(/\r?\n/g, ' ');
  a = a.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"').replace(/(?=(\\+?)?)\1$/, '$1$1');
  a = `"${a}"`.replace(META, '^$1');
  return twice ? a.replace(META, '^$1') : a;
}

// → { file, args, options } to hand to spawn / spawnSync / execFile.
function command(cmd, args = [], env = process.env, platform = process.platform) {
  const file = which(cmd, env, platform) || cmd;
  if (platform !== 'win32') return { file, args, options: {} };
  const ext = path.extname(file).toLowerCase();
  if (ext !== '.cmd' && ext !== '.bat' && ext !== '.ps1') return { file, args, options: { windowsHide: true } };
  const t = shimTarget(file);
  if (t) return t.node ? { file: process.execPath, args: [t.path, ...args], options: { windowsHide: true } } : { file: t.path, args, options: { windowsHide: true } };
  // a PowerShell launcher of its own: PowerShell gets the arguments as they are, no cmd.exe involved
  if (ext === '.ps1') return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file, ...args], options: { windowsHide: true } };
  const line = [file.replace(META, '^$1'), ...args.map(a => escArg(a, true))].join(' ');
  return { file: env.ComSpec || env.COMSPEC || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], options: { windowsVerbatimArguments: true, windowsHide: true } };
}

// Windows keeps the user's and the machine's PATH in the registry. A process started before a CLI
// was installed (the dashboard, a long-lived terminal) still has the old PATH; read the current one.
let regCache = { t: 0, dirs: [] };
function registryPath(env = process.env) {
  if (Date.now() - regCache.t < 60e3) return regCache.dirs;
  const dirs = [];
  const expand = v => v.replace(/%([^%]+)%/g, (m, k) => { const key = Object.keys(env).find(x => x.toUpperCase() === k.toUpperCase()); return key ? env[key] : m; });
  for (const key of ['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment']) {
    try {
      const out = require('child_process').execFileSync('reg', ['query', key, '/v', 'Path'], { encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      const m = out.match(/^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/mi);
      if (m) dirs.push(...expand(m[1].trim()).split(';').filter(Boolean));
    } catch {}
  }
  regCache = { t: Date.now(), dirs };
  return dirs;
}

// Folders CLIs are commonly installed in but that are not always on the PATH of a background process.
function extraDirs(home, env = process.env, platform = process.platform) {
  if (platform === 'win32') {
    const W = path.win32, la = env.LOCALAPPDATA, ad = env.APPDATA;
    return [
      ...registryPath(env),
      ad && W.join(ad, 'npm'),                                  // npm install -g
      W.join(home, '.local', 'bin'),                            // Claude Code's and other native installers
      la && W.join(la, 'Microsoft', 'WinGet', 'Links'),         // winget
      W.join(home, 'scoop', 'shims'),                           // scoop
      la && W.join(la, 'pnpm'), W.join(home, '.bun', 'bin'),     // pnpm, bun
      W.join(home, '.opencode', 'bin'),                         // OpenCode's install script
      la && W.join(la, 'cursor-agent'), la && W.join(la, 'cursor-agent', 'bin'), // Cursor's install.ps1
      la && W.join(la, 'Programs', 'Antigravity', 'bin'), la && W.join(la, 'Programs', 'cursor', 'resources', 'app', 'bin'),
    ].filter(Boolean);
  }
  return ['/opt/homebrew/bin', '/usr/local/bin', path.join(home, '.local', 'bin')];
}

const forget = () => { regCache = { t: 0, dirs: [] }; };

module.exports = { which, command, withPath, extraDirs, registryPath, shimTarget, escArg, forget };
