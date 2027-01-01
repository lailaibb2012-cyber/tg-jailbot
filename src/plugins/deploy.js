// 挂伺服器插件：支持 Netlify（大陆部分地区可访问）与 Vercel（海外）
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../config.js';
// 统一品牌前缀：所有站点链接都带 maomao-
import {
  slotsOf, listSites, addSite, removeSite,
  vercelDeploy, vercelDelete, netlifyDeploy, netlifyDelete, collectFiles,
  edgeoneDeploy, edgeoneDelete, edgeoneAvailable,
} from '../deploy.js';
import { resolveAny } from './util.js';

const PROVIDERS = {
  netlify: {
    label: 'Netlify',
    region: '大陆部分地区可访问',
    deploy: netlifyDeploy,
    remove: (s) => netlifyDelete(s.id),
  },
  vercel: {
    label: 'Vercel',
    region: '仅海外地区可访问',
    deploy: vercelDeploy,
    remove: (s) => vercelDelete(s.id),
  },
  edgeone: {
    label: 'EdgeOne',
    region: '中国大陆节点（需 API Token）',
    deploy: (o) => edgeoneDeploy(o),
    remove: (s) => edgeoneDelete(s.id),
  },
};

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'deploy_site',
      description: '挂伺服器：把网站目录部署上线，返回公网链接。provider=netlify（大陆部分地区可访问，推荐大陆用户）或 vercel（海外）。每人默认 1 个名额。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '网站目录（含 index.html）' },
          name: { type: 'string', description: '项目名（英文小写+连字符），默认自动生成' },
          provider: { type: 'string', enum: ['netlify', 'vercel'], description: '部署平台：netlify（大陆部分地区可访问，推荐）、vercel（仅海外）' },
        },
        required: ['dir'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'undeploy_site',
      description: '下线并删除自己挂的一个伺服器。',
      parameters: {
        type: 'object',
        properties: { project: { type: 'string', description: '项目名，不填删最近一个' } },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'my_sites',
      description: '查看自己挂了哪些伺服器、用的是哪个平台、还剩几个名额。',
      parameters: { type: 'object', properties: {} },
    },
  },
];

function slug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'site';
}

function fmtSite(s) {
  const p = PROVIDERS[s.provider] || PROVIDERS.vercel;
  return `${s.project} → ${s.url}（${p.label}·${p.region}）`;
}

export default {
  name: 'deploy',
  tools: TOOLS,
  async run(name, args, ctx) {
    if (!['deploy_site', 'undeploy_site', 'my_sites'].includes(name)) return null;
    const userId = ctx?.userId;
    if (!userId) return '缺少用户上下文';

    if (name === 'my_sites') {
      const sites = listSites(userId);
      const slots = slotsOf(userId);
      if (!sites.length) return `你还没挂伺服器。名额：${sites.length}/${slots}`;
      return `名额：${sites.length}/${slots}\n` + sites.map(fmtSite).join('\n');
    }

    if (name === 'undeploy_site') {
      const sites = listSites(userId);
      if (!sites.length) return '你还没有挂过伺服器。';
      const target = args.project ? sites.find((s) => s.project === args.project) : sites[sites.length - 1];
      if (!target) return `找不到项目：${args.project}`;
      const p = PROVIDERS[target.provider] || PROVIDERS.vercel;
      await Promise.resolve(p.remove(target)).catch(() => false);
      removeSite(userId, target.project);
      return `已下线：${target.project} (${target.url})`;
    }

    if (name === 'deploy_site') {
      const dir = resolveAny(args.dir);
      if (!fs.existsSync(path.join(dir, 'index.html'))) return `目录里没有 index.html: ${dir}`;
      const sites = listSites(userId);
      const slots = slotsOf(userId);
      if (sites.length >= slots) {
        return `名额已满（${sites.length}/${slots}）。需要充值伺服器名额：用 /redeem 兑换「挂伺服器名额」，或用 /slots 查看名额。`;
      }

      let providerKey = PROVIDERS[args.provider] ? args.provider : 'netlify';
      if (providerKey === 'edgeone' && !edgeoneAvailable()) {
        return 'EdgeOne 需要腾讯云实名认证 + API Token，当前未配置。请改用 provider=netlify（大陆部分地区可访问）。';
      }
      const provider = PROVIDERS[providerKey];
      const files = collectFiles(dir);
      if (!files.length) return '目录是空的';

      const brand = cfg.siteBrand || 'maomao';
      const project = `${brand}-${slug(args.name || path.basename(dir))}`;
      let r;
      try {
        r = await provider.deploy({ name: project, files });
      } catch (e) {
        return `部署失败（${provider.label}）：${e.message}`;
      }
      addSite(userId, { project: r.project, id: r.id, url: r.url, provider: providerKey, ts: Date.now() });
      return [
        `✅ 已上线：${r.url}`,
        `平台：${provider.label}`,
        `⚠️ 访问范围：${provider.region}`,
        `名额：${listSites(userId).length}/${slots}`,
      ].join('\n');
    }
    return null;
  },
};