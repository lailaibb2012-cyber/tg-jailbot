// 兑换码（SQLite 版）
import { upsertCode, listCodes as dbList, deleteCode as dbDel, redeemCode } from './db.js';
import crypto from 'node:crypto';

function seed() {
  upsertCode('MAOMAO-100W', 1000000, 100, 'token');
  upsertCode('MAOMAO-500W', 5000000, 100, 'token');
  upsertCode('MAOMAO-1000W', 10000000, 100, 'token');
}
seed();

export function listCodes() {
  return dbList();
}

export function addCode(code, amount, uses = 1, kind = 'token') {
  const c = String(code || '').trim().toUpperCase();
  if (!c) return { ok: false, reason: '兑换码不能为空' };
  if (!(Number(amount) > 0)) return { ok: false, reason: '额度必须是正数' };
  const k = ['deploy', 'storage'].includes(kind) ? kind : 'token';
  upsertCode(c, Number(amount), Math.max(1, Math.round(Number(uses) || 1)), k);
  return { ok: true, code: c, amount: Math.round(Number(amount)), usesLeft: Math.max(1, Math.round(Number(uses) || 1)), kind: k };
}

export function delCode(code) {
  return dbDel(String(code || '').trim().toUpperCase());
}

export function randomCode(prefix = 'MM') {
  return `${prefix}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

export function redeem(userId, code) {
  return redeemCode(userId, code);
}