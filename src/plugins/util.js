// 插件公共工具：命令执行 + 工具链路径解析
import { exec } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from '../config.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { dirOf } from '../userspace.js';

const als = new AsyncLocalStorage();
export function withUser(userId, fn) { return als.run({ userId: String(userId) }, fn); }
export function currentUser() { return als.getStore()?.userId || null; }

const EXT = '/data/user/0/app.dsh.mobile/files/engine/extensions/android-buildtools';
const JVM = `${EXT}/lib/jvm/java-21-openjdk/bin`;

export const TOOL_PATHS = {
  java: firstExisting([`${JVM}/java`, '/usr/bin/java']),
  javac: firstExisting([`${JVM}/javac`, '/usr/bin/javac']),
  keytool: firstExisting([`${JVM}/keytool`, '/usr/bin/keytool']),
  aapt: firstExisting([`${EXT}/bin/aapt`, '/usr/bin/aapt']),
  apksigner: firstExisting([`${EXT}/bin/apksigner`, '/usr/bin/apksigner']),
  zipalign: firstExisting([`${EXT}/bin/zipalign`, '/usr/bin/zipalign']),
  d8: firstExisting([`${EXT}/bin/d8`, '/usr/bin/d8']),
  apktool: firstExisting(['/storage/emulated/0/DSH/apktool.jar']),
  jadx: firstExisting(['/storage/emulated/0/DSH/jadx/lib/jadx-1.5.1-all.jar']),
  androidJar: firstExisting(['/data/user/0/app.dsh.mobile/files/dsh-home/android.jar', `${EXT}/android.jar`]),
  frameworkRes: firstExisting(['/system/framework/framework-res.apk']),
};

function firstExisting(list) {
  for (const p of list) if (fs.existsSync(p)) return p;
  return null;
}

export function run(cmd, { cwd, timeout = 120000, env = {} } = {}) {
  const uid = currentUser();
  const dir = cwd || (uid ? dirOf(uid) : cfg.workDir);
  return new Promise((resolve) => {
    exec(cmd, {
      cwd: dir,
      shell: '/system/bin/sh',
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
export function javaCmd(jar, args, extraJvm = '') {
  const tmp = path.join(cfg.workDir, '.tmp');
  fs.mkdirSync(tmp, { recursive: true });
  return `${q(TOOL_PATHS.java)} -Djava.io.tmpdir=${q(tmp)} ${extraJvm} -jar ${q(jar)} ${args}`;
}

export function javaClassCmd(cp, mainClass, args, extraJvm = '') {
  const tmp = path.join(cfg.workDir, '.tmp');
  fs.mkdirSync(tmp, { recursive: true });
  return `${q(TOOL_PATHS.java)} -Djava.io.tmpdir=${q(tmp)} ${extraJvm} -cp ${q(cp)} ${mainClass} ${args}`;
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
