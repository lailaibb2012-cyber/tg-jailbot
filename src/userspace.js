// 每个用户的独立工作区（默认 3GB）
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

// 每用户额外扩容（GB），存在 data/storage.json
const STORAGE_FILE = path.join(cfg.dataDir, 'storage.json');
function loadStorage() { try { return JSON.parse(fs.readFileSync(STORAGE_FILE, 'utf8')); } catch { return {}; } }
function saveStorage(o) {
  const tmp = STORAGE_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(o, null, 2), 'utf8');
  fs.renameSync(tmp, STORAGE_FILE);
}

export function storageBonusGB(userId) {
  const o = loadStorage();
  return Number(o[String(userId)] || 0);
}

export function addStorageGB(userId, gb) {
  const o = loadStorage();
  const k = String(userId);
  o[k] = Math.max(0, Number(o[k] || 0) + Number(gb || 0));
  saveStorage(o);
  return o[k];
}

export function quotaOf(userId) {
  return cfg.userSpaceQuota + storageBonusGB(userId) * 1024 * 1024 * 1024;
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

// ---------- 工作区文件操作 ----------

// 列出用户工作区所有文件（按修改时间倒序）
export function listFiles(userId) {
  const base = dirOf(userId);
  const out = [];
  const walk = (d, prefix) => {
    let items = [];
    try { items = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of items) {
      const fp = path.join(d, e.name);
      const rel = prefix ? prefix + '/' + e.name : e.name;
      if (e.isDirectory()) walk(fp, rel);
      else {
        try {
          const st = fs.statSync(fp);
          out.push({ rel, name: e.name, abs: fp, size: st.size, mtime: st.mtimeMs });
        } catch { /* ignore */ }
      }
    }
  };
  walk(base, '');
  out.sort((a, b) => b.mtime - a.mtime);
  return out;
}

// 保存上传文件到 <工作区>/uploads/，重名自动加序号
export function saveUpload(userId, buf, origName = '') {
  const dir = path.join(dirOf(userId), 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  const safe = String(origName || ('file-' + Date.now())).replace(/[^\w.\-\u4e00-\u9fff]/g, '_').slice(0, 80) || ('file-' + Date.now());
  const ext = path.extname(safe);
  const stem = safe.slice(0, safe.length - ext.length);
  let name = safe;
  let dest = path.join(dir, name);
  let i = 1;
  while (fs.existsSync(dest)) { name = `${stem}-${i}${ext}`; dest = path.join(dir, name); i++; }
  fs.writeFileSync(dest, buf);
  return { abs: dest, rel: 'uploads/' + name, name, size: buf.length };
}

// 删除工作区里的一个文件（rel 为相对工作区的路径）
export function removeFile(userId, rel) {
  const base = dirOf(userId);
  const abs = path.resolve(base, String(rel || ''));
  if (!abs.startsWith(path.resolve(base) + path.sep)) return false;
  try { fs.unlinkSync(abs); return true; } catch { return false; }
}

// 清空 uploads 目录
export function clearUploads(userId) {
  const dir = path.join(dirOf(userId), 'uploads');
  let n = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      try { fs.rmSync(path.join(dir, e.name), { recursive: true, force: true }); n++; } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return n;
}
