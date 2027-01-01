// 数据仓库自动同步：bot 运行时每 30 秒把 data/ 提交推送到私有数据仓库
import { exec } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';
import { SHELL } from './env.js';

let busy = false;

export function syncData(reason = 'timer') {
  return new Promise((resolve) => {
    if (busy) return resolve(false);
    const gitDir = path.join(cfg.root, 'data', '.git');
    if (!fs.existsSync(gitDir)) return resolve(false); // 本地无数据仓库，跳过
    busy = true;
    const msg = 'data: ' + new Date().toISOString() + ' (' + reason + ')';
    const cmd = `git -C data add -A && git -C data commit -m "${msg}" >/dev/null 2>&1 || true; git -C data push -q origin HEAD:main 2>/dev/null || true`;
    exec(cmd, { cwd: cfg.root, shell: SHELL, timeout: 30000 }, () => {
      busy = false;
      resolve(true);
    });
  });
}

export function startDataSync(intervalMs = 30000) {
  const timer = setInterval(() => { syncData('timer').catch(() => {}); }, intervalMs);
  if (timer.unref) timer.unref();
  return timer;
}
