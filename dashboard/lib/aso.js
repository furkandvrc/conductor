'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_PATH = path.join(os.homedir(), 'Documents', 'projects', 'aso-analytics', 'data', 'status.json');
const DEFAULT_COMMAND = '~/Documents/projects/aso-analytics/scripts/daily.sh';
function expandPath(value) {
  const s = String(value || '').trim();
  return path.resolve(s === '~' ? os.homedir() : s.startsWith('~/') ? path.join(os.homedir(), s.slice(2)) : s);
}
function readStatus(file) {
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return { available: false, reason: e.code === 'ENOENT' ? 'Status file not found' : `Cannot read status file: ${e.message}` }; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { available: false, reason: 'Status file must contain a JSON object' };
  if (Number(data.schema) > 1) return { available: false, reason: `ASO schema ${data.schema} is newer than the supported schema 1` };
  try { data.file_mtime = fs.statSync(file).mtime.toISOString(); } catch { data.file_mtime = null; }
  data.available = true;
  return data;
}
function matchApp(project, apps) {
  const dirs = [project && project.root, ...(project && Array.isArray(project.dirs) ? project.dirs : [])].filter(Boolean).map(expandPath);
  return (Array.isArray(apps) ? apps : []).find(app => app && app.project_path && dirs.includes(expandPath(app.project_path))) || null;
}
function isDue(now, dailyTime, lastRunAt) {
  if (!(now instanceof Date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(dailyTime)) return false;
  const [hour, minute] = dailyTime.split(':').map(Number);
  const due = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
  if (now < due) return false;
  if (!lastRunAt) return true;
  const last = new Date(lastRunAt);
  return !Number.isFinite(last.getTime()) || last < due;
}
function readLock(dir, now = Date.now()) {
  const file = path.join(dir, 'daily.lock');
  let lock;
  try { lock = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { running: false, started_at: null }; }
  let alive = false;
  if (Number.isSafeInteger(Number(lock.pid)) && Number(lock.pid) > 0) {
    try { process.kill(Number(lock.pid), 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; }
  }
  const started = Date.parse(lock.started_at);
  if (!alive || !Number.isFinite(started) || now - started > 3 * 60 * 60e3) {
    try { fs.unlinkSync(file); } catch {}
    return { running: false, started_at: null };
  }
  return { running: true, started_at: lock.started_at };
}
function logTail(dir, count = 20) {
  try { return fs.readFileSync(path.join(dir, 'daily.out.log'), 'utf8').split(/\r?\n/).filter(Boolean).slice(-count); } catch { return []; }
}
function commandCwd(command) {
  const dir = path.dirname(command);
  return path.basename(dir) === 'scripts' ? path.dirname(dir) : dir;
}
function validateSettings(settings) {
  const errors = [];
  if (typeof settings.statusPath !== 'string' || settings.statusPath.length > 2000) errors.push({ field: 'aso.statusPath', code: 'invalid' });
  if (typeof settings.dailyEnabled !== 'boolean') errors.push({ field: 'aso.dailyEnabled', code: 'invalid' });
  if (typeof settings.dailyTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(settings.dailyTime)) errors.push({ field: 'aso.dailyTime', code: 'invalid' });
  if (typeof settings.dailyCommand !== 'string' || !settings.dailyCommand.trim() || settings.dailyCommand.length > 2000) errors.push({ field: 'aso.dailyCommand', code: 'invalid' });
  return errors;
}
module.exports = { DEFAULT_PATH, DEFAULT_COMMAND, expandPath, readStatus, matchApp, isDue, readLock, logTail, commandCwd, validateSettings };
