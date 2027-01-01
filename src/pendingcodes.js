// 网页后台生成的兑换码先落到 data/pending-codes.json，bot 启动时导入 SQLite
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';
import { upsertCode } from './db.js';

const FILE = path.join(cfg.dataDir, 'pending-codes.json');

function load() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return []; }
}

function save(list) {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
}

export function enqueueCode({ code, amount, uses = 1, kind = 'token' }) {
  const list = load();
  list.push({ code: String(code).toUpperCase(), amount: Number(amount), uses: Number(uses) || 1, kind, ts: Date.now() });
  save(list);
  return list.length;
}

export function listPending() {
  return load();
}

// bot 启动时调用：把待导入的码写进 SQLite
export function importPending() {
  const list = load();
  if (!list.length) return 0;
  let n = 0;
  for (const it of list) {
    try {
      upsertCode(it.code, it.amount, it.uses, it.kind === 'deploy' ? 'deploy' : 'token');
      n++;
    } catch { /* 忽略单条失败 */ }
  }
  save([]);
  return n;
}