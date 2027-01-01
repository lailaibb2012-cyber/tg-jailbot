// 把回复里的大段代码抽成文件发到聊天
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';

const EXT_BY_LANG = {
  html: 'html', htm: 'html', css: 'css', js: 'js', javascript: 'js', mjs: 'mjs', json: 'json',
  sh: 'sh', bash: 'sh', shell: 'sh', py: 'py', python: 'py', java: 'java', xml: 'xml', md: 'md',
  markdown: 'md', sql: 'sql', yaml: 'yml', yml: 'yml', txt: 'txt', c: 'c', cpp: 'cpp', go: 'go',
  rs: 'rs', php: 'php', ts: 'ts', tsx: 'tsx', jsx: 'jsx', vue: 'vue', svg: 'svg', kt: 'kt',
};

function guessExt(lang, code) {
  if (lang && EXT_BY_LANG[lang.toLowerCase()]) return EXT_BY_LANG[lang.toLowerCase()];
  if (/<!DOCTYPE html/i.test(code) || /<html[\s>]/i.test(code)) return 'html';
  if (/^#!.*\b(bash|sh)\b/m.test(code)) return 'sh';
  if (/^\s*[{[]/.test(code)) return 'json';
  if (/^\s*(def |import |from )/m.test(code)) return 'py';
  if (/public\s+static\s+void\s+main|System\.out\.println/.test(code)) return 'java';
  return 'txt';
}

// 返回：{ text: 替换后的文本, files: [文件名] }
export async function extractAndSendFiles(text, tg, chatId, minLen = 600) {
  const re = /```([a-zA-Z0-9_+-]*)[ \t]*\n([\s\S]*?)```/g;
  const outDir = path.join(cfg.workDir, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  let result = '';
  let last = 0;
  let n = 0;
  const files = [];
  let m;
  while ((m = re.exec(text))) {
    const lang = m[1] || '';
    const code = m[2];
    if (code.length < minLen) continue;
    n++;
    const ext = guessExt(lang, code);
    const name = `gen-${Date.now().toString(36)}-${n}.${ext}`;
    const fp = path.join(outDir, name);
    fs.writeFileSync(fp, code, 'utf8');
    try { await tg.sendDocument(chatId, fp, `📎 ${name}`); } catch { /* ignore */ }
    files.push(name);
    result += text.slice(last, m.index) + `📎 已生成文件并发送：${name}`;
    last = m.index + m[0].length;
  }
  result += text.slice(last);
  return { text: result.trim(), files };
}
