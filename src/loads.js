// 用户加载的技能 / 插件：data/loads.json
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';

const FILE = path.join(cfg.dataDir, 'loads.json');

function load() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; } }
let db = load();
function save() {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
}
function rec(id) {
  const k = String(id);
  if (!db[k]) { db[k] = { skills: [], plugins: [] }; save(); }
  if (!Array.isArray(db[k].skills)) db[k].skills = [];
  if (!Array.isArray(db[k].plugins)) db[k].plugins = [];
  return db[k];
}

export function getLoads(id) { return rec(id); }

export function loadSkill(id, name) {
  const r = rec(id);
  if (r.skills.includes(name)) return { ok: false, reason: '已经加载过了' };
  r.skills.push(name);
  save();
  return { ok: true };
}
export function unloadSkill(id, name) {
  const r = rec(id);
  const i = r.skills.indexOf(name);
  if (i < 0) return false;
  r.skills.splice(i, 1);
  save();
  return true;
}

export function addPlugin(id, { name, desc, command }) {
  const r = rec(id);
  if (!name || !command) return { ok: false, reason: '格式：/addplugin 名字|描述|shell命令' };
  if (!/^[a-zA-Z][\w-]{0,20}$/.test(name)) return { ok: false, reason: '插件名只能用英文、数字、下划线' };
  const i = r.plugins.findIndex((p) => p.name === name);
  const item = { name, desc: desc || name, command, ts: Date.now() };
  if (i >= 0) r.plugins[i] = item; else r.plugins.push(item);
  save();
  return { ok: true, plugin: item };
}
export function delPlugin(id, name) {
  const r = rec(id);
  const i = r.plugins.findIndex((p) => p.name === name);
  if (i < 0) return false;
  r.plugins.splice(i, 1);
  save();
  return true;
}

export function allLoads() {
  const out = [];
  for (const [userId, v] of Object.entries(db)) {
    if ((v.skills || []).length || (v.plugins || []).length) {
      out.push({ userId, skills: v.skills || [], plugins: v.plugins || [] });
    }
  }
  return out;
}
