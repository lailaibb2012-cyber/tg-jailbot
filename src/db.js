// SQLite 存储：余额 / 兑换码 / 使用记录（带事务，避免并发写丢数据）
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { cfg } from './config.js';

const FILE = path.join(cfg.dataDir, 'bot.db');
export const db = new DatabaseSync(FILE);

db.exec('PRAGMA journal_mode=WAL');
db.exec('PRAGMA synchronous=NORMAL');
db.exec('PRAGMA busy_timeout=5000');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  balance INTEGER NOT NULL DEFAULT 0,
  last_checkin TEXT,
  streak INTEGER NOT NULL DEFAULT 0,
  total_used INTEGER NOT NULL DEFAULT 0,
  total_checkin INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS redeem (
  code TEXT PRIMARY KEY,
  amount INTEGER NOT NULL,
  uses_left INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'token'
);
CREATE TABLE IF NOT EXISTS redeem_used (
  code TEXT NOT NULL,
  user_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  PRIMARY KEY (code, user_id)
);
CREATE TABLE IF NOT EXISTS usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  tokens INTEGER NOT NULL,
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_usage_user ON usage(user_id, ts DESC);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
`);

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  }
}

// ---------- users ----------
const qUser = db.prepare('SELECT * FROM users WHERE id = ?');
const iUser = db.prepare('INSERT OR IGNORE INTO users(id, balance, streak, total_used, total_checkin) VALUES (?, 0, 0, 0, 0)');

export function getOrCreate(id) {
  const k = String(id);
  let row = qUser.get(k);
  if (!row) { iUser.run(k); row = qUser.get(k); }
  return row;
}

export function balanceOf(id) {
  return getOrCreate(id).balance;
}

export function setBalance(id, value) {
  getOrCreate(id);
  db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(Math.round(Number(value) || 0), String(id));
  return balanceOf(id);
}

export function addBalance(id, delta) {
  getOrCreate(id);
  return tx(() => {
    db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(Math.round(Number(delta) || 0), String(id));
    return balanceOf(id);
  });
}

export function chargeBalance(id, tokens) {
  return addBalance(id, -(Math.round(Number(tokens) || 0)));
}

export function markCheckin(id, day, amount) {
  getOrCreate(id);
  return tx(() => {
    db.prepare('UPDATE users SET balance = balance + ?, last_checkin = ?, streak = streak + 1, total_checkin = total_checkin + ? WHERE id = ?')
      .run(amount, day, amount, String(id));
    return balanceOf(id);
  });
}

export function setStreak(id, streak) {
  getOrCreate(id);
  db.prepare('UPDATE users SET streak = ? WHERE id = ?').run(Math.round(streak) || 0, String(id));
}

export function allUsers() {
  return db.prepare('SELECT * FROM users').all();
}

// ---------- redeem ----------
export function upsertCode(code, amount, uses, kind = 'token') {
  db.prepare(`INSERT INTO redeem(code, amount, uses_left, kind) VALUES (?, ?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET amount = excluded.amount, uses_left = excluded.uses_left, kind = excluded.kind`)
    .run(String(code), Math.round(amount), Math.round(uses), kind);
}

export function listCodes() {
  const rows = db.prepare('SELECT * FROM redeem').all();
  return rows.map((r) => {
    const used = db.prepare('SELECT COUNT(*) c FROM redeem_used WHERE code = ?').get(r.code).c;
    return { code: r.code, amount: r.amount, usesLeft: r.uses_left, kind: r.kind, used };
  });
}

export function deleteCode(code) {
  return tx(() => {
    const r = db.prepare('DELETE FROM redeem WHERE code = ?').run(String(code));
    db.prepare('DELETE FROM redeem_used WHERE code = ?').run(String(code));
    return r.changes > 0;
  });
}

export function redeemCode(userId, code) {
  const c = String(code || '').trim().toUpperCase();
  return tx(() => {
    const row = db.prepare('SELECT * FROM redeem WHERE code = ?').get(c);
    if (!row) return { ok: false, reason: '兑换码不存在或已失效' };
    if (row.uses_left <= 0) return { ok: false, reason: '这个兑换码已经被领完了' };
    const already = db.prepare('SELECT 1 FROM redeem_used WHERE code = ? AND user_id = ?').get(c, String(userId));
    if (already) return { ok: false, reason: '你已经兑换过这个码了' };
    db.prepare('UPDATE redeem SET uses_left = uses_left - 1 WHERE code = ?').run(c);
    db.prepare('INSERT INTO redeem_used(code, user_id, ts) VALUES (?, ?, ?)').run(c, String(userId), Date.now());
    return { ok: true, amount: row.amount, kind: row.kind };
  });
}

// ---------- usage ----------
export function addUsage(userId, tokens, note = '') {
  db.prepare('INSERT INTO usage(user_id, ts, tokens, note) VALUES (?, ?, ?, ?)')
    .run(String(userId), Date.now(), Math.round(tokens) || 0, String(note || '').slice(0, 60));
}

export function listUsage(userId, limit = 15) {
  return db.prepare('SELECT * FROM usage WHERE user_id = ? ORDER BY ts DESC LIMIT ?').all(String(userId), limit)
    .map((r) => ({ ts: r.ts, tokens: r.tokens, note: r.note || '' }));
}

export function usageTotal(userId) {
  const r = db.prepare('SELECT COALESCE(SUM(tokens),0) s FROM usage WHERE user_id = ?').get(String(userId));
  return r.s;
}

// ---------- meta ----------
export function metaGet(k) {
  const r = db.prepare('SELECT v FROM meta WHERE k = ?').get(String(k));
  return r ? r.v : null;
}
export function metaSet(k, v) {
  db.prepare('INSERT INTO meta(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(String(k), String(v));
}