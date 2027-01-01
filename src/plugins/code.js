// 代码插件：跑 JS 片段、起本地静态网站预览
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { cfg } from '../config.js';
import { run, q, resolveAny } from './util.js';

const SERVER = path.join(path.dirname(new URL(import.meta.url).pathname), 'static-server.mjs');

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'run_js',
      description: '在工作目录里直接执行一段 Node.js 代码并返回输出（可 import 内置模块）。',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string' },
          timeout_ms: { type: 'integer' },
        },
        required: ['code'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'serve_dir',
      description: '把某个目录起成静态网站（127.0.0.1 随机端口），返回可点击预览的 URL。适合预览生成的网页。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '网站根目录（含 index.html）' },
          port: { type: 'integer', description: '可选端口，默认随机 3100-3999' },
          lan: { type: 'boolean', description: 'true = 让同一局域网的其他设备也能访问（内网链接）' },
        },
        required: ['dir'],
      },
    },
  },
];

export default {
  name: 'code',
  tools: TOOLS,
  async run(name, args) {
    if (name === 'run_js') {
      const file = path.join(cfg.workDir, `.run-${Date.now()}.mjs`);
      fs.writeFileSync(file, String(args.code || ''), 'utf8');
      const out = await run(`${q(process.execPath)} ${q(file)}`, { timeout: Math.min(Number(args.timeout_ms) || 60000, 120000) });
      fs.rmSync(file, { force: true });
      return out;
    }
    if (name === 'serve_dir') {
      const dir = resolveAny(args.dir);
      if (!fs.existsSync(dir)) return `目录不存在: ${dir}`;
      const port = Number(args.port) || (3100 + Math.floor(Math.random() * 800));
      const host = args.lan ? '0.0.0.0' : '127.0.0.1';
      const child = spawn(process.execPath, [SERVER, dir, String(port), host], {
        detached: true,
        stdio: ['ignore', 'ignore', 'ignore'],
      });
      child.unref();
      await new Promise((r) => setTimeout(r, 900));
      const os = await import('node:os');
      const urls = [];
      if (args.lan) {
        for (const list of Object.values(os.networkInterfaces())) {
          for (const a of list || []) {
            if (a.family === 'IPv4' && !a.internal) urls.push(`http://${a.address}:${port}`);
          }
        }
      }
      if (!urls.length) urls.push(`http://127.0.0.1:${port}`);
      return [
        `网站已启动（${args.lan ? '内网可访问' : '仅本机'}）`,
        ...urls.map((u) => '🔗 ' + u),
        `目录: ${dir}`,
        `PID: ${child.pid}`,
      ].join('\n');
    }
    return null;
  },
};
