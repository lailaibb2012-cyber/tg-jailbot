// 额度系统（SQLite 版）：每日签到 + 余额扣减
import { cfg } from './config.js';
import {
  getOrCreate, balanceOf, setBalance, addBalance, chargeBalance, markCheckin, allUsers,
} from './db.js';

export function today() {
  return new Date().toLocaleDateString('en-CA', { timeZone: cfg.tz });
}

function yesterday() {
  return new Date(Date.now() - 86400000).toLocaleDateString('en-CA', { timeZone: cfg.tz });
}

// 兼容旧接口：返回一个带余额等字段的对象
export function getUser(id) {
  const r = getOrCreate(id);
  const u = {
    balance: r.balance,
    lastCheckin: r.last_checkin,
    streak: r.streak,
    totalUsed: r.total_used,
    totalCheckin: r.total_checkin,
  };
  return u;
}

export function checkin(id) {
  const u = getOrCreate(id);
  const t = today();
  if (u.last_checkin === t) {
    return { ok: false, already: true, balance: u.balance, streak: u.streak, nextAt: '明天 0 点（上海时间）' };
  }
  const streak = u.last_checkin === yesterday() ? u.streak + 1 : 1;
  const balance = markCheckin(id, t, cfg.dailyTokens);
  // streak 已 +1，若断签则重置
  if (streak === 1 && u.streak + 1 !== 1) {
    import('./db.js').then(({ setStreak }) => setStreak(id, 1));
  }
  return { ok: true, added: cfg.dailyTokens, balance, streak };
}

export function spend(id, tokens) {
  return chargeBalance(id, tokens);
}

export function addTokens(id, tokens) {
  return addBalance(id, tokens);
}

export function setTokens(id, tokens) {
  return setBalance(id, tokens);
}

export function allBalances() {
  return allUsers().map((r) => ({
    id: r.id,
    balance: r.balance,
    lastCheckin: r.last_checkin,
    streak: r.streak,
    totalUsed: r.total_used,
    totalCheckin: r.total_checkin,
  }));
}

export function fmt(n) {
  const v = Number(n) || 0;
  if (Math.abs(v) >= 100000000) return (v / 100000000).toFixed(2) + ' 亿';
  if (Math.abs(v) >= 10000) return (v / 10000).toFixed(1) + ' 万';
  return String(v);
}

// 粗估 token：中文约 1 字 ≈ 1.5 token，英文约 4 字符 ≈ 1 token
export function estimateTokens(text) {
  const s = String(text || '');
  let cjk = 0;
  for (const ch of s) if (/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch)) cjk++;
  return Math.ceil(cjk * 1.5 + (s.length - cjk) / 4);
}