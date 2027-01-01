// 并发闸门：限制同时进行的模型请求数，超出的排队而不是撞 429
import { cfg } from './config.js';

const MAX = Math.max(1, Number(cfg.maxConcurrent) || 6);
const QUEUE_MAX = Math.max(MAX, Number(cfg.queueLimit) || 40);

let active = 0;
const waiters = [];

function acquire() {
  if (active < MAX) {
    active++;
    return Promise.resolve(true);
  }
  if (waiters.length >= QUEUE_MAX) return Promise.resolve(false); // 队列也满了，直接拒绝
  return new Promise((resolve) => waiters.push(resolve));
}

function release() {
  active = Math.max(0, active - 1);
  const next = waiters.shift();
  if (next) {
    active++;
    next(true);
  }
}

// 用法：const ok = await gate.run(fn)；返回 { ok:false } 表示队列已满
export async function run(fn, { timeoutMs = 180000 } = {}) {
  const got = await acquire();
  if (!got) return { ok: false, busy: true };
  let timer;
  try {
    const value = await Promise.race([
      fn(),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('排队超时')), timeoutMs); }),
    ]);
    return { ok: true, value };
  } finally {
    clearTimeout(timer);
    release();
  }
}

export function stats() {
  return { active, waiting: waiters.length, max: MAX, queueMax: QUEUE_MAX };
}