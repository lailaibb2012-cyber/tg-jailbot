// 插件注册表：扫描 src/plugins/*.js（跳过 util.js）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const plugins = [];

for (const f of fs.readdirSync(dir)) {
  if (!f.endsWith('.js') || f === 'index.js' || f === 'util.js') continue;
  const mod = await import(pathToFileURL(path.join(dir, f)).href);
  const p = mod.default || mod;
  if (p?.tools?.length) plugins.push({ file: f, ...p });
}

export const PLUGIN_TOOLS = plugins.flatMap((p) => p.tools);

export async function runPluginTool(name, args = {}, ctx = {}) {
  for (const p of plugins) {
    if (typeof p.run !== 'function') continue;
    const out = await p.run(name, args, ctx);
    if (out !== null && out !== undefined) return String(out);
  }
  return null;
}

export function pluginInfo() {
  return plugins.map((p) => ({ file: p.file, name: p.name, tools: p.tools.map((t) => t.function.name) }));
}
