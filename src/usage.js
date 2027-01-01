// Token 使用记录（SQLite 版）
import { addUsage as dbAdd, listUsage as dbList, usageTotal } from './db.js';

export function addUsage(userId, { tokens, note = '' } = {}) {
  dbAdd(userId, tokens, note);
}

export function listUsage(userId, limit = 15) {
  return dbList(userId, limit);
}

export function totalUsage(userId) {
  return usageTotal(userId);
}