// 图像生成插件：调用 pollinations.ai（免费、无需 key），出图后直接发到聊天
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../config.js';
import { dirOf } from '../userspace.js';

// 免费额度限制：同一网络每 45 秒只能出 1 张，所以串行排队 + 按提示重试
let chain = Promise.resolve();

function fetchWithRetry(url, maxWaitMs = 70000) {
  const run = async () => {
    const started = Date.now();
    for (;;) {
      let res;
      try {
        res = await fetch(url, { signal: AbortSignal.timeout(120000) });
      } catch (e) {
        throw new Error('网络错误：' + e.message);
      }
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 3000) return buf;
        throw new Error('返回数据异常');
      }
      const text = await res.text().catch(() => '');
      if (res.status === 402) {
        let wait = 45;
        try {
          const j = JSON.parse(text);
          const m = /after (\d+)s/.exec(j?.error?.message || '');
          if (m) wait = Number(m[1]);
        } catch { /* ignore */ }
        if (Date.now() - started + wait * 1000 > maxWaitMs) {
          throw new Error(`出图额度被限流，请约 ${wait} 秒后再试`);
        }
        await new Promise((r) => setTimeout(r, (wait + 1) * 1000));
        continue;
      }
      throw new Error('HTTP ' + res.status + ' ' + text.slice(0, 120));
    }
  };
  const task = chain.then(run, run);
  chain = task.catch(() => {});
  return task;
}

const BASE = 'https://image.pollinations.ai/prompt/';

const STYLES = {
  '': '',
  '写真': 'photorealistic, 8k, detailed, natural lighting',
  '插画': 'digital illustration, vibrant colors, clean lineart',
  '动漫': 'anime style, cel shading, expressive',
  '水彩': 'watercolor painting, soft washes, paper texture',
  '油画': 'oil painting, thick brush strokes, rich texture',
  '像素': 'pixel art, 16-bit, crisp pixels',
  '3D': '3d render, octane, soft shadows',
  '国风': 'chinese ink painting, elegant, minimalist',
  '赛博': 'cyberpunk, neon lights, futuristic',
};

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'gen_image',
      description: '根据文字描述生成一张图片并发给用户。用户说"画一张""生成图片""帮我做个壁纸/头像"时用它。',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '画面描述（中英文都行，越具体越好）' },
          style: { type: 'string', description: '风格，可选：写真/插画/动漫/水彩/油画/像素/3D/国风/赛博' },
          width: { type: 'integer', description: '宽度，默认 768，范围 256-1536' },
          height: { type: 'integer', description: '高度，默认 768，范围 256-1536' },
          seed: { type: 'integer', description: '可选随机种子，同一种子出同一张图' },
        },
        required: ['prompt'],
      },
    },
  },
];

function clamp(n, min, max, def) {
  const v = Number(n) || def;
  return Math.min(max, Math.max(min, Math.round(v)));
}

export default {
  name: 'image',
  tools: TOOLS,
  async run(name, args, ctx) {
    if (name !== 'gen_image') return null;
    const prompt = String(args.prompt || '').trim();
    if (!prompt) return '缺少 prompt（画面描述）';

    const styleKey = String(args.style || '').trim();
    const styleTag = STYLES[styleKey] || '';
    const fullPrompt = styleTag ? `${prompt}, ${styleTag}` : prompt;
    const w = clamp(args.width, 256, 1536, 768);
    const h = clamp(args.height, 256, 1536, 768);

    const qs = new URLSearchParams({ width: String(w), height: String(h), nologo: 'true', safe: 'false' });
    if (args.seed != null) qs.set('seed', String(Math.round(Number(args.seed)) || 0));
    const url = BASE + encodeURIComponent(fullPrompt) + '?' + qs.toString();

    let buf;
    try {
      buf = await fetchWithRetry(url);
    } catch (e) {
      return `生成失败：${e.message}`;
    }
    if (!buf || buf.length < 3000) return '生成失败：图片数据异常，稍后再试';

    const dir = path.join(cfg.workDir, 'out');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `img-${Date.now().toString(36)}.jpg`);
    fs.writeFileSync(file, buf);

    // 存一份到用户工作区，方便以后找回
    try {
      if (ctx?.userId) {
        const udir = path.join(dirOf(ctx.userId), 'images');
        fs.mkdirSync(udir, { recursive: true });
        fs.copyFileSync(file, path.join(udir, path.basename(file)));
      }
    } catch { /* 忽略 */ }

    const caption = `🎨 ${prompt}`.slice(0, 900);
    if (ctx?.tg && ctx?.chatId) {
      try {
        await ctx.tg.sendPhoto(ctx.chatId, file, caption);
        return `✅ 已生成并发送图片（${w}×${h}${styleKey ? '，' + styleKey + '风格' : ''}）`;
      } catch (e) {
        try {
          await ctx.tg.sendDocument(ctx.chatId, file, caption);
          return `✅ 已生成并发送（用文件形式，${e.message}）`;
        } catch (e2) {
          return `图片已生成但发送失败：${e2.message}\n文件：${file}`;
        }
      }
    }
    return `✅ 图片已生成：${file}`;
  },
};