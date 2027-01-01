// 用户自己的 GitHub / Vercel 令牌（想多挂伺服器时提供）
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';

const FILE = path.join(cfg.dataDir, 'usertokens.json');
function load() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; } }
let db = load();
function save() {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
}

export function getUserTokens(userId) {
  return db[String(userId)] || { github: '', vercel: '' };
}

export function setUserTokens(userId, patch) {
  const k = String(userId);
  db[k] = { ...(db[k] || { github: '', vercel: '' }), ...patch };
  save();
  return db[k];
}

export function hasUserVercel(userId) {
  return !!getUserTokens(userId).vercel;
}
