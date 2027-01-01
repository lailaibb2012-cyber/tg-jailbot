// 挂伺服器（Vercel 部署）存储与 API
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';
// 品牌前缀：所有站点链接统一带 maomao-

const FILE = path.join(cfg.dataDir, 'deploy.json');
const TOKENS = path.join(cfg.root, '.tokens.json');

function load() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; } }
let db = load();
function save() {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
}

function rec(id) {
  const k = String(id);
  if (!db[k]) { db[k] = { extraSlots: 0, sites: [] }; save(); }
  if (!Array.isArray(db[k].sites)) db[k].sites = [];
  return db[k];
}

export function slotsOf(id) { return 1 + (rec(id).extraSlots || 0); }
export function addDeploySlots(id, n) { const r = rec(id); r.extraSlots += Math.max(0, Math.round(n)); save(); return r.extraSlots; }
export function listSites(id) { return rec(id).sites; }
export function addSite(id, site) { const r = rec(id); r.sites.push(site); save(); }
export function removeSite(id, project) {
  const r = rec(id);
  const i = r.sites.findIndex((s) => s.project === project || s.id === project);
  if (i < 0) return null;
  const [s] = r.sites.splice(i, 1);
  save();
  return s;
}
export function allSites() {
  const out = [];
  for (const [uid, v] of Object.entries(db)) for (const s of v.sites || []) out.push({ userId: uid, ...s });
  return out;
}

export function tokens() {
  try { return JSON.parse(fs.readFileSync(TOKENS, 'utf8')); } catch { return {}; }
}

// ---------- Netlify（大陆部分地区可用） ----------
function crc32(buf) {
  let c;
  const table = [];
  for (let n = 0; n < 256; n++) {
    c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  let crc = 0 ^ (-1);
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xFF];
  return (crc ^ (-1)) >>> 0;
}

function makeZip(files) {
  const zlib = require('node:zlib');
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const data = f.data;
    const comp = zlib.deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([Buffer.concat(locals), cd, end]);
}

export async function netlifyDeploy({ name, files, siteId }) {
  const t = tokens().netlify?.token;
  if (!t) throw new Error('没有 Netlify 令牌');
  const zipFiles = files.map((f) => ({
    name: f.file,
    data: f.encoding === 'base64' ? Buffer.from(f.data, 'base64') : Buffer.from(f.data, 'utf8'),
  }));
  const zip = makeZip(zipFiles);
  // 建站时带上项目名 → 子域名就是项目名（maomao-xxx.netlify.app）
  let target = siteId;
  if (!target) {
    const cr = await fetch('https://api.netlify.com/api/v1/sites', {
      method: 'POST',
      headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const cj = await cr.json().catch(() => ({}));
    if (cr.ok && cj.id) target = cj.id;
    // 名字被占用时回落：不传 siteId，让 Netlify 随机分配
  }
  const url = target
    ? `https://api.netlify.com/api/v1/sites/${target}/deploys`
    : 'https://api.netlify.com/api/v1/sites';
  const res = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${t}`, 'content-type': 'application/zip' },
    body: zip,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j?.message || `Netlify ${res.status}`);
  const sub = j.subdomain || (j.site && j.site.name) || name;
  return {
    id: target || j.site_id || siteId || j.id,
    project: sub || name,
    url: `https://${sub}.netlify.app`,
    state: 'ready',
  };
}

export async function netlifyDelete(siteId) {
  const t = tokens().netlify?.token;
  if (!t || !siteId) return false;
  const res = await fetch(`https://api.netlify.com/api/v1/sites/${siteId}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${t}` },
  });
  return res.ok;
}

export async function vercelDeploy({ name, files, token }) {
  const t = token || tokens().vercel?.token;
  if (!t) throw new Error('没有 Vercel 令牌');
  const res = await fetch('https://api.vercel.com/v13/deployments?skipAutoDetectionConfirmation=1', {
    method: 'POST',
    headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name, target: 'production', projectSettings: { framework: null }, files }),
  });
  const j = await res.json();
  if (!res.ok) throw new Error(j?.error?.message || JSON.stringify(j).slice(0, 300));
  const url = j.alias?.[0] ? `https://${j.alias[0]}` : `https://${j.url}`;
  return { id: j.id, project: j.project?.name || name, url, state: j.readyState || j.status };
}

export async function vercelDelete(projectId, token) {
  const t = token || tokens().vercel?.token;
  if (!t || !projectId) return false;
  const res = await fetch(`https://api.vercel.com/v9/projects/${projectId}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${t}` },
  });
  return res.ok;
}

// 把目录打成 Vercel 部署用的文件数组（文本 utf-8，二进制 base64）
export function collectFiles(dir, { maxSize = 2 * 1024 * 1024 } = {}) {
  const files = [];
  const walk = (d, base = '') => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const fp = path.join(d, e.name);
      const rel = base ? `${base}/${e.name}` : e.name;
      if (e.isDirectory()) { walk(fp, rel); continue; }
      const buf = fs.readFileSync(fp);
      if (buf.length > maxSize) continue;
      const isText = /\.(html?|css|js|mjs|json|txt|md|svg|xml|yml|yaml|webmanifest)$/i.test(e.name);
      files.push(isText
        ? { file: rel, data: buf.toString('utf8'), encoding: 'utf-8' }
        : { file: rel, data: buf.toString('base64'), encoding: 'base64' });
    }
  };
  walk(dir);
  return files;
}

// ---------- EdgeOne Pages（中国大陆节点，需要 API Token） ----------
// 说明：EdgeOne 的匿名部署链接是「带 token 才能访问」的私有预览（无 cookie 访问返回 401），
// 无法公开分享。要得到可公开访问的大陆站点，必须在 EdgeOne 控制台创建 API Token（需实名）。
export function edgeoneAvailable() {
  const t = process.env.EDGEONE_API_TOKEN || tokens().edgeone?.token;
  return !!t;
}

export async function edgeoneDeploy({ dir, name }) {
  const fs = require('node:fs');
  const os = require('node:os');
  const cp = require('node:child_process');
  const token = process.env.EDGEONE_API_TOKEN || tokens().edgeone?.token;
  if (!token) throw new Error('缺少 EdgeOne API Token（在 EdgeOne 控制台 → API Token 创建，需要实名认证）');

  // 优先用已安装的 CLI，否则用 npx
  const cliCandidates = [
    'node_modules/edgeone/edgeone-dist/cli.js',
    '/tmp/eotest/node_modules/edgeone/edgeone-dist/cli.js',
  ];
  let cli = null;
  for (const p of cliCandidates) if (fs.existsSync(p)) { cli = `node ${p}`; break; }
  if (!cli) cli = 'npx -y edgeone@1.7.16';

  const projName = (name || 'site').replace(/[^a-z0-9-]/gi, '-').toLowerCase().slice(0, 40);
  const cmd = `${cli} makers deploy ${JSON.stringify(dir)} -n ${JSON.stringify(projName)} -t ${JSON.stringify(token)} -a chinese-mainland --json`;
  const out = cp.execSync(cmd, { encoding: 'utf8', timeout: 300000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  const line = String(out).trim().split('\n').filter((l) => l.trim().startsWith('{')).pop();
  if (!line) throw new Error('EdgeOne 返回不可解析：' + String(out).slice(-300));
  const j = JSON.parse(line);
  if (j.status !== 'success' || !j.url) throw new Error('EdgeOne 部署失败：' + (j.message || JSON.stringify(j).slice(0, 200)));
  return { id: j.projectId, project: projName, url: j.url, state: 'ready' };
}

export async function edgeoneDelete() {
  // EdgeOne 删除项目需要控制台操作或额外 API，这里只做本地记录清理
  return true;
}
