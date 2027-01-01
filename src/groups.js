// 官方群组记录：data/groups.json
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';

const FILE = path.join(cfg.dataDir, 'groups.json');
function load() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return { groups: [] }; } }
let db = load();
function reload() { try { const st = fs.statSync(FILE); if (st.mtimeMs !== (reload.m || 0)) { db = load(); reload.m = st.mtimeMs; } } catch {} }
function save() {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
}
export function addGroup(chatId, title = '') {
  reload();
  const id = String(chatId);
  if (!db.groups.find((g) => g.id === id)) { db.groups.push({ id, title, ts: Date.now() }); save(); }
  return db.groups;
}
export function listGroups() { reload(); return db.groups; }
