// 内网发布插件：把网站打包成「下载即用」的压缩包，用户在自己电脑/手机上跑起来就有内网链接
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../config.js';
import { run, q, resolveAny } from './util.js';

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'lan_package',
      description: '内网发布：把网站目录打包成压缩包（含一键启动脚本），发到聊天。用户解压后双击启动，就会得到类似 http://192.168.1.5:8080 的内网链接，同一 WiFi 下的手机/电脑都能打开。',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '网站目录（含 index.html）' },
          name: { type: 'string', description: '压缩包名，默认 lan-site' },
          port: { type: 'integer', description: '启动端口，默认 8080' },
        },
        required: ['dir'],
      },
    },
  },
];

function launcherSh(port) {
  return `#!/bin/bash
# 双击运行（macOS / Linux）：启动内网网站
cd "$(dirname "$0")"
PORT=${port}
echo "================================================"
echo " 内网站点启动中… 端口 $PORT"
echo "================================================"
echo ""
echo "本机打开：  http://127.0.0.1:$PORT"
echo "同一 WiFi 下的其他设备打开下面这些地址："
if command -v python3 >/dev/null 2>&1; then
  python3 -c "
import socket
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
try:
    s.connect(('8.8.8.8',80)); print('  http://%s:%s' % (s.getsockname()[0], '$PORT'))
except Exception: pass
"
  echo ""
  echo "按 Ctrl+C 停止"
  python3 -m http.server $PORT --bind 0.0.0.0
elif command -v python >/dev/null 2>&1; then
  python -m SimpleHTTPServer $PORT
else
  echo "这台机器没有 Python。请安装 Python 3 后重试，或用下面的方法："
  echo "  node -e \\"require('http').createServer((q,s)=>{s.end('ok')}).listen($PORT)\\""
fi
`;
}

function launcherBat(port) {
  return `@echo off
chcp 65001 >nul
title 内网站点 - 端口 ${port}
echo ================================================
echo  内网站点启动中... 端口 ${port}
echo ================================================
echo.
echo 本机打开:  http://127.0.0.1:${port}
echo 同一 WiFi 下的其他设备: 查看下面显示的 IPv4 地址
echo.
ipconfig | findstr /i "IPv4"
echo.
echo 按 Ctrl+C 停止
echo.
cd /d "%~dp0"
where python >nul 2>nul
if %errorlevel%==0 (
  python -m http.server ${port} --bind 0.0.0.0
  goto :eof
)
where node >nul 2>nul
if %errorlevel%==0 (
  node server.js
  goto :eof
)
echo 没有找到 Python 或 Node，请安装其中一个后重试。
pause
`;
}

function serverJs(port) {
  return `// 备用启动器：没有 Python 但有 Node 时用 node server.js
const http=require('http'),fs=require('fs'),path=require('path'),os=require('os');
const root=__dirname,port=${port};
const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.svg':'image/svg+xml','.ico':'image/x-icon','.txt':'text/plain; charset=utf-8'};
http.createServer((req,res)=>{
  let p=path.join(root,decodeURIComponent(req.url.split('?')[0]));
  if(p.endsWith('/')||p.endsWith(path.sep))p=path.join(p,'index.html');
  if(!fs.existsSync(p)){res.writeHead(404);return res.end('not found');}
  res.writeHead(200,{'content-type':MIME[path.extname(p).toLowerCase()]||'application/octet-stream'});
  fs.createReadStream(p).pipe(res);
}).listen(port,'0.0.0.0',()=>{
  console.log('');
  console.log('本机: http://127.0.0.1:'+port);
  for(const list of Object.values(os.networkInterfaces()))for(const a of list||[])if(a.family==='IPv4'&&!a.internal)console.log('内网: http://'+a.address+':'+port);
  console.log('');
});
`;
}

const README = (port) => `内网发布说明
================

这个压缩包里是一个可以直接运行的网站。

【Windows】
  双击  启动.bat
  窗口里会列出 IPv4 地址，比如 192.168.1.5
  同一 WiFi 下的手机/电脑打开： http://192.168.1.5:${port}

【macOS / Linux】
  双击  启动.sh （首次可能要右键 → 打开，或在终端执行 chmod +x 启动.sh）
  终端会打印内网地址

【都需要】
  电脑上装了 Python 3（大部分系统自带）或 Node.js
  如果两个都没有，去 python.org 下载安装即可

【注意】
  · 必须连同一个 WiFi / 局域网
  · 关闭这个窗口，网站就停了
  · 想给外网的人看，需要额外做端口映射或内网穿透
`;

export default {
  name: 'lan',
  tools: TOOLS,
  async run(name, args, ctx) {
    if (name !== 'lan_package') return null;
    const dir = resolveAny(args.dir);
    if (!fs.existsSync(path.join(dir, 'index.html'))) return `目录里没有 index.html: ${dir}`;

    const port = Math.min(65535, Math.max(1024, Number(args.port) || 8080));
    const base = (args.name || 'lan-site').replace(/[^\w.-]/g, '') || 'lan-site';
    const outDir = path.join(cfg.workDir, 'out');
    fs.mkdirSync(outDir, { recursive: true });

    // 1) 准备临时打包目录
    const stage = path.join(cfg.workDir, `.lan-${Date.now().toString(36)}`);
    fs.rmSync(stage, { recursive: true, force: true });
    fs.cpSync(dir, stage, { recursive: true });
    fs.writeFileSync(path.join(stage, '启动.sh'), launcherSh(port), { mode: 0o755 });
    fs.writeFileSync(path.join(stage, '启动.bat'), launcherBat(port), 'utf8');
    fs.writeFileSync(path.join(stage, 'server.js'), serverJs(port), 'utf8');
    fs.writeFileSync(path.join(stage, '使用说明.txt'), README(port), 'utf8');

    // 2) 打包
    const zipPath = path.join(outDir, `${base}-lan.zip`);
    fs.rmSync(zipPath, { force: true });
    const z = await run(`cd ${q(stage)} && zip -r -q ${q(zipPath)} .`, { timeout: 60000 });
    fs.rmSync(stage, { recursive: true, force: true });
    if (!fs.existsSync(zipPath)) return `打包失败：${z.slice(0, 300)}`;
    const size = fs.statSync(zipPath).size;

    // 3) 发到聊天
    let sent = '';
    if (ctx?.tg && ctx?.chatId) {
      try {
        await ctx.tg.sendDocument(ctx.chatId, zipPath, `🌐 内网发布包（端口 ${port}）`);
        sent = '已发送到聊天';
      } catch (e) {
        sent = `发送失败：${e.message}`;
      }
    }

    return [
      '✅ 内网发布包已生成',
      `文件：${zipPath}`,
      `大小：${(size / 1024).toFixed(1)} KB`,
      sent,
      '',
      '用法：解压 → 双击「启动.bat」（Win）或「启动.sh」（Mac/Linux）',
      `会打印形如 http://192.168.x.x:${port} 的内网地址，同一 WiFi 下都能打开。`,
    ].join('\n');
  },
};