// 运行指标：data/metrics.jsonl（每轮一行）
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';

const FILE = path.join(cfg.dataDir, 'metrics.jsonl');

export function recordTurn({ chatId, ms, tokens = 0, ok = true }) {
  try {
    fs.appendFileSync(FILE, JSON.stringify({ ts: Date.now(), chatId: String(chatId), ms: Math.round(ms), tokens, ok }) + '\n');
  } catch { /* 忽略 */ }
}

export function readMetrics() {
  try {
    return fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
  } catch { return []; }
}
