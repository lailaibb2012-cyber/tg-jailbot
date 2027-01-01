// 运行环境探测：安卓本机（bionic）或 Linux 服务器 / GitHub Actions
import fs from 'node:fs';
import path from 'node:path';

export const IS_ANDROID = fs.existsSync('/system/bin/sh');

export const SHELL = process.env.BOT_SHELL || (IS_ANDROID ? '/system/bin/sh' : (fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh'));

export function firstExisting(list) {
  for (const p of list) {
    if (!p) continue;
    try { if (fs.existsSync(p)) return p; } catch { /* ignore */ }
  }
  return null;
}

export function which(cmd) {
  if (!cmd) return null;
  if (cmd.includes('/')) return fs.existsSync(cmd) ? cmd : null;
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    const p = path.join(d, cmd);
    try { if (fs.existsSync(p)) return p; } catch { /* ignore */ }
  }
  return null;
}

// 在若干目录里按 glob 形式找文件（如 build-tools/*/aapt）
export function globFirst(baseDirs, subPatterns) {
  for (const base of baseDirs) {
    if (!base || !fs.existsSync(base)) continue;
    let entries = [];
    try { entries = fs.readdirSync(base); } catch { continue; }
    for (const e of entries.sort().reverse()) {
      for (const pat of subPatterns) {
        const p = path.join(base, e, pat);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  return null;
}

export function androidSdkDirs() {
  const home = process.env.HOME || '';
  return [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    '/usr/local/lib/android/sdk',
    '/opt/android-sdk',
    '/usr/lib/android-sdk',
    home ? path.join(home, 'Android/Sdk') : null,
    home ? path.join(home, 'android-sdk') : null,
  ].filter(Boolean);
}
