// 读图 / OCR：视觉模型优先，失败时退回本地 tesseract（Actions 里装了）
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { cfg } from './config.js';
import { getSettings } from './settings.js';
import { chatCompletion } from './llm.js';

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.bmp': 'image/bmp',
};

export function mimeOf(p) {
  return MIME[path.extname(String(p || '')).toLowerCase()] || 'image/jpeg';
}

export function visionModel() {
  const st = getSettings();
  return st.llmVisionModel || cfg.llmVisionModel || st.llmModel || cfg.llmModel;
}

// 用视觉模型看图：input 可以是 Buffer 或文件路径
export async function visionRead(input, prompt, { mime, model, maxTokens = 2048, timeoutMs = 120000 } = {}) {
  const buf = Buffer.isBuffer(input) ? input : fs.readFileSync(input);
  const mt = mime || (Buffer.isBuffer(input) ? 'image/jpeg' : mimeOf(input));
  const dataUrl = `data:${mt};base64,${buf.toString('base64')}`;
  const res = await chatCompletion([
    { role: 'system', content: '你是精准的图片识别助手。只根据图片里实际看到的内容回答，看不清就说看不清，不要编造。不要称呼用户、不要寒暄、不要客套，直接给识别结果。' },
    {
      role: 'user',
      content: [
        { type: 'text', text: prompt || '描述这张图片；如果图片里有文字，请完整读出来。' },
        { type: 'image_url', image_url: { url: dataUrl } },
      ],
    },
  ], {
    model: model || visionModel(),
    tools: undefined,
    maxTokens,
    reasoningEffort: 'minimal',
    timeoutMs,
  });
  const out = String(res.choices?.[0]?.message?.content || '').trim();
  if (!out) throw new Error('视觉模型没有返回内容');
  return { text: out, model: model || visionModel(), usage: res.usage };
}

// 本地 tesseract（如果环境里有）
export function tesseractRead(filePath, lang = 'chi_sim+eng') {
  return new Promise((resolve) => {
    execFile('tesseract', [filePath, 'stdout', '-l', lang, '--psm', '6'], { maxBuffer: 8 * 1024 * 1024, timeout: 90000 }, (err, stdout) => {
      if (err) return resolve('');
      resolve(String(stdout || '').trim());
    });
  });
}

// 提取图片文字：视觉模型 → tesseract 兜底
export async function ocrImage(input, { prompt, mime, model } = {}) {
  let err1 = '';
  try {
    const r = await visionRead(input, prompt || '提取图片里的所有文字，保持原有排版（表格用文本表格），只输出文字，不要解释。', { mime, model, maxTokens: 3000 });
    if (r.text) return { ok: true, via: 'vision:' + r.model, text: r.text };
  } catch (e) {
    err1 = e.message || String(e);
  }
  if (!Buffer.isBuffer(input)) {
    const t = await tesseractRead(input);
    if (t) return { ok: true, via: 'tesseract', text: t };
  }
  return { ok: false, via: 'none', text: '', error: err1 || '识别失败' };
}
