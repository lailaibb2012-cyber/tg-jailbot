// 读图插件：OCR 提取文字 + 视觉模型看图回答问题
import fs from 'node:fs';
import { resolveAny } from './util.js';
import { ocrImage, visionRead } from '../ocr.js';

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'ocr_image',
      description: '读取图片里的文字（OCR）。支持 png/jpg/webp，返回图片中的文字内容。用户发来截图、照片、表格时用它。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '图片路径（工作区相对路径，例如 uploads/photo-123.jpg）' },
          prompt: { type: 'string', description: '可选：额外要求，例如「只提取表格」「翻译成中文」' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'describe_image',
      description: '用视觉模型看图并回答问题（描述画面、识别物体、看懂截图/验证码/表格）。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '图片路径（工作区相对路径）' },
          question: { type: 'string', description: '想问的问题，默认描述图片并读出所有文字' },
        },
        required: ['path'],
      },
    },
  },
];

export default {
  name: 'ocr',
  tools: TOOLS,
  async run(name, args = {}) {
    if (name !== 'ocr_image' && name !== 'describe_image') return null;
    const p = resolveAny(args.path);
    if (!fs.existsSync(p)) return '找不到图片：' + p + '（先发 /workspace 看看文件列表）';
    if (name === 'ocr_image') {
      const r = await ocrImage(p, { prompt: args.prompt });
      if (!r.ok) return 'OCR 失败：' + r.error;
      return '[OCR via ' + r.via + ']\n' + r.text;
    }
    try {
      const r = await visionRead(p, args.question || '描述这张图片的内容；如果有文字，请完整读出来。');
      return r.text;
    } catch (e) {
      return '看图失败：' + e.message;
    }
  },
};
