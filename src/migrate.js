// 首次启动：把旧的 JSON 数据迁移进 SQLite（幂等，只跑一次）
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';
import { metaGet, metaSet, setBalance, upsertCode, addUsage, listCodes } from './db.js';

const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };

export function migrateIfNeeded() {
  if (metaGet('migrated_v1') === '1') return { migrated: false };

  let nUsers = 0, nCodes = 0, nUsage = 0;

  // 1) 余额
  const credits = readJson(path.join(cfg.dataDir, 'credits.json'), {});
  for (const [id, v] of Object.entries(credits)) {
    try {
      setBalance(id, (v.balance || 0) + (v.totalUsed || 0));
      // 存回“真实余额”后再把 totalUsed 记进 usage 会不准，这里只迁余额
      setBalance(id, v.balance || 0);
      nUsers++;
    } catch {}
  }

  // 2) 兑换码
  const codes = readJson(path.join(cfg.dataDir, 'redeem.json'), {});
  for (const [code, v] of Object.entries(codes)) {
    try {
      upsertCode(code, v.amount || 0, v.usesLeft ?? 0, v.kind || 'token');
      nCodes++;
    } catch {}
  }

  // 3) 使用记录
  const usage = readJson(path.join(cfg.dataDir, 'usage.json'), {});
  for (const [uid, arr] of Object.entries(usage)) {
    for (const row of Array.isArray(arr) ? arr : []) {
      try { addUsage(uid, row.tokens || 0, row.note || ''); nUsage++; } catch {}
    }
  }

  metaSet('migrated_v1', '1');
  console.log(`[migrate] 用户 ${nUsers} · 兑换码 ${nCodes} · 使用记录 ${nUsage}`);
  return { migrated: true, nUsers, nCodes, nUsage };
}