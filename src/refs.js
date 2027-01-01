// 邀请系统：data/refs.json
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';

const FILE = path.join(cfg.dataDir, 'refs.json');
function load() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return { invited: {} }; } }
let db = load();
if (!db.invited) db.invited = {};
if (!db.milestones) db.milestones = {};

// 阶梯奖励：拉满 N 人额外送 X token（每档只发一次）
export const MILESTONES = [
  { count: 5, reward: 5000000 },
  { count: 10, reward: 10000000 },
  { count: 20, reward: 50000000 },
];
function save() {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
}

export function inviteLink(userId) {
  return 'https://t.me/maomaoaigoodhelperbot?start=ref_' + userId;
}

export function getInviter(userId) {
  return db.invited[String(userId)] || null;
}

export function recordInvite(newUserId, inviterId) {
  const k = String(newUserId);
  const inv = String(inviterId);
  if (k === inv) return { ok: false, reason: '不能邀请自己' };
  if (db.invited[k]) return { ok: false, reason: '已经被邀请过了' };
  db.invited[k] = inv;
  save();
  return { ok: true, count: inviteCount(inv) };
}

export function inviteCount(inviterId) {
  const inv = String(inviterId);
  return Object.values(db.invited).filter((x) => x === inv).length;
}

// 返回本次新达成的阶梯奖励（会记录已发放，避免重复）
export function claimMilestones(inviterId) {
  const inv = String(inviterId);
  const count = inviteCount(inv);
  const got = db.milestones[inv] || [];
  const newly = [];
  for (const m of MILESTONES) {
    if (count >= m.count && !got.includes(m.count)) {
      got.push(m.count);
      newly.push(m);
    }
  }
  if (newly.length) { db.milestones[inv] = got; save(); }
  return newly;
}

// 已达成/未达成的阶梯状态（给 /invite 展示用）
export function milestoneStatus(inviterId) {
  const inv = String(inviterId);
  const count = inviteCount(inv);
  const got = db.milestones[inv] || [];
  return MILESTONES.map((m) => ({
    count: m.count,
    reward: m.reward,
    done: got.includes(m.count),
    reached: count >= m.count,
  }));
}
