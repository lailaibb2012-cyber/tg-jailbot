// 插件公共工具：命令执行 + 工具链路径解析
import { exec } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../config.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { dirOf } from '../userspace.js';
import { SHELL, firstExisting, which, androidSdkDirs } from '../env.js';

const als = new AsyncLocalStorage();
export function withUser(userId, fn) { return als.run({ userId: String(userId) }, fn); }
export function currentUser() { return als.getStore()?.userId || null; }

const EXT = '/data/user/0/app.dsh.mobile/files/engine/extensions/android-buildtools';
const JVM = `${EXT}/lib/jvm/java-21-openjdk/bin`;

function sdkBuildTool(name) {
  const dirs = androidSdkDirs().map((d) => path.join(d, 'build-tools'));
  for (const base of dirs) {
    if (!fs.existsSync(base)) continue;
    let vers = [];
    try { vers = fs.readdirSync(base).sort().reverse(); } catch { continue; }
    for (const v of vers) {
      for (const sub of ['', 'bin']) {
        const p = path.join(base, v, sub, name);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  return null;
}

function sdkAndroidJar() {
  for (const d of androidSdkDirs()) {
    const plat = path.join(d, 'platforms');
    if (!fs.existsSync(plat)) continue;
    let vers = [];
    try { vers = fs.readdirSync(plat); } catch { continue; }
    // 优先稳定版（跳过 beta / preview / rc），版本号高的优先
    const stable = vers.filter((v) => !/beta|preview|alpha|rc/i.test(v)).sort().reverse();
    const rest = vers.filter((v) => /beta|preview|alpha|rc/i.test(v)).sort().reverse();
    for (const v of [...stable, ...rest]) {
      const p = path.join(plat, v, 'android.jar');
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

function jvmBin(name) {
  const jh = process.env.JAVA_HOME;
  const cands = [];
  if (jh) cands.push(path.join(jh, 'bin', name));
  cands.push(`${JVM}/${name}`, `/usr/lib/jvm/default-java/bin/${name}`);
  const base = '/usr/lib/jvm';
  if (fs.existsSync(base)) {
    try {
      for (const d of fs.readdirSync(base).sort().reverse()) cands.push(path.join(base, d, 'bin', name));
    } catch { /* ignore */ }
  }
  cands.push(`/usr/bin/${name}`, `/usr/local/bin/${name}`);
  return firstExisting(cands) || which(name);
}

function findJarOrBin(binName, envVar, jarCands) {
  const envP = process.env[envVar];
  const cands = [envP, ...jarCands].filter(Boolean);
  const found = firstExisting(cands);
  if (found) return found;
  return which(binName);
}

export const TOOL_PATHS = {
  java: jvmBin('java'),
  javac: jvmBin('javac'),
  keytool: jvmBin('keytool'),
  aapt: firstExisting([`${EXT}/bin/aapt`]) || sdkBuildTool('aapt') || which('aapt'),
  aapt2: firstExisting([`${EXT}/bin/aapt2`]) || sdkBuildTool('aapt2') || which('aapt2'),
  apksigner: firstExisting([`${EXT}/bin/apksigner`]) || sdkBuildTool('apksigner') || which('apksigner'),
  zipalign: firstExisting([`${EXT}/bin/zipalign`]) || sdkBuildTool('zipalign') || which('zipalign'),
  d8: firstExisting([`${EXT}/bin/d8`]) || sdkBuildTool('d8') || which('d8'),
  apktool: findJarOrBin('apktool', 'APKTOOL_JAR', [
    path.join(cfg.root, 'tools', 'apktool.jar'),
    '/opt/apktool.jar',
    '/opt/apktool/apktool.jar',
    path.join(process.env.HOME || '/root', 'apktool.jar'),
    '/storage/emulated/0/DSH/apktool.jar',
  ]),
  jadx: findJarOrBin('jadx', 'JADX_JAR', [
    path.join(cfg.root, 'tools', 'jadx.jar'),
    '/opt/jadx/lib/jadx.jar',
    path.join(process.env.HOME || '/root', 'jadx.jar'),
    '/storage/emulated/0/DSH/jadx/lib/jadx-1.5.1-all.jar',
  ]),
  androidJar: firstExisting([
    path.join(cfg.root, 'tools', 'android.jar'),
    '/data/user/0/app.dsh.mobile/files/dsh-home/android.jar',
    `${EXT}/android.jar`,
  ]) || sdkAndroidJar(),
  frameworkRes: firstExisting(['/system/framework/framework-res.apk']) || sdkAndroidJar(),
};

export function run(cmd, { cwd, timeout = 120000, env = {} } = {}) {
  const uid = currentUser();
  const dir = cwd || (uid ? dirOf(uid) : cfg.workDir);
  return new Promise((resolve) => {
    exec(cmd, {
      cwd: dir,
      shell: SHELL,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, ...env },
    }, (err, stdout, stderr) => {
      let out = '';
      if (stdout) out += stdout;
      if (stderr) out += (out ? '\n' : '') + stderr;
      if (err) out += `\n[退出码 ${err.code ?? 'timeout'}]`;
      resolve(out.trim() || '(无输出)');
    });
  });
}

export const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

// java 命令统一加 tmpdir（默认 /tmp 在安卓上不可写）
export function javaCmd(tool, args, extraJvm = '') {
  const tmp = path.join(cfg.workDir, '.tmp');
  fs.mkdirSync(tmp, { recursive: true });
  if (tool && /\.jar$/i.test(tool)) {
    return `${q(TOOL_PATHS.java || 'java')} -Djava.io.tmpdir=${q(tmp)} ${extraJvm} -jar ${q(tool)} ${args}`;
  }
  return `${q(tool)} ${args}`;
}

export function javaClassCmd(cp, mainClass, args, extraJvm = '') {
  const tmp = path.join(cfg.workDir, '.tmp');
  fs.mkdirSync(tmp, { recursive: true });
  if (cp && !/\.jar$/i.test(cp)) return `${q(cp)} ${args}`;
  return `${q(TOOL_PATHS.java || 'java')} -Djava.io.tmpdir=${q(tmp)} ${extraJvm} -cp ${q(cp)} ${mainClass} ${args}`;
}

// 兼容相对路径：先按项目根找，再按工作目录找
export function resolveAny(p, fallbackDir) {
  const uid = currentUser();
  const base = fallbackDir || (uid ? dirOf(uid) : cfg.workDir);
  if (!p) return base;
  if (path.isAbsolute(p)) return p;
  const inBase = path.join(base, p);
  if (fs.existsSync(inBase)) return inBase;
  const inRoot = path.join(cfg.root, p);
  if (fs.existsSync(inRoot)) return inRoot;
  return inBase;
}
