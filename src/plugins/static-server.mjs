// 静态服务器：node static-server.mjs <dir> <port> [host]
// host 默认 127.0.0.1（仅本机），传 0.0.0.0 则整个局域网可访问
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [dirArg, portArg, hostArg] = process.argv.slice(2);
const root = path.resolve(dirArg);
const port = Number(portArg) || 3100;
const host = hostArg || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.wasm': 'application/wasm',
};

http.createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    let p = path.join(root, decodeURIComponent(url.pathname));
    if (!p.startsWith(root)) { res.writeHead(403); return res.end('forbidden'); }
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');
    if (!fs.existsSync(p)) { res.writeHead(404); res.end('not found'); return; }
    const size = fs.statSync(p).size;
    res.writeHead(200, {
      'content-type': MIME[path.extname(p).toLowerCase()] || 'application/octet-stream',
      'content-length': size,
      'cache-control': 'no-cache',
    });
    fs.createReadStream(p).pipe(res);
  } catch (e) {
    res.writeHead(500);
    res.end(String(e.message));
  }
}).listen(port, host, () => {
  const addrs = [];
  if (host === '0.0.0.0') {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const a of list || []) {
        if (a.family === 'IPv4' && !a.internal) addrs.push(`http://${a.address}:${port}`);
      }
    }
  }
  console.log(JSON.stringify({ ok: true, root, port, host, urls: addrs.length ? addrs : [`http://127.0.0.1:${port}`] }));
});