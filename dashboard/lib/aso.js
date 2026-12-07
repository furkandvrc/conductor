'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_PATH = path.join(os.homedir(), 'Documents', 'projects', 'aso-analytics', 'data', 'status.json');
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
module.exports = { DEFAULT_PATH, expandPath, readStatus, matchApp };
