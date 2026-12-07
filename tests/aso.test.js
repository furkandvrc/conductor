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
  const get = async () => (await fetch(`http://127.0.0.1:${port}/api/aso`, { headers: { Host: `127.0.0.1:${port}` } })).json();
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
