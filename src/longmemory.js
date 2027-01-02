// 永久记忆：用户用 /save 把对话或一段话永久存下来，之后每次都带进系统提示词
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';

const DIR = path.join(cfg.dataDir, 'memories');

function fileOf(userId) {
  fs.mkdirSync(DIR, { recursive: true });
  return path.join(DIR, String(userId) + '.json');
}

export function loadMemories(userId) {
  try {
    const arr = JSON.parse(fs.readFileSync(fileOf(userId), 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

function saveAll(userId, arr) {
  const f = fileOf(userId);
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(arr, null, 2), 'utf8');
  fs.renameSync(tmp, f);
}

export function addMemory(userId, text) {
  const arr = loadMemories(userId);
  const item = { ts: Date.now(), text: String(text || '').slice(0, 8000) };
  arr.push(item);
  // 最多保留 50 条，超出丢最早的
  while (arr.length > 50) arr.shift();
  saveAll(userId, arr);
  return arr.length;
}

export function clearMemories(userId) {
  try { fs.unlinkSync(fileOf(userId)); return true; } catch { return false; }
}

// 拼成一段给系统提示词用（控制长度，最新的优先）
export function memoryText(userId, maxChars = 4000) {
  const arr = loadMemories(userId);
  if (!arr.length) return '';
  const parts = [];
  let total = 0;
  for (let i = arr.length - 1; i >= 0; i--) {
    const t = arr[i].text;
    if (total + t.length > maxChars && parts.length) break;
    parts.unshift(t);
    total += t.length;
  }
  return parts.join('\n---\n');
}
