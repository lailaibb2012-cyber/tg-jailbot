// 媒体插件：ffmpeg / ImageMagick
import { cfg } from '../config.js';
import { run, q } from './util.js';
import { firstExisting, which } from '../env.js';

const FFMPEG = firstExisting(['/data/user/0/app.dsh.mobile/files/engine/extensions/ffmpeg/bin/ffmpeg']) || which('ffmpeg') || 'ffmpeg';
const MAGICK = firstExisting(['/data/user/0/app.dsh.mobile/files/engine/extensions/imagemagick/bin/magick']) || which('magick') || which('convert') || 'magick';

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'ffmpeg',
      description: '用 ffmpeg 处理音视频（转码/裁剪/提取音频/压缩等），传完整参数。工作目录 data/work。',
      parameters: {
        type: 'object',
        properties: {
          args: { type: 'string', description: '例如 "-i in.mp4 -vcodec libx264 out.mp4"' },
          timeout_ms: { type: 'integer' },
        },
        required: ['args'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'magick',
      description: '用 ImageMagick 处理图片（缩放/裁剪/格式转换/加水印等），传完整参数。',
      parameters: {
        type: 'object',
        properties: {
          args: { type: 'string', description: '例如 "input.png -resize 800x800 output.png"' },
          timeout_ms: { type: 'integer' },
        },
        required: ['args'],
      },
    },
  },
];

export default {
  name: 'media',
  tools: TOOLS,
  async run(name, args) {
    if (name === 'ffmpeg') return await run(`${q(FFMPEG)} -y ${args.args || ''}`, { timeout: Math.min(Number(args.timeout_ms) || 120000, 300000) });
    if (name === 'magick') return await run(`${q(MAGICK)} ${args.args || ''}`, { timeout: Math.min(Number(args.timeout_ms) || 60000, 180000) });
    return null;
  },
};
