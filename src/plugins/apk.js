// APK 插件：信息 / 反编译 / 回编译 / 签名 / 从源码构建 APK / 发送文件
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { cfg } from '../config.js';
import { TOOL_PATHS as T, run, q, javaCmd, javaClassCmd, resolveAny } from './util.js';

const KS = path.join(cfg.dataDir, 'bot.keystore');
const KS_PASS = '123456';
const KS_ALIAS = 'bot';

function need(p, label) {
  if (!p) throw new Error(`缺少工具：${label}`);
  return p;
}

function outPath(p, fallback) {
  if (!p) return fallback;
  return resolveAny(p);
}

async function ensureKeystore() {
  if (fs.existsSync(KS)) return;
  await run(`${q(need(T.keytool, 'keytool'))} -genkeypair -keystore ${q(KS)} -alias ${KS_ALIAS} -keyalg RSA -keysize 2048 -validity 10000 -storepass ${KS_PASS} -keypass ${KS_PASS} -dname "CN=Bot"`, { timeout: 60000 });
}

function buildManifest({ pkg, permissions = [], icon = false }) {
  const perms = permissions.map((p) => `    <uses-permission android:name="${p}"/>`).join('\n');
  const iconAttr = icon ? ' android:icon="@drawable/ic_launcher"' : '';
  return `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="${pkg}" android:versionCode="1" android:versionName="1.0">
${perms}
  <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="34"/>
  <application android:label="@string/app_name"${iconAttr} android:theme="@android:style/Theme.Material.Light">
    <activity android:name=".MainActivity" android:exported="true">
      <intent-filter>
        <action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.LAUNCHER"/>
      </intent-filter>
    </activity>
  </application>
</manifest>`;
}

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'apk_info',
      description: '查看 APK 的包名、版本、权限、SDK、入口 Activity 等信息（aapt dump badging）。',
      parameters: { type: 'object', properties: { apk: { type: 'string', description: 'APK 路径' } }, required: ['apk'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'apk_decompile',
      description: '反编译 APK。mode=smali（默认，apktool，出 smali+资源，可回编译）或 java（jadx，出 Java 源码）。返回输出目录。',
      parameters: {
        type: 'object',
        properties: {
          apk: { type: 'string' },
          mode: { type: 'string', enum: ['smali', 'java'] },
          out: { type: 'string', description: '输出目录，默认 data/work/decompiled/<名字>' },
        },
        required: ['apk'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'apk_rebuild',
      description: '用 apktool 把反编译目录回编译成 APK（未签名）。',
      parameters: {
        type: 'object',
        properties: { dir: { type: 'string' }, out: { type: 'string' } },
        required: ['dir'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'apk_sign',
      description: '给 APK 做 zipalign + apksigner 签名（自动用内置 keystore）。返回签名后的 APK 路径。',
      parameters: {
        type: 'object',
        properties: { apk: { type: 'string' }, out: { type: 'string' } },
        required: ['apk'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'apk_build',
      description: '从源码构建一个可安装的签名 APK（做应用/APP/软件/工具时用这个，不是只生成图片）。提供包名、应用名、MainActivity 的 Java 源码；icon 可填工作区里的图片路径当应用图标（如 uploads/photo-xxx.jpg，不填则自动用工作区最新的上传图片）。成功后自动发到 Telegram。',
      parameters: {
        type: 'object',
        properties: {
          package_name: { type: 'string', description: '如 com.example.hello' },
          app_name: { type: 'string', description: '桌面显示的应用名' },
          code: { type: 'string', description: 'MainActivity.java 完整源码（package 行可写可不写）' },
          permissions: { type: 'array', items: { type: 'string' }, description: '如 ["android.permission.INTERNET"]' },
          icon: { type: 'string', description: '应用图标图片路径（工作区相对路径，如 uploads/photo-123.jpg）。用户上传过照片当头像时直接填它；不填则自动用工作区最新的上传图片' },
          files: {
            type: 'array',
            description: '额外文件，路径相对项目根，如 {"path":"src/com/x/Foo.java","content":"..."}',
            items: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
          },
        },
        required: ['package_name', 'app_name', 'code'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'send_file',
      description: '把本地文件（APK / zip / 图片 / 文本）发到当前 Telegram 聊天。',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, caption: { type: 'string' } },
        required: ['path'],
      },
    },
  },
];

async function buildApk(args, ctx) {
  const pkg = String(args.package_name || '').trim();
  if (!/^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/.test(pkg)) throw new Error('package_name 不合法，如 com.example.hello');
  const appName = String(args.app_name || 'MyApp');
  const stamp = Date.now().toString(36);
  const proj = path.join(cfg.workDir, 'apkbuild', `${pkg}-${stamp}`);
  await fsp.mkdir(path.join(proj, 'res', 'values'), { recursive: true });
  await fsp.mkdir(path.join(proj, 'res', 'drawable'), { recursive: true });
  await fsp.mkdir(path.join(proj, 'src', ...pkg.split('.')), { recursive: true });
  await fsp.mkdir(path.join(proj, 'out'), { recursive: true });
  await fsp.mkdir(path.join(proj, 'out-dex'), { recursive: true });

  // 应用图标：优先用传入的 icon，否则用工作区最新上传的图片
  let iconSrc = null;
  if (args.icon) {
    const cand = resolveAny(String(args.icon));
    if (fs.existsSync(cand)) iconSrc = cand;
  }
  if (!iconSrc) {
    try {
      const uid = ctx?.userId;
      if (uid) {
        const { dirOf } = await import('../userspace.js');
        const up = path.join(dirOf(uid), 'uploads');
        if (fs.existsSync(up)) {
          const imgs = fs.readdirSync(up)
            .filter((f) => /\.(png|jpe?g|webp|bmp|gif)$/i.test(f))
            .map((f) => ({ f, p: path.join(up, f), t: fs.statSync(path.join(up, f)).mtimeMs }))
            .sort((a, b) => b.t - a.t);
          if (imgs.length && Date.now() - imgs[0].t < 24 * 3600 * 1000) iconSrc = imgs[0].p;
        }
      }
    } catch { /* ignore */ }
  }
  let iconNote = '未设置图标';
  if (iconSrc) {
    const iconOut = path.join(proj, 'res', 'drawable', 'ic_launcher.png');
    let converted = false;
    try {
      const { execFileSync } = await import('node:child_process');
      const magick = ['magick', 'convert'].find((bin) => { try { execFileSync('sh', ['-c', 'command -v ' + bin], { stdio: 'ignore' }); return true; } catch { return false; } });
      if (magick) {
        execFileSync(magick, [iconSrc, '-resize', '192x192^', '-gravity', 'center', '-extent', '192x192', 'png:' + iconOut], { stdio: 'ignore', timeout: 30000 });
        converted = true;
      }
    } catch { /* ignore */ }
    if (!converted) {
      try { fs.copyFileSync(iconSrc, iconOut); converted = true; } catch { /* ignore */ }
    }
    iconNote = converted ? '图标: ' + path.basename(iconSrc) : '图标处理失败';
  }
  await fsp.writeFile(path.join(proj, 'AndroidManifest.xml'), buildManifest({ pkg, permissions: args.permissions || [], icon: !!iconSrc }));
  await fsp.writeFile(path.join(proj, 'res', 'values', 'strings.xml'),
    `<?xml version="1.0" encoding="utf-8"?>\n<resources><string name="app_name">${appName.replace(/[<&>]/g, '')}</string></resources>`);

  // 去掉源码里自带的 package 行，统一补上
  let code = String(args.code || '');
  code = code.replace(/^\s*package\s+[\w.]+\s*;\s*$/m, '');
  await fsp.writeFile(path.join(proj, 'src', ...pkg.split('.'), 'MainActivity.java'), `package ${pkg};\n${code}`);

  for (const f of args.files || []) {
    const p = path.join(proj, f.path);
    if (!p.startsWith(proj)) continue;
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p, f.content);
  }

  const androidJar = q(need(T.androidJar, 'android.jar'));
  const steps = [];
  const step = async (label, cmd, timeout = 180000) => {
    const out = await run(cmd, { cwd: proj, timeout });
    steps.push(`[${label}] ${out.split('\n').slice(-2).join(' ').slice(0, 200)}`);
    if (/\[退出码 /.test(out)) throw new Error(`${label} 失败:\n${out.slice(-1500)}`);
  };

  await step('javac', `${q(need(T.javac, 'javac'))} -nowarn -cp ${androidJar} -d out $(find src -name '*.java')`);
  await step('d8', `${q(need(T.d8, 'd8'))} --output out-dex --lib ${androidJar} $(find out -name '*.class')`);
  await step('aapt', `${q(need(T.aapt, 'aapt'))} package -f -M AndroidManifest.xml -S res -I ${q(need(T.frameworkRes, 'framework-res'))} -F app-unsigned.apk`);
  await step('add-dex', `cd out-dex && ${q(need(T.aapt, 'aapt'))} add ../app-unsigned.apk classes.dex`);
  await step('zipalign', `${q(need(T.zipalign, 'zipalign'))} -f 4 app-unsigned.apk app-aligned.apk`);
  await ensureKeystore();
  await step('apksigner', `${q(need(T.apksigner, 'apksigner'))} sign --ks ${q(KS)} --ks-pass pass:${KS_PASS} --key-pass pass:${KS_PASS} --out app-signed.apk app-aligned.apk`);

  const outDir = path.join(cfg.workDir, 'out');
  await fsp.mkdir(outDir, { recursive: true });
  const finalPath = path.join(outDir, `${appName.replace(/[^\w\u4e00-\u9fff.-]/g, '_')}-${stamp}.apk`);
  await fsp.copyFile(path.join(proj, 'app-signed.apk'), finalPath);

  let sent = '';
  if (ctx?.tg && ctx?.chatId) {
    try { await ctx.tg.sendDocument(ctx.chatId, finalPath, `${appName} (${pkg})`); sent = '已发送到聊天。'; }
    catch (e) { sent = `发送失败: ${e.message}`; }
  }
  return `✅ 构建成功\nAPK: ${finalPath}\n包名: ${pkg}\n应用名: ${appName}\n${iconNote}\n大小: ${fs.statSync(finalPath).size} B\n${sent}\n${steps.join('\n')}`;
}

export default {
  name: 'apk',
  tools: TOOLS,
  async run(name, args, ctx) {
    switch (name) {
      case 'apk_info': {
        const apk = q(outPath(args.apk));
        const out = await run(`${q(need(T.aapt, 'aapt'))} dump badging ${apk}`, { timeout: 60000 });
        return out.split('\n').filter((l) => /^(package|sdkVersion|targetSdkVersion|application-label|launchable-activity|uses-permission)/.test(l)).join('\n').slice(0, 6000) || out.slice(0, 2000);
      }
      case 'apk_decompile': {
        const apk = outPath(args.apk);
        const base = path.basename(apk, '.apk');
        if (args.mode === 'java') {
          const out = outPath(args.out, path.join(cfg.workDir, 'decompiled', `${base}-java`));
          const r = await run(`${javaClassCmd(need(T.jadx, 'jadx'), 'jadx.cli.JadxCLI', `-d ${q(out)} ${q(apk)}`)}`, { timeout: 300000 });
          return `jadx 输出: ${out}\n${r.slice(-800)}`;
        }
        const out = outPath(args.out, path.join(cfg.workDir, 'decompiled', base));
        const r = await run(javaCmd(need(T.apktool, 'apktool'), `d -f -o ${q(out)} ${q(apk)}`), { timeout: 300000 });
        return `apktool 输出: ${out}\n${r.slice(-800)}`;
      }
      case 'apk_rebuild': {
        const dir = outPath(args.dir);
        const out = outPath(args.out, path.join(cfg.workDir, 'out', `${path.basename(dir)}-rebuilt.apk`));
        await fsp.mkdir(path.dirname(out), { recursive: true });
        const r = await run(javaCmd(need(T.apktool, 'apktool'), `b ${q(dir)} -o ${q(out)}`), { timeout: 300000 });
        return `回编译结果: ${out}\n${r.slice(-800)}`;
      }
      case 'apk_sign': {
        const apk = outPath(args.apk);
        const aligned = apk.replace(/\.apk$/i, '') + '-aligned.apk';
        const out = outPath(args.out, apk.replace(/\.apk$/i, '') + '-signed.apk');
        await ensureKeystore();
        const a = await run(`${q(need(T.zipalign, 'zipalign'))} -f 4 ${q(apk)} ${q(aligned)}`);
        if (/\[退出码 /.test(a)) return a;
        const s = await run(`${q(need(T.apksigner, 'apksigner'))} sign --ks ${q(KS)} --ks-pass pass:${KS_PASS} --key-pass pass:${KS_PASS} --out ${q(out)} ${q(aligned)}`);
        return `签名结果: ${out}\n${s.slice(-500)}`;
      }
      case 'apk_build':
        return buildApk(args, ctx);
      case 'send_file': {
        if (!ctx?.tg || !ctx?.chatId) return '当前没有可用的 Telegram 上下文';
        const p = outPath(args.path);
        await ctx.tg.sendDocument(ctx.chatId, p, args.caption || path.basename(p));
        return `已发送: ${p}`;
      }
      default:
        return null;
    }
  },
};
