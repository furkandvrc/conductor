'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const ASO = require('../dashboard/lib/aso');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'conductor-aso-'));
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(e => e ? reject(e) : resolve(port)); });
});

test('ASO daily scheduler due times use local calendar days', () => {
  const d = s => new Date(s);
  assert.equal(ASO.isDue(d('2025-03-02T09:29:00'), '09:30', null), false);
  assert.equal(ASO.isDue(d('2025-03-02T09:30:00'), '09:30', '2025-03-01T11:00:00'), true);
  assert.equal(ASO.isDue(d('2025-03-02T10:00:00'), '09:30', '2025-03-02T09:35:00'), false);
  assert.equal(ASO.isDue(d('2025-03-02T10:00:00'), '09:30', null), true);
  assert.equal(ASO.isDue(d('2025-03-02T00:10:00'), '23:30', '2025-03-01T22:00:00'), false);
});

test('ASO lock removes dead and over-age processes', () => {
  const dir = tmp(), lock = path.join(dir, 'daily.lock');
  fs.writeFileSync(lock, JSON.stringify({ pid: 99999999, started_at: new Date().toISOString() }));
  assert.equal(ASO.readLock(dir).running, false);
  assert.equal(fs.existsSync(lock), false);
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, started_at: new Date(Date.now() - 4 * 60 * 60e3).toISOString() }));
  assert.equal(ASO.readLock(dir).running, false);
  assert.equal(fs.existsSync(lock), false);
});

test('ASO daily settings validate local time, command path, and types', () => {
  const valid = { statusPath: '/tmp/status.json', dailyEnabled: true, dailyTime: '09:30', dailyCommand: '/tmp/daily.sh' };
  assert.deepEqual(ASO.validateSettings(valid), []);
  assert.deepEqual(ASO.validateSettings({ ...valid, dailyTime: '24:00' }).map(e => e.field), ['aso.dailyTime']);
  assert.deepEqual(ASO.validateSettings({ ...valid, dailyCommand: ' ' }).map(e => e.field), ['aso.dailyCommand']);
  assert.ok(ASO.validateSettings({ ...valid, dailyEnabled: 'yes' }).some(e => e.field === 'aso.dailyEnabled'));
});

test('ASO status API handles missing, fixture, and unsupported schema files', async t => {
  const dir = tmp(), state = path.join(dir, 'state'), conf = path.join(dir, 'config'), projects = path.join(dir, 'projects');
  const status = path.join(dir, 'status.json');
  fs.mkdirSync(projects, { recursive: true });
  let port;
  try { port = await freePort(); } catch (e) { if (e.code === 'EPERM') return t.skip('sandbox does not allow localhost listeners'); throw e; }
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'dashboard', 'server.js')], {
    env: { ...process.env, CONDUCTOR_HOME: state, CONDUCTOR_CONFIG_DIR: conf, CONDUCTOR_CONFIG: path.join(conf, 'conductor.env'), CONDUCTOR_PROJECTS_DIR: projects, CONDUCTOR_PANEL_PORT: String(port), CONDUCTOR_ASO_STATUS_PATH: status },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  server.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const stop = async () => { if (server.exitCode == null && server.signalCode == null) { server.kill('SIGTERM'); await new Promise(resolve => server.once('exit', resolve)); } };
  const headers = { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json', 'x-conductor': '1' };
  const get = async () => (await fetch(`http://127.0.0.1:${port}/api/aso`, { headers })).json();
  try {
    let ready = false;
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      if (server.exitCode !== null) throw new Error(`dashboard exited: ${stderr}`);
      try { await fetch(`http://127.0.0.1:${port}/api/health`, { headers: { Host: `127.0.0.1:${port}` } }); ready = true; break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.ok(ready, `dashboard did not answer: ${stderr}`);
    const missing = await get();
    assert.equal(missing.available, false);
    assert.match(missing.reason, /not found/i);
    assert.equal(missing.run.running, false);

    const invalid = await fetch(`http://127.0.0.1:${port}/api/settings`, { method: 'POST', headers, body: JSON.stringify({ aso: { statusPath: status, dailyEnabled: true, dailyTime: '9am', dailyCommand: '/tmp/nope' } }) });
    assert.equal(invalid.status, 400);
    const executable = path.join(dir, 'daily.sh'), marker = path.join(dir, 'ran');
    fs.writeFileSync(executable, `#!/bin/sh\nprintf ran > '${marker}'\n`);
    fs.chmodSync(executable, 0o755);
    const valid = await fetch(`http://127.0.0.1:${port}/api/settings`, { method: 'POST', headers, body: JSON.stringify({ aso: { statusPath: status, dailyEnabled: false, dailyTime: '09:30', dailyCommand: executable } }) });
    assert.equal(valid.status, 200);
    const run = await fetch(`http://127.0.0.1:${port}/api/aso/run`, { method: 'POST', headers });
    assert.deepEqual(await run.json(), { ok: true, started: true });
    const deadline = Date.now() + 3000;
    while (!fs.existsSync(marker) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(fs.readFileSync(marker, 'utf8'), 'ran');

    const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'aso-status.json'), 'utf8'));
    fs.writeFileSync(status, JSON.stringify(fixture));
    const parsed = await get();
    assert.equal(parsed.schema, 1);
    assert.ok(parsed.file_mtime);
    assert.equal(parsed.apps.length, 2);
    assert.equal(parsed.apps[0].analytics.weekly.length, 4);
    assert.equal(parsed.apps[0].ranks[0].points[1].rank, null);
    assert.equal(parsed.apps[0].ranks[1].previous, 62);

    fs.writeFileSync(status, JSON.stringify({ schema: 2, apps: [] }));
    const unsupported = await get();
    assert.equal(unsupported.available, false);
    assert.match(unsupported.reason, /schema 2/i);
    assert.ok(unsupported.run);
  } finally { await stop(); }
});

test('ASO app matches a conductor project by absolute path', () => {
  const app = { key: 'park', project_path: '/work/park-oyunu' };
  assert.equal(ASO.matchApp({ root: '/work/park-oyunu', dirs: [] }, [app]), app);
  assert.equal(ASO.matchApp({ root: '/work/other', dirs: ['/work/park-oyunu'] }, [app]), app);
  assert.equal(ASO.matchApp({ root: '/work/other', dirs: [] }, [app]), null);
  assert.equal(ASO.matchApp({ root: '/work/other', dirs: [] }, [{ project_path: null }]), null);
});

test('ASO reader passes status through and reports missing, malformed, and newer schemas', () => {
  const dir = tmp(), file = path.join(dir, 'status.json');
  assert.equal(ASO.readStatus(file).available, false);
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'aso-status.json'), 'utf8'));
  fs.writeFileSync(file, JSON.stringify(fixture));
  const parsed = ASO.readStatus(file);
  assert.equal(parsed.schema, 1);
  assert.ok(parsed.file_mtime);
  assert.equal(parsed.available, true);
  assert.equal(parsed.apps[0].analytics.available, true);
  assert.equal(parsed.apps[1].analytics.available, false);
  fs.writeFileSync(file, '{broken');
  assert.equal(ASO.readStatus(file).available, false);
  fs.writeFileSync(file, JSON.stringify({ schema: 2 }));
  const newer = ASO.readStatus(file);
  assert.equal(newer.available, false);
  assert.match(newer.reason, /schema 2/i);
});
