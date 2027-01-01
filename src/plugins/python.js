// Python 插件：跑 Python 代码、装 pip 包
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../config.js';
import { run, q } from './util.js';
import { firstExisting, which } from '../env.js';

const PY = firstExisting(['/data/user/0/app.dsh.mobile/files/engine/extensions/python/bin/python3']) || which('python3') || which('python') || 'python3';
const PIP = firstExisting(['/data/user/0/app.dsh.mobile/files/engine/extensions/python/bin/pip3']) || which('pip3') || which('pip') || 'pip3';

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'run_python',
      description: '执行一段 Python 代码并返回输出（工作目录 data/work）。',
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
      name: 'pip_install',
      description: '用 pip 安装一个 Python 包。',
      parameters: { type: 'object', properties: { pkg: { type: 'string' } }, required: ['pkg'] },
    },
  },
];

export default {
  name: 'python',
  tools: TOOLS,
  async run(name, args) {
    if (name === 'run_python') {
      const file = path.join(cfg.workDir, `.run-${Date.now()}.py`);
      fs.writeFileSync(file, String(args.code || ''), 'utf8');
      const out = await run(`${q(PY)} ${q(file)}`, { timeout: Math.min(Number(args.timeout_ms) || 60000, 120000) });
      fs.rmSync(file, { force: true });
      return out;
    }
    if (name === 'pip_install') {
      if (!/^[A-Za-z0-9_.\-\[\]=<>,]+$/.test(String(args.pkg || ''))) return '包名不合法';
      return await run(`${q(PIP)} install ${q(args.pkg)}`, { timeout: 180000 });
    }
    return null;
  },
};
