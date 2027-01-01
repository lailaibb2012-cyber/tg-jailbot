// 工具层：核心工具 + 插件工具统一注册
import { exec } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { cfg } from './config.js';
import { PLUGIN_TOOLS, runPluginTool } from './plugins/index.js';
import { resolveAny, withUser, currentUser } from './plugins/util.js';
import { dirOf } from './userspace.js';

const SHELL = process.env.BOT_SHELL || '/system/bin/sh';

export const CORE_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'bash',
      description: '在宿主环境执行一条 shell 命令（工作目录为 data/work）。可用来运行 node、脚本、查看文件、调用系统工具。返回 stdout+stderr。',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: '要执行的 shell 命令' },
          timeout_ms: { type: 'integer', description: '超时毫秒，默认 30000，最大 120000' },
        },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: '读取文本文件内容，可指定起止行。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          start_line: { type: 'integer' },
          end_line: { type: 'integer' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: '写入文本文件（覆盖或追加），父目录不存在会自动创建。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
          mode: { type: 'string', enum: ['overwrite', 'append'], description: '默认 overwrite' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_dir',
      description: '列出目录内容（名称/类型/大小）。',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_url',
      description: '抓取一个 URL 并返回正文文本（HTML 会去掉标签）。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          max_chars: { type: 'integer' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'http_request',
      description: '发起任意 HTTP 请求（GET/POST/PUT/DELETE），返回状态码和响应体。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
          headers: { type: 'object', description: '请求头键值对' },
          body: { type: 'string', description: '请求体字符串' },
        },
        required: ['url'],
      },
    },
  },
];

export const ALL_TOOLS = [...CORE_TOOLS, ...PLUGIN_TOOLS];

function resolvePath(p) {
  return resolveAny(p);
}

function runShell(command, timeoutMs = cfg.bashTimeoutMs) {
  return new Promise((resolve) => {
    const t = Math.min(Number(timeoutMs) || cfg.bashTimeoutMs, 120000);
    const uid = currentUser();
    const workdir = uid ? dirOf(uid) : cfg.workDir;
    exec(command, {
      cwd: workdir,
      shell: SHELL,
      timeout: t,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, BOT_WORKDIR: workdir },
    }, (err, stdout, stderr) => {
      let out = '';
      if (stdout) out += stdout;
      if (stderr) out += (out ? '\n[stderr]\n' : '[stderr]\n') + stderr;
      if (err) {
        if (err.killed) out += `\n[超时 ${t}ms 已终止]`;
        else out += `\n[退出码 ${err.code}]`;
      }
      resolve(out || '(无输出)');
    });
  });
}

function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

const CORE_HANDLERS = {
  bash: (a) => runShell(a.command, a.timeout_ms),

  async read_file(a) {
    const p = resolvePath(a.path);
    const txt = await fs.readFile(p, 'utf8');
    const lines = txt.split('\n');
    const s = Math.max(1, a.start_line || 1);
    const e = Math.min(lines.length, a.end_line || lines.length);
    return lines.slice(s - 1, e).map((l, i) => `${s + i}\t${l}`).join('\n') || '(空文件)';
  },

  async write_file(a) {
    const p = resolvePath(a.path);
    await fs.mkdir(path.dirname(p), { recursive: true });
    if (a.mode === 'append') await fs.appendFile(p, a.content, 'utf8');
    else await fs.writeFile(p, a.content, 'utf8');
    return `已写入 ${p}（${Buffer.byteLength(a.content || '', 'utf8')} 字节）`;
  },

  async list_dir(a) {
    const p = resolvePath(a.path);
    const items = await fs.readdir(p, { withFileTypes: true });
    const rows = [];
    for (const it of items) {
      let size = '';
      if (it.isFile()) {
        try { size = (await fs.stat(path.join(p, it.name))).size + 'B'; } catch {}
      }
      rows.push(`${it.isDirectory() ? 'DIR ' : 'FILE'} ${it.name}${size ? '  ' + size : ''}`);
    }
    return rows.join('\n') || '(空目录)';
  },

  async fetch_url(a) {
    const r = await fetch(a.url, { headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14)' } });
    const raw = await r.text();
    const ct = r.headers.get('content-type') || '';
    const body = /html/i.test(ct) || /<html/i.test(raw) ? stripHtml(raw) : raw;
    return `HTTP ${r.status}\n${body.slice(0, a.max_chars || 20000)}`;
  },

  async http_request(a) {
    const r = await fetch(a.url, {
      method: a.method || 'GET',
      headers: a.headers || {},
      body: a.body,
    });
    const raw = await r.text();
    return `HTTP ${r.status}\n${raw.slice(0, cfg.toolOutputLimit)}`;
  },
};

export async function runTool(name, args = {}, ctx = {}) {
  const limit = cfg.toolOutputLimit;
  const exec = async () => {
  try {
    let out;
    if (CORE_HANDLERS[name]) {
      out = await CORE_HANDLERS[name](args);
    } else {
      out = await runPluginTool(name, args, ctx);
      if (out === null || out === undefined) out = `未知工具: ${name}`;
    }
    out = String(out);
    return out.length > limit ? out.slice(0, limit) + `\n…[已截断，共 ${out.length} 字符]` : out;
  } catch (e) {
    return `工具执行失败: ${e.message}`;
  }
  };
  return ctx.userId ? withUser(ctx.userId, exec) : exec();
}
