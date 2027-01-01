// 保活守护：每 30 秒检查 bot / 网页后台 / 隧道 / Vercel 反代，挂了自动拉起
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const PUBLIC = path.join(ROOT, 'src', 'web', 'public');
const TUNNEL_STATE = path.join(DATA, 'tunnel.json');
const TUNNEL_LOG = path.join(DATA, 'tunnel.log');
const SSH = process.env.SSH_BIN || '/data/user/0/app.dsh.mobile/files/engine/extensions/openssh/bin/ssh';
const WEB_PORT = Number(process.env.WEB_PORT || 3131);
const VERCEL_PROJECT = process.env.VERCEL_PROJECT || 'tg-jailbot-admin';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

function tokens() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, '.tokens.json'), 'utf8')); } catch { return {}; }
}

function pidsMatching(re) {
  try {
    const out = execSync('ps -A -o pid,comm,args 2>/dev/null || true', { encoding: 'utf8', shell: '/system/bin/sh' });
    return out.split('\n').filter((l) => re.test(l)).map((l) => Number(l.trim().split(/\s+/)[0])).filter(Boolean);
  } catch { return []; }
}

function spawnDetached(cmd, args, logFile) {
  const out = fs.openSync(logFile, 'a');
  const child = spawn(cmd, args, { cwd: ROOT, detached: true, stdio: ['ignore', out, out] });
  child.unref();
  return child.pid;
}

function ensureBot() {
  if (pidsMatching(/node .*src\/index\.js/).length) return false;
  spawnDetached(process.execPath, ['src/index.js'], path.join(DATA, 'bot.log'));
  log('bot 不在，已拉起');
  return true;
}

function ensureWeb() {
  if (pidsMatching(/node .*src\/web\/server\.js/).length) return false;
  spawnDetached(process.execPath, ['src/web/server.js'], path.join(DATA, 'web.log'));
  log('web 不在，已拉起');
  return true;
}

function readTunnel() {
  try { return JSON.parse(fs.readFileSync(TUNNEL_STATE, 'utf8')); } catch { return null; }
}

async function tunnelOk(url) {
  if (!url) return false;
  try {
    const r = await fetch(url + '/api/me', { signal: AbortSignal.timeout(8000) });
    const t = await r.text();
    return t.includes('"ok"');
  } catch { return false; }
}

async function startTunnel() {
  for (const p of pidsMatching(/ssh .*localhost\.run/)) { try { process.kill(p); } catch {} }
  try { fs.writeFileSync(TUNNEL_LOG, ''); } catch {}
  spawnDetached(SSH, [
    '-o', 'StrictHostKeyChecking=no',
    '-o', 'UserKnownHostsFile=/dev/null',
    '-o', 'ServerAliveInterval=20',
    '-o', 'ServerAliveCountMax=3',
    '-o', 'ExitOnForwardFailure=yes',
    '-R', `80:127.0.0.1:${WEB_PORT}`,
    'nokey@localhost.run',
  ], TUNNEL_LOG);
  for (let i = 0; i < 20; i++) {
    await sleep(1000);
    const txt = fs.existsSync(TUNNEL_LOG) ? fs.readFileSync(TUNNEL_LOG, 'utf8') : '';
    const m = txt.match(/([a-z0-9]+\.app\.lhr\.life)/);
    if (m) {
      const url = 'https://' + m[1];
      fs.writeFileSync(TUNNEL_STATE, JSON.stringify({ url, ts: Date.now() }, null, 2));
      log('新隧道:', url);
      return url;
    }
  }
  log('隧道启动失败');
  return null;
}

async function redeployVercel(destUrl) {
  const t = tokens().vercel?.token;
  if (!t) return;
  const files = [
    { file: 'index.html', data: fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8'), encoding: 'utf-8' },
    { file: 'app.js', data: fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8'), encoding: 'utf-8' },
    { file: 'style.css', data: fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8'), encoding: 'utf-8' },
    {
      file: 'vercel.json',
      data: JSON.stringify({ version: 2, rewrites: [{ source: '/api/:path*', destination: `${destUrl}/api/:path*` }] }, null, 2),
      encoding: 'utf-8',
    },
  ];
  const res = await fetch('https://api.vercel.com/v13/deployments?skipAutoDetectionConfirmation=1', {
    method: 'POST',
    headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: VERCEL_PROJECT, target: 'production', projectSettings: { framework: null }, files }),
  });
  const j = await res.json();
  if (!res.ok) { log('Vercel 重新部署失败:', j?.error?.message || res.status); return; }
  log('Vercel 已指向新隧道:', j.url || j.alias?.[0]);
}

async function loop() {
  log('保活守护启动');
  let lastUrl = readTunnel()?.url || null;
  for (;;) {
    try {
      // ensureBot(); // bot 现在跑在 GitHub Actions，本地不再起 bot
      ensureWeb();
      const cur = readTunnel();
      let url = cur?.url || null;
      const alive = await tunnelOk(url);
      if (!alive) {
        url = await startTunnel();
        if (url) { await redeployVercel(url); lastUrl = url; }
      }
    } catch (e) {
      log('保活异常:', e.message);
    }
    await sleep(30000);
  }
}

loop();
