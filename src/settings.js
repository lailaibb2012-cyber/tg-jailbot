// 全局设置：data/settings.json（网页后台可改，bot 每次请求自动读取最新）
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';

const FILE = path.join(cfg.dataDir, 'settings.json');
let cache = null;
let mtime = 0;

function defaults() {
  return {
    llmBase: cfg.llmBase,
    llmKey: cfg.llmKey,
    useBackup: false,
    llmModel: cfg.llmModel,
    llmVisionModel: cfg.llmVisionModel,
    systemPrompt: '',
    creativePrompt: '',
    dailyTokens: cfg.dailyTokens,
    updatedAt: 0,
  };
}

export function getSettings() {
  try {
    const st = fs.statSync(FILE);
    if (!cache || st.mtimeMs !== mtime) {
      cache = { ...defaults(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
      mtime = st.mtimeMs;
    }
  } catch {
    if (!cache) {
      cache = defaults();
      saveSettings(cache);
    }
  }
  return cache;
}

export function saveSettings(patch = {}) {
  const cur = { ...(cache || defaults()), ...patch, updatedAt: Date.now() };
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cur, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
  cache = cur;
  mtime = fs.statSync(FILE).mtimeMs;
  return cur;
}
