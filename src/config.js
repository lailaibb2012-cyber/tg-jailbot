// 零依赖配置加载器：读取同目录/项目根目录的 .env
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function loadEnvFile() {
  const p = path.join(ROOT, '.env');
  if (!fs.existsSync(p)) return;
  const txt = fs.readFileSync(p, 'utf8');
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 0) continue;
    const k = line.slice(0, i).trim();
    let v = line.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (!(k in process.env)) process.env[k] = v;
  }
}
loadEnvFile();

const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};

export const cfg = {
  root: ROOT,
  dataDir: path.join(ROOT, 'data'),
  workDir: process.env.WORK_DIR || path.join(ROOT, 'data', 'work'),
  userSpaceRoot: process.env.USER_SPACE_ROOT || path.join(ROOT, 'data', 'userspace'),
  userSpaceQuota: num(process.env.USER_SPACE_QUOTA, 3 * 1024 * 1024 * 1024),

  token: process.env.TELEGRAM_BOT_TOKEN || '',
  apiBase: process.env.TELEGRAM_API_BASE || 'https://api.telegram.org',

  llmBase: (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
  llmKey: process.env.LLM_API_KEY || '',
  llmBackupKey: process.env.LLM_API_KEY_BACKUP || '',
  llmBackupModel: process.env.LLM_BACKUP_MODEL || 'claude-sonnet-5-6',
  llmModel: process.env.LLM_MODEL || 'gpt-4o-mini',
  llmVisionModel: process.env.LLM_VISION_MODEL || '',

  // 允许使用 bot 的 telegram 用户 id，逗号分隔；留空 = 任何人
  allowedUsers: (process.env.ALLOWED_USERS || '')
    .split(',').map((s) => s.trim()).filter(Boolean).map(Number),
  adminUsers: (process.env.ADMIN_USERS || '')
    .split(',').map((s) => s.trim()).filter(Boolean).map(Number),

  siteBrand: process.env.SITE_BRAND || 'maomao',
  maxConcurrent: num(process.env.MAX_CONCURRENT, 6),
  queueLimit: num(process.env.QUEUE_LIMIT, 40),
  maxSteps: num(process.env.MAX_TOOL_STEPS, 200),
  refInviter: num(process.env.REF_INVITER, 1000000),
  refInvitee: num(process.env.REF_INVITEE, 500000),
  dailyTokens: num(process.env.DAILY_TOKENS, 1000000),
  tz: process.env.TZ_NAME || 'Asia/Shanghai',
  toolsDefault: (process.env.TOOLS_DEFAULT || 'off') === 'on',
  maxHistory: num(process.env.MAX_HISTORY, 40),
  maxTokens: num(process.env.MAX_TOKENS, 16384),
  temperature: num(process.env.TEMPERATURE, 0.8),
  reasoningEffort: process.env.REASONING_EFFORT || '',
  toolOutputLimit: num(process.env.TOOL_OUTPUT_LIMIT, 8000),
  bashTimeoutMs: num(process.env.BASH_TIMEOUT_MS, 30000),
};

if (!fs.existsSync(cfg.dataDir)) fs.mkdirSync(cfg.dataDir, { recursive: true });
if (!fs.existsSync(cfg.workDir)) fs.mkdirSync(cfg.workDir, { recursive: true });
