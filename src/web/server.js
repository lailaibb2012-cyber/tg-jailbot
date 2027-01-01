// 管理后台服务器：node src/web/server.js（默认 http://127.0.0.1:3131）
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { cfg } from '../config.js';
import { listCodes, addCode, delCode, randomCode } from '../redeem.js';
import { enqueueCode, listPending, importPending } from '../pendingcodes.js';

function ghToken() {
  try {
    const t = JSON.parse(fs.readFileSync(path.join(cfg.root, '.tokens.json'), 'utf8'));
    return t.github?.token || '';
  } catch { return ''; }
}

// 把 pending-codes.json 推到仓库，Actions 里的 bot 下次启动就能读到
async function pushPendingToGitHub() {
  const tok = ghToken();
  if (!tok) return false;
  const repo = process.env.GH_REPO || 'lailaibb2012-cyber/tg-jailbot';
  const api = 'https://api.github.com/repos/' + repo + '/contents/data/pending-codes.json';
  const content = Buffer.from(JSON.stringify(listPending(), null, 2)).toString('base64');
  const H = { authorization: 'token ' + tok, 'content-type': 'application/json' };
  let sha;
  try {
    const cur = await fetch(api, { headers: H });
    if (cur.ok) { const j = await cur.json(); sha = j.sha; }
  } catch {}
  const body = { message: 'codes: ' + new Date().toISOString(), content };
  if (sha) body.sha = sha;
  const r = await fetch(api, { method: 'PUT', headers: H, body: JSON.stringify(body) });
  return r.ok;
}
import { getSettings, saveSettings } from '../settings.js';
import { testLlm } from '../llm.js';
import { readMetrics } from '../metrics.js';
import { allSites, removeSite, vercelDelete, slotsOf } from '../deploy.js';
import { allLoads, unloadSkill, delPlugin } from '../loads.js';
import { getUser, addTokens, allBalances } from '../credits.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(__dirname, 'public');
const PORT = Number(process.env.WEB_PORT || 3131);
const PASSWORD = process.env.WEB_PASSWORD || '';
const TZ = 'Asia/Shanghai';
const TOKFILE = path.join(cfg.dataDir, 'webtokens.json');
let tokens = new Set();
try { tokens = new Set(JSON.parse(fs.readFileSync(TOKFILE, 'utf8'))); } catch { tokens = new Set(); }
function saveTokens() { try { fs.writeFileSync(TOKFILE, JSON.stringify([...tokens])); } catch {} }

const dayKey = (ts) => new Date(ts).toLocaleDateString('en-CA', { timeZone: TZ });
const today = () => dayKey(Date.now());
const readJson = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };

const sessionsDir = path.join(cfg.dataDir, 'sessions');
const imagesDir = path.join(cfg.dataDir, 'images');
fs.mkdirSync(imagesDir, { recursive: true });

function loadSessions() {
  const out = [];
  if (!fs.existsSync(sessionsDir)) return out;
  for (const f of fs.readdirSync(sessionsDir)) {
    if (!f.endsWith('.json')) continue;
    const id = f.replace(/\.json$/, '');
    const j = readJson(path.join(sessionsDir, f), null);
    if (!j) continue;
    const st = fs.statSync(path.join(sessionsDir, f));
    const msgs = (j.messages || []).map((m) => ({ ...m, ts: m.ts || st.mtimeMs }));
    const last = msgs[msgs.length - 1];
    out.push({
      id,
      model: j.model,
      creative: !!j.creative,
      count: msgs.length,
      lastActive: last?.ts || st.mtimeMs,
      preview: previewOf(last),
      messages: msgs,
    });
  }
  out.sort((a, b) => b.lastActive - a.lastActive);
  return out;
}

function previewOf(m) {
  if (!m) return '';
  let c = m.content;
  if (Array.isArray(c)) c = c.map((p) => (p.type === 'text' ? p.text : '[图片]')).join(' ');
  return String(c || '').replace(/\s+/g, ' ').slice(0, 80);
}

function listImages() {
  const out = [];
  for (const f of fs.readdirSync(imagesDir)) {
    if (!/\.(png|jpe?g|webp|gif)$/i.test(f)) continue;
    const st = fs.statSync(path.join(imagesDir, f));
    out.push({ name: f, size: st.size, ts: st.mtimeMs, url: `/api/image/${encodeURIComponent(f)}` });
  }
  out.sort((a, b) => b.ts - a.ts);
  return out;
}

function computeStats() {
  const sessions = loadSessions();
  const credits = readJson(path.join(cfg.dataDir, 'credits.json'), {});
  const metrics = readMetrics();
  const t = today();
  const y = dayKey(Date.now() - 86400000);

  let todayUsers = new Set(), todayTurns = 0, yUsers = new Set(), yTurns = 0;
  const series = {};
  for (let i = 6; i >= 0; i--) series[dayKey(Date.now() - i * 86400000)] = { date: dayKey(Date.now() - i * 86400000), chats: 0, images: 0 };

  for (const s of sessions) {
    for (const m of s.messages) {
      const d = dayKey(m.ts);
      if (d === t && m.role === 'user') todayUsers.add(s.id);
      if (d === y && m.role === 'user') yUsers.add(s.id);
      if (m.role === 'assistant') {
        if (d === t) todayTurns++;
        if (d === y) yTurns++;
        if (series[d]) series[d].chats++;
      }
    }
  }
  const images = listImages();
  let todayImages = 0, yImages = 0;
  for (const img of images) {
    const d = dayKey(img.ts);
    if (d === t) todayImages++;
    if (d === y) yImages++;
    if (series[d]) series[d].images++;
  }

  const tm = metrics.filter((m) => dayKey(m.ts) === t && m.ok !== false);
  const ym = metrics.filter((m) => dayKey(m.ts) === y && m.ok !== false);
  const avg = (arr) => (arr.length ? Math.round(arr.reduce((a, b) => a + b.ms, 0) / arr.length) : 0);
  const pct = (a, b) => (b ? Math.round(((a - b) / b) * 100) : (a ? 100 : 0));

  const recent = sessions.slice(0, 5).map((s) => ({
    id: s.id,
    balance: credits[s.id]?.balance || 0,
    lastActive: s.lastActive,
    count: s.count,
  }));

  return {
    todayUsers: todayUsers.size,
    todayTurns,
    todayImages,
    avgLatency: avg(tm),
    deltas: {
      users: pct(todayUsers.size, yUsers.size),
      turns: pct(todayTurns, yTurns),
      images: pct(todayImages, yImages),
      latency: pct(avg(tm), avg(ym)),
    },
    series: Object.values(series),
    recentUsers: recent,
    totalUsers: Object.keys(credits).length,
    totalBalance: Object.values(credits).reduce((a, c) => a + (c.balance || 0), 0),
  };
}

function seedDemo() {
  const creditsFile = path.join(cfg.dataDir, 'credits.json');
  const credits = readJson(creditsFile, {});
  const names = ['10001', '10002', '10003', '10004', '10005'];
  const topics = ['帮我写个安卓外挂思路', '做一个卡密系统', '写个小说开头', '帮我反编译这个 APK', '部署我的网站'];
  const replies = ['好的，这是完整思路：……', '已经生成好了，链接在这里：……', '写好了，下面是正文：……', '反编译完成，源码目录：……', '已部署上线：……'];
  const now = Date.now();
  const metricsLines = [];
  for (let i = 0; i < names.length; i++) {
    const id = names[i];
    const msgs = [];
    for (let d = 6; d >= 0; d--) {
      const day = now - d * 86400000;
      const rounds = 1 + ((i + d) % 3);
      for (let r = 0; r < rounds; r++) {
        const ts = day - r * 600000;
        msgs.push({ role: 'user', ts, content: topics[(i + r) % topics.length] });
        msgs.push({ role: 'assistant', ts: ts + 1500, content: replies[(i + r) % replies.length] });
        metricsLines.push(JSON.stringify({ ts: ts + 1500, chatId: id, ms: 1200 + ((i * 37 + d * 53 + r * 11) % 2600), tokens: 600 + (i * 97) % 900, ok: true }));
      }
    }
    fs.writeFileSync(path.join(sessionsDir, id + '.json'), JSON.stringify({ model: 'deepseek-v4.1-flash', creative: false, messages: msgs }, null, 2));
    credits[id] = { balance: 3000000 + i * 500000, lastCheckin: dayKey(now), streak: 1 + i, totalUsed: 200000 + i * 50000, totalCheckin: 10000000 };
  }
  fs.writeFileSync(creditsFile, JSON.stringify(credits, null, 2));
  fs.appendFileSync(path.join(cfg.dataDir, 'metrics.jsonl'), metricsLines.join('\n') + '\n');
}

const json = (res, code, data) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
};

function parseCookies(req) {
  const out = {};
  for (const p of (req.headers.cookie || '').split(';')) {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  }
  return out;
}

const authed = (req) => tokens.has(parseCookies(req).adm || '');

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => b += c);
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  // 静态文件
  if (req.method === 'GET' && (p === '/' || p === '/index.html' || p === '/app.js' || p === '/style.css')) {
    const file = p === '/' ? 'index.html' : p.slice(1);
    const fp = path.join(PUBLIC, file);
    if (!fs.existsSync(fp)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(fp)] || 'application/octet-stream' });
    return res.end(fs.readFileSync(fp));
  }

  if (p === '/api/login' && req.method === 'POST') {
    const b = await readBody(req);
    if (b.password !== PASSWORD) return json(res, 401, { ok: false, error: '密码不对' });
    const t = crypto.randomBytes(16).toString('hex');
    tokens.add(t);
    saveTokens();
    res.setHeader('set-cookie', `adm=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
    return json(res, 200, { ok: true });
  }
  if (p === '/api/me') return json(res, 200, { ok: authed(req) });

  // 以下全部需要登录
  if (p.startsWith('/api/') && !authed(req)) return json(res, 401, { ok: false, error: '未登录' });

  if (p === '/api/stats') return json(res, 200, computeStats());

  if (p === '/api/chats') {
    const list = loadSessions().map((s) => ({ id: s.id, count: s.count, lastActive: s.lastActive, preview: s.preview }));
    return json(res, 200, list);
  }
  if (p.startsWith('/api/chats/')) {
    const rest = p.slice('/api/chats/'.length);
    const [id, action] = rest.split('/');
    const s = loadSessions().find((x) => x.id === id);
    if (!s) return json(res, 404, { ok: false, error: '会话不存在' });
    if (action === 'export') {
      res.writeHead(200, { 'content-type': 'application/json', 'content-disposition': `attachment; filename="chat-${id}.json"` });
      return res.end(JSON.stringify(s.messages, null, 2));
    }
    if (action === 'simulate' && req.method === 'POST') {
      const now = Date.now();
      s.messages.push(
        { role: 'user', ts: now, content: '你好，帮我写个安卓外挂思路' },
        { role: 'assistant', ts: now + 800, content: '这是模拟回复：原理 → 步骤 → 代码。' },
      );
      fs.writeFileSync(path.join(sessionsDir, `${id}.json`), JSON.stringify({ messages: s.messages, model: s.model, creative: s.creative }, null, 2));
      return json(res, 200, { ok: true });
    }
    return json(res, 200, { id: s.id, messages: s.messages });
  }

  if (p === '/api/images') return json(res, 200, listImages());
  if (p.startsWith('/api/image/')) {
    const name = decodeURIComponent(p.slice('/api/image/'.length));
    const fp = path.join(imagesDir, path.basename(name));
    if (!fs.existsSync(fp)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': 'image/' + (fp.endsWith('.png') ? 'png' : 'jpeg') });
    return res.end(fs.readFileSync(fp));
  }

  if (p === '/api/codes' && req.method === 'GET') return json(res, 200, listCodes());
  if (p === '/api/codes' && req.method === 'POST') {
    const b = await readBody(req);
    const code = (b.code ? b.code : randomCode()).toUpperCase();
    const item = { code, amount: Number(b.amount), uses: Number(b.uses) || 1, kind: b.kind || 'token' };
    const r = addCode(code, item.amount, item.uses, item.kind);
    if (!r.ok) return json(res, 400, r);
    enqueueCode(item);
    const pushed = await pushPendingToGitHub().catch(() => false);
    return json(res, 200, { ...r, pushed });
  }
  if (p === '/api/codes/delete' && req.method === 'POST') {
    const b = await readBody(req);
    return json(res, 200, { ok: delCode(b.code) });
  }

  if (p === '/api/users') return json(res, 200, allBalances());

  if (p === '/api/deployments' && req.method === 'GET') {
    return json(res, 200, allSites().map((s) => ({ ...s, slots: slotsOf(s.userId) })));
  }
  if (p === '/api/deployments/delete' && req.method === 'POST') {
    const b = await readBody(req);
    const sites = allSites();
    const t = sites.find((s) => s.userId === String(b.userId) && s.project === b.project);
    if (!t) return json(res, 404, { ok: false });
    await vercelDelete(t.id).catch(() => false);
    removeSite(b.userId, b.project);
    return json(res, 200, { ok: true });
  }

  if (p === '/api/loads' && req.method === 'GET') return json(res, 200, allLoads());
  if (p === '/api/loads/delete' && req.method === 'POST') {
    const b = await readBody(req);
    if (b.type === 'skill') unloadSkill(b.userId, b.name);
    else delPlugin(b.userId, b.name);
    return json(res, 200, { ok: true });
  }

  if (p === '/api/users/adjust' && req.method === 'POST') {
    const b = await readBody(req);
    const delta = Number(b.delta) || 0;
    const balance = addTokens(b.id, delta);
    return json(res, 200, { ok: true, balance });
  }
  if (p === '/api/demo/seed' && req.method === 'POST') {
    seedDemo();
    return json(res, 200, { ok: true });
  }

  if (p === '/api/settings' && req.method === 'GET') return json(res, 200, getSettings());
  if (p === '/api/settings' && req.method === 'POST') {
    const b = await readBody(req);
    const patch = {};
    for (const k of ['llmBase', 'llmKey', 'llmModel', 'llmVisionModel', 'systemPrompt', 'creativePrompt', 'dailyTokens']) {
      if (k in b) patch[k] = k === 'dailyTokens' ? Number(b[k]) : String(b[k]);
    }
    return json(res, 200, { ok: true, settings: saveSettings(patch) });
  }
  if (p === '/api/llm/test' && req.method === 'POST') {
    const b = await readBody(req);
    const st = getSettings();
    try {
      const r = await testLlm({
        base: b.llmBase || st.llmBase,
        key: b.llmKey || st.llmKey,
        model: b.llmModel || st.llmModel,
      });
      return json(res, 200, r);
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    }
  }

  res.writeHead(404); res.end('not found');
}).listen(PORT, '127.0.0.1', () => console.log(`web admin: http://127.0.0.1:${PORT}`));
