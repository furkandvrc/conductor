'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { which, command, withPath, escArg } = require('../lib/bin');

// npm's cmd-shim, as `npm install -g @github/copilot` writes it on Windows
const shim = rel => `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${rel}" %*\r\n`;

test('Windows: CLIs are found with their extension and npm shims run without cmd.exe', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cbin-'));
  try {
    fs.mkdirSync(path.join(d, 'node_modules', '@github', 'copilot'), { recursive: true });
    fs.writeFileSync(path.join(d, 'node_modules', '@github', 'copilot', 'npm-loader.js'), '');
    fs.writeFileSync(path.join(d, 'copilot'), '#!/bin/sh\n');         // the Git Bash script Windows cannot run
    fs.writeFileSync(path.join(d, 'copilot.cmd'), shim('node_modules\\@github\\copilot\\npm-loader.js'));
    fs.mkdirSync(path.join(d, 'node_modules', 'codex', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(d, 'node_modules', 'codex', 'bin', 'codex.exe'), '');
    fs.writeFileSync(path.join(d, 'codex.cmd'), shim('node_modules\\codex\\bin\\codex.exe'));
    fs.writeFileSync(path.join(d, 'agy.exe'), '');
    fs.writeFileSync(path.join(d, 'other.cmd'), '@echo off\r\nsomething.exe %*\r\n');
    const env = { Path: `${path.join(d, 'none')}${path.delimiter}${d}`, PATHEXT: '.COM;.EXE;.BAT;.CMD' };

    assert.strictEqual(which('copilot', env, 'win32'), path.join(d, 'copilot.cmd'));
    assert.strictEqual(which('agy', env, 'win32'), path.join(d, 'agy.exe'));
    assert.strictEqual(which('missing', env, 'win32'), null);

    const prompt = 'line one\nsay "hi" & del *';
    const c = command('copilot', ['-p', prompt], env, 'win32');
    assert.strictEqual(c.file, process.execPath);
    assert.deepStrictEqual(c.args, [path.join(d, 'node_modules', '@github', 'copilot', 'npm-loader.js'), '-p', prompt], 'the task text reaches the CLI untouched');

    const x = command('codex', ['exec'], env, 'win32');
    assert.strictEqual(x.file, path.join(d, 'node_modules', 'codex', 'bin', 'codex.exe'));

    // a .cmd that is not an npm shim goes through cmd.exe with every metacharacter escaped
    const o = command('other', [prompt], { ...env, ComSpec: 'C:\\Windows\\system32\\cmd.exe' }, 'win32');
    assert.strictEqual(o.file, 'C:\\Windows\\system32\\cmd.exe');
    assert.deepStrictEqual(o.args.slice(0, 3), ['/d', '/s', '/c']);
    assert.ok(o.options.windowsVerbatimArguments);
    assert.ok(!/[^^]&/.test(o.args[3].slice(1, -1).replace(/\^\^/g, '')), 'no bare & reaches cmd.exe');
    assert.ok(!o.args[3].includes('\n'));
    assert.strictEqual(escArg('a b'), '^"a^ b^"');

    // installed by a PowerShell script: only a .ps1 is there
    fs.mkdirSync(path.join(d, 'node_modules', 'qwen'), { recursive: true });
    fs.writeFileSync(path.join(d, 'node_modules', 'qwen', 'cli.js'), '');
    fs.writeFileSync(path.join(d, 'qwen.ps1'), '#!/usr/bin/env pwsh\n$basedir=Split-Path $MyInvocation.MyCommand.Definition -Parent\n& "$basedir/node$exe"  "$basedir/node_modules/qwen/cli.js" $args\n');
    fs.writeFileSync(path.join(d, 'cursor-agent.ps1'), '& "$PSScriptRoot\\versions\\1.0\\cursor-agent.exe" @args\n');
    assert.strictEqual(which('qwen', env, 'win32'), path.join(d, 'qwen.ps1'));
    assert.deepStrictEqual(command('qwen', ['-p', prompt], env, 'win32').args, [path.join(d, 'node_modules', 'qwen', 'cli.js'), '-p', prompt]);
    const ca = command('cursor-agent', ['-p', prompt], env, 'win32');
    assert.strictEqual(ca.file, 'powershell.exe');
    assert.deepStrictEqual(ca.args.slice(-3), [path.join(d, 'cursor-agent.ps1'), '-p', prompt]);
    assert.strictEqual(which('copilot', env, 'win32'), path.join(d, 'copilot.cmd'), '.cmd is preferred over .ps1');

    // withPath keeps Windows' own spelling of the variable
    const w = withPath({ Path: 'C:\\a' }, ['C:\\b']);
    assert.deepStrictEqual(Object.keys(w), ['Path']);
    assert.strictEqual(w.Path, `C:\\a${path.delimiter}C:\\b`);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('macOS / Linux: only executable files count and the command is run as is', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cbin-'));
  try {
    fs.writeFileSync(path.join(d, 'tool'), '#!/bin/sh\n', { mode: 0o755 });
    fs.writeFileSync(path.join(d, 'plain'), 'x', { mode: 0o644 });
    const env = { PATH: d };
    assert.strictEqual(which('tool', env, 'darwin'), path.join(d, 'tool'));
    assert.strictEqual(which('plain', env, 'darwin'), null);
    assert.deepStrictEqual(command('tool', ['-p', 'x'], env, 'linux'), { file: path.join(d, 'tool'), args: ['-p', 'x'], options: {} });
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
