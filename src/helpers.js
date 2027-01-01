// 辅助函数：直接 shell、Telegram 文件下载
import { exec } from 'node:child_process';
import { cfg } from './config.js';

const SHELL = process.env.BOT_SHELL || '/system/bin/sh';

export function runShellDirect(command, timeoutMs = 60000) {
  return new Promise((resolve) => {
    exec(command, {
      cwd: cfg.workDir,
      shell: SHELL,
      timeout: Math.min(timeoutMs, 120000),
      maxBuffer: 4 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      let out = '';
      if (stdout) out += stdout;
      if (stderr) out += (out ? '\n[stderr]\n' : '[stderr]\n') + stderr;
      if (err) out += `\n[退出码 ${err.code ?? 'timeout'}]`;
      resolve(out || '(无输出)');
    });
  });
}

export async function tgDownloadFile(tg, fileId) {
  const file = await tg.call('getFile', { file_id: fileId });
  const url = `https://api.telegram.org/file/bot${tg.token}/${file.file_path}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载文件失败 HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const mime = /\.png$/i.test(file.file_path) ? 'image/png'
    : /\.webp$/i.test(file.file_path) ? 'image/webp' : 'image/jpeg';
  return { base64: buf.toString('base64'), mime, size: buf.length };
}
