// 每个用户的独立工作区（默认 1GB）
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';

export function dirOf(userId) {
  const p = path.join(cfg.userSpaceRoot, String(userId));
  fs.mkdirSync(p, { recursive: true });
  return p;
}

export function usageOf(userId) {
  const dir = dirOf(userId);
  let total = 0;
  const walk = (d) => {
    let items = [];
    try { items = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of items) {
      const fp = path.join(d, e.name);
      if (e.isDirectory()) walk(fp);
      else { try { total += fs.statSync(fp).size; } catch {} }
    }
  };
  walk(dir);
  return total;
}

export function quotaOf(userId) {
  return cfg.userSpaceQuota;
}

export function fmtBytes(n) {
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + ' GB';
  if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

export function ensureQuota(userId, incoming = 0) {
  const used = usageOf(userId);
  return used + incoming <= cfg.userSpaceQuota;
}

// 每 7 天清理一次工作区里超过 7 天没动过的文件
const DAY = 24 * 3600 * 1000;
export function cleanupOldFiles(maxAgeDays = 7) {
  const root = cfg.userSpaceRoot;
  let removed = 0;
  if (!fs.existsSync(root)) return 0;
  const cutoff = Date.now() - maxAgeDays * DAY;
  for (const uid of fs.readdirSync(root)) {
    const dir = path.join(root, uid);
    const walk = (d) => {
      let items = [];
      try { items = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of items) {
        const fp = path.join(d, e.name);
        if (e.isDirectory()) walk(fp);
        else {
          try { if (fs.statSync(fp).mtimeMs < cutoff) { fs.unlinkSync(fp); removed++; } } catch {}
        }
      }
    };
    walk(dir);
  }
  return removed;
}
