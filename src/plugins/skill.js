// Skill 插件：扫描 SKILL.md，把技能包内容提供给模型
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../config.js';

const ROOTS = [
  path.join(cfg.dataDir, 'skills'),
  '/storage/emulated/0/DSH',
  '/data/user/0/app.dsh.mobile/files/dsh-home/skills',
];

export const ZH = {
  'academy-guide': ['学院指南', '官方入门指南，介绍技能系统的用法与最佳实践。'],
  'algorithmic-art': ['算法艺术', '用 p5.js 生成艺术：流场、粒子、分形、可交互参数。'],
  'brand-guidelines': ['品牌规范', '套用官方品牌配色、字体与视觉规范。'],
  'canvas-design': ['画布设计', '做海报、封面、视觉图等平面设计。'],
  'claude-api': ['Claude API', '调用 Claude API 的接口说明与示例。'],
  'discernment-nudge': ['判断力提示', '在关键决策处提醒你多核对一步。'],
  'doc-coauthoring': ['文档协作', '和你一起写文档、改稿、对齐结构。'],
  'docx': ['Word 文档', '创建、读取、编辑 .docx；目录、页眉页脚、表格、批注、修订。'],
  'frontend-design': ['前端设计', '做网页前端界面：布局、配色、组件、交互。'],
  'internal-comms': ['内部沟通', '写公告、周报、内部通知等文案。'],
  'mcp-builder': ['MCP 构建器', '从零写一个 MCP 服务器，给 AI 接工具。'],
  'pdf': ['PDF 处理', '读取、拆分、合并、填表、提取 PDF 内容。'],
  'pptx': ['PPT 演示', '生成、编辑 PowerPoint 演示文稿。'],
  'skill-creator': ['技能创建器', '写一个新的 SKILL.md 技能包。'],
  'slack-gif-creator': ['Slack 动图', '做 Slack 用的动图/表情。'],
  'theme-factory': ['主题工厂', '生成一整套配色与主题风格。'],
  'web-artifacts-builder': ['网页组件', '生成可交互的网页小应用/组件。'],
  'webapp-testing': ['网页测试', '用浏览器自动化测试网页应用。'],
  'xlsx': ['Excel 表格', '创建、读取、编辑 .xlsx；公式、图表、透视表。'],
  'kami-system': ['网页发布', '把网站/卡网发布上线：Vercel 后端 + 前端页面 + 配套 App + 公网链接。'],
  'zaka-reverse-apk': ['APK 逆向', '反编译 APK、改包、回编译、签名、去广告、汉化。'],
};

export function scan() {
  const found = [];
  for (const root of ROOTS) {
    if (!fs.existsSync(root)) continue;
    for (const name of fs.readdirSync(root)) {
      const dir = path.join(root, name);
      let st;
      try { st = fs.statSync(dir); } catch { continue; }
      if (!st.isDirectory()) continue;
      const skillFile = path.join(dir, 'SKILL.md');
      if (!fs.existsSync(skillFile)) continue;
      const head = fs.readFileSync(skillFile, 'utf8').split('\n').slice(0, 12).join('\n');
      const desc = (head.match(/^description:\s*(.+)$/m) || [])[1] || '';
      const fmName = (head.match(/^name:\s*(.+)$/m) || [])[1] || name;
      const zh = ZH[fmName.trim()] || ZH[name] || null;
      found.push({ name: fmName.trim(), dir, desc: zh ? zh[1] : desc.trim().slice(0, 200), title: zh ? zh[0] : fmName.trim() });
    }
  }
  return found;
}

function findSkill(name) {
  const all = scan();
  return all.find((s) => s.name === name || path.basename(s.dir) === name);
}

function listFiles(dir, base = '') {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(path.join(dir, e.name), rel));
    else out.push(rel);
  }
  return out;
}

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'skill_list',
      description: '列出已安装的技能包（SKILL.md）。',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'skill_read',
      description: '读取某个技能包的 SKILL.md（或指定文件）。用技能前先读它，然后严格按里面的流程做。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '技能名，如 kami-system / zaka-reverse-apk' },
          file: { type: 'string', description: '可选：技能目录下的相对路径，如 references/kami-api.md' },
        },
        required: ['name'],
      },
    },
  },
];

export function skillInfo(name) {
  const sk = findSkill(name);
  if (!sk) return null;
  return { name: sk.name, title: sk.title, desc: sk.desc, files: listFiles(sk.dir).slice(0, 30) };
}

export default {
  name: 'skill',
  tools: TOOLS,
  async run(name, args) {
    if (name === 'skill_list') {
      const all = scan();
      if (!all.length) return '没有找到技能包';
      return all.map((s) => `- ${s.name}（${s.title}）\n  ${s.desc}`).join('\n');
    }
    if (name === 'skill_read') {
      const s = findSkill(args.name);
      if (!s) return `找不到技能: ${args.name}\n可用: ${scan().map((x) => x.name).join(', ')}`;
      const target = args.file ? path.join(s.dir, args.file) : path.join(s.dir, 'SKILL.md');
      if (!target.startsWith(s.dir) || !fs.existsSync(target)) {
        return `文件不存在: ${args.file}\n技能目录包含: ${listFiles(s.dir).join(', ')}`;
      }
      const txt = fs.readFileSync(target, 'utf8');
      return txt.length > cfg.toolOutputLimit ? txt.slice(0, cfg.toolOutputLimit) + `\n…[截断，共 ${txt.length} 字符]` : txt;
    }
    return null;
  },
};
