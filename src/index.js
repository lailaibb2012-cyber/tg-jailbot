// 入口：Telegram 长轮询 + 破甲对话 + 额度系统
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';
import { Telegram, chunkText } from './telegram.js';
import { chatCompletion, listModels, probeLlm } from './llm.js';
import { startHealthMonitor, checkHealth, healthState, BACKUP_TASK_CAP } from './health.js';
import { ALL_TOOLS, runTool } from './tools.js';
import { buildSystemPrompt, currentPersona } from './persona.js';
import { Session } from './memory.js';
import { getUser, checkin, spend, addTokens, allBalances, fmt, estimateTokens } from './credits.js';
import { redeem } from './redeem.js';
import { addDeploySlots, slotsOf, listSites } from './deploy.js';
import { getLoads, loadSkill, unloadSkill, addPlugin, delPlugin } from './loads.js';
import { getUserTokens, setUserTokens } from './usertokens.js';
import { inviteLink, recordInvite, inviteCount, claimMilestones, milestoneStatus } from './refs.js';
import { addUsage, listUsage } from './usage.js';
import { usageOf, quotaOf, fmtBytes, cleanupOldFiles, dirOf, listFiles, saveUpload, removeFile, clearUploads, addStorageGB, storageBonusGB } from './userspace.js';
import { visionRead, ocrImage, tesseractRead, visionModel } from './ocr.js';
import * as gate from './gate.js';
import { migrateIfNeeded } from './migrate.js';
import { importPending } from './pendingcodes.js';
import { addGroup, listGroups, getGroup, setGroupFields } from './groups.js';
import { getSettings, saveSettings } from './settings.js';
import { recordTurn } from './metrics.js';
import { extractAndSendFiles } from './files.js';
import { pluginInfo } from './plugins/index.js';
import { scan, skillInfo } from './plugins/skill.js';
import { runShellDirect, tgDownloadFile } from './helpers.js';
import { startDataSync, syncData } from './datasync.js';
import { addMemory, loadMemories, clearMemories, memoryText } from './longmemory.js';
import { modelMultiplier, fmtMult, modelLabel } from './modelpricing.js';

const tg = new Telegram(cfg.token);
const sessions = new Map();
const queues = new Map();
const pendingRedeem = new Set();
const pendingUpload = new Map(); // userId -> 'skill' | 'plugin'
const wsSnaps = new Map(); // messageId -> [rel,...] 工作区列表快照
const pendingPrivate = new Set();
const pendingGroupAsk = new Map(); // chatId -> { userId, ts } 群里点了「请你说话」的人
const pendingGroupAnnounce = new Map(); // chatId -> { userId, ts } 等待管理员发群公告
const botAdminCache = new Map(); // chatId -> { ok, ts } 机器人是否群管理员
const adminMenuSet = new Set();  // 已设置群管理指令菜单的群
let botId = 0;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const ADMIN_FILE = 'data/adminmode.json';
let adminMode = new Set();
try { adminMode = new Set(JSON.parse(fs.readFileSync(ADMIN_FILE, 'utf8'))); } catch {}
const pendingAdminAuth = new Set();
const pendingAdminInput = new Map(); // userId -> 'adj_id' | 'adj_amount' | 'logs' | 'promo' | 'customcode'
const pendingAdminCodeKind = new Map(); // userId -> 'storage' | 'deploy' | 'token'
const pendingAdj = new Map(); // userId -> { id, sign }
function saveAdminMode() { try { fs.writeFileSync(ADMIN_FILE, JSON.stringify([...adminMode])); } catch {} }
const ADMIN_ITEMS = [
  { label: '📊 统计', cb: 'adm:stats' },
  { label: '🔁 切换备用 API', cb: 'adm:backupapi' },
  { label: '↩️ 切回主 API', cb: 'adm:mainapi' },
  { label: '👥 用户列表', cb: 'adm:users' },
  { label: '🎁 快速生成码', cb: 'adm:newcode' },
  { label: '🎲 自定义兑换码', cb: 'adm:customcode' },
  { label: '💰 调整 token', cb: 'adm:adj' },
  { label: '📜 聊天记录', cb: 'adm:logs' },
  { label: '📢 群发宣传', cb: 'adm:promo' },
  { label: '🔄 刷新', cb: 'menu:0' },
  { label: '📝 自定义群宣', cb: 'adm:custompromo' },
  { label: '🚪 退出管理员', cb: 'adm:exit' },
];
const ADMIN_TEXT = '🛡 管理员模式（仅你可见）\n选择操作：';
const running = new Map();
const pendingInput = new Map(); // chatId -> [{text, ts, consumed}]
function addPending(chatId, text) {
  const arr = pendingInput.get(chatId) || [];
  arr.push({ text, ts: Date.now(), consumed: false });
  pendingInput.set(chatId, arr);
}
function drainPending(chatId) {
  const arr = (pendingInput.get(chatId) || []).filter((x) => Date.now() - x.ts < 300000);
  if (arr.length) pendingInput.set(chatId, arr);
  const out = arr.filter((x) => !x.consumed);
  out.forEach((x) => { x.consumed = true; });
  return out.map((x) => x.text);
}
function takeConsumed(chatId, text) {
  const arr = pendingInput.get(chatId) || [];
  const i = arr.findIndex((x) => x.consumed && x.text === text);
  if (i < 0) return false;
  arr.splice(i, 1);
  if (!arr.length) pendingInput.delete(chatId);
  return true;
}

const MENU_CMDS = [
  { label: '🏠 主菜单', cmd: '/start' },
  { label: '❓ 帮助', cmd: '/help' },
  { label: '📖 全部命令', cmd: '/help all' },
  { label: '🎛 精简 / 工程模式', cmd: '/mode' },
  { label: '🖥 伺服器名额', cmd: '/slots' },
  { label: '📅 签到', cmd: '/checkin' },
  { label: '💰 余额', cmd: '/balance' },
  { label: '🎁 兑换码', cmd: '/redeem' },
  { label: '💳 充值余额', cmd: '/recharge' },
  { label: '💎 购买兑换码', cmd: '/buy' },
  { label: '📊 使用记录', cmd: '/usage' },
  { label: '🗂 我的工作区 / 文件', cmd: '/workspace' },
  { label: '💾 永久保存记忆', cmd: '/save' },
  { label: '🔗 邀请好友', cmd: '/invite' },
  { label: '👥 官方群 +100万', cmd: '/joingroup' },
  { label: '🔄 换模型', cmd: '/model' },
  { label: '✍️ 创作模式', cmd: '/creative' },
  { label: '🔓 破甲模式', cmd: '/normal' },
  { label: '🧹 清空记忆', cmd: '/new' },
  { label: '📊 状态', cmd: '/status' },
  { label: '🆔 我的ID', cmd: '/id' },
  { label: '🔌 插件列表', cmd: '/plugins' },
  { label: '🎒 可用技能', cmd: '/skill' },
  { label: '📥 加载技能', cmd: '/load' },
  { label: '📤 卸载技能', cmd: '/unload' },
  { label: '📦 我加载的', cmd: '/loads' },
  { label: '➕ 加插件', cmd: '/addplugin' },
  { label: '🗑 删插件', cmd: '/delplugin' },
  { label: '💻 执行命令', cmd: '/sh' },
  { label: '🔑 我的令牌', cmd: '/token' },
];

function menuPage(page, userId) {
  const per = 4;
  const all = [
    ...MENU_CMDS.map((it) => ({ label: it.label, cb: 'quick:' + it.cmd })),
    ...(userId && adminMode.has(userId) ? ADMIN_ITEMS.map((it) => ({ label: '🛡 ' + it.label, cb: it.cb === 'admp:0' ? 'menu:0' : it.cb })) : []),
  ];
  const total = Math.ceil(all.length / per);
  const p = Math.max(0, Math.min(total - 1, Number(page) || 0));
  const items = all.slice(p * per, p * per + per);
  const rows = [];
  for (let i = 0; i < items.length; i += 2) {
    rows.push(items.slice(i, i + 2).map((it) => ({ text: it.label, callback_data: it.cb })));
  }
  const nav = [];
  if (p > 0) nav.push({ text: '⬅️ 上一页', callback_data: 'menu:' + (p - 1) });
  if (p < total - 1) nav.push({ text: '下一页 ➡️', callback_data: 'menu:' + (p + 1) });
  if (nav.length) rows.push(nav);
  return { rows, page: p, total };
}
const imagesDir = path.join(cfg.dataDir, 'images');
fs.mkdirSync(imagesDir, { recursive: true });

function effectiveModel(st) {
  const m = String(st.llmModel || '').trim();
  // 接口没有 claude 系列模型，选到就退回默认模型
  const usable = (x) => x && !/claude|sonnet/i.test(x);
  if (st.useBackup) {
    if (usable(m)) return m;
    const bm = String(cfg.llmBackupModel || '').trim();
    if (usable(bm)) return bm;
    return cfg.llmModel;
  }
  return usable(m) ? m : cfg.llmModel;
}

const PACKAGES = [
  { id: 'p1', title: '1000 万 token', desc: '1000 万 token，约 150 条对话', stars: 25, tokens: 10000000 },
  { id: 'p2', title: '3000 万 token', desc: '3000 万 token，约 450 条对话', stars: 60, tokens: 30000000 },
  { id: 'p3', title: '1 亿 token', desc: '1 亿 token，约 1500 条对话', stars: 180, tokens: 100000000 },
  { id: 'p4', title: '3 亿 token', desc: '3 亿 token，约 4500 条对话', stars: 450, tokens: 300000000 },
];

function buyMenu() {
  const rows = [];
  for (let i = 0; i < PACKAGES.length; i += 2) {
    rows.push(PACKAGES.slice(i, i + 2).map((p) => ({ text: p.title + ' · ' + p.stars + ' ⭐', callback_data: 'buy:' + p.id })));
  }
  return rows;
}

const BUSY = '⚠️ 伺服器繁忙，请稍后再试。';
const TOKEN_RATE = 3;            // 基础倍率（每步都乘，保留原价）
const BONUS_MULT = 2;            // 前 25 步加成（优化后价格 ×2，拉回接近原来的花费）
const CODE_BONUS_MULT = 15;      // 写代码/做应用前 25 步加成（×3×15=×45，一天签到余额刚好够做 1 个应用）
const LONG_STEP_SURCHARGE = 500000; // 第 50 步额外扣 50 万
const LONG_STEP_INCREMENT = 750000; // 每多满 50 步递增 75 万（100 步 125 万、150 步 200 万…）
const LONG_STEP_EVERY = 50;
const ENGINEER_MULT = 1.5;       // 工程模式（非精简）加成
const LONG_TASK_STEPS = 25;      // 第 26 步起不再加成，只按基础倍率 ×3
const CACHE_DISCOUNT = 0.2;      // 缓存命中部分按 0.2x 计费
const TOOL_FLOOR = 10000;        // 工具任务保底
const TASK_CAP = 10000000;       // 单任务封顶
const OVERDRAFT = 1000000;       // 最多可透支 1,000,000 token

const getSession = (chatId) => {
  if (!sessions.has(chatId)) sessions.set(chatId, new Session(chatId));
  return sessions.get(chatId);
};

const allowed = (userId) => !cfg.allowedUsers.length || cfg.allowedUsers.includes(userId);

async function doRedeem(chatId, userId, code) {
  const r = redeem(userId, code);
  if (!r.ok) return tg.sendMessage(chatId, `❌ ${r.reason}`);
  if (r.kind === 'deploy') {
    addDeploySlots(userId, r.amount);
    return tg.sendMessage(chatId, `🎉 兑换成功！+${r.amount} 个挂伺服器名额`);
  }
  if (r.kind === 'storage') {
    addStorageGB(userId, r.amount);
    return tg.sendMessage(chatId, `🎉 兑换成功！工作区容量 +${r.amount} GB\n当前工作区：${fmtBytes(quotaOf(userId))}`);
  }
  const bal = addTokens(userId, r.amount);
  return tg.sendMessage(chatId, `🎉 兑换成功！+${fmt(r.amount)} token\n当前余额：${fmt(bal)} token`);
}

async function notifyApiSwitch(text) {
  const users = allBalances();
  for (const u of users) await tg.sendMessage(u.id, text).catch(() => null);
  for (const g of listGroups()) await tg.sendMessage(g.id, text).catch(() => null);
}

// ---------- 群管理员检测 / 群管理卡片 ----------
async function botIsGroupAdmin(chatId) {
  const key = String(chatId);
  const c = botAdminCache.get(key);
  if (c && Date.now() - c.ts < 60000) return c.ok;
  let ok = false;
  try {
    const m = await tg.getChatMember(chatId, botId);
    ok = m && (m.status === 'administrator' || m.status === 'creator');
  } catch { ok = false; }
  botAdminCache.set(key, { ok, ts: Date.now() });
  if (botAdminCache.size > 300) botAdminCache.delete(botAdminCache.keys().next().value);
  return ok;
}

const GROUP_ADMIN_CMDS = [
  { command: 'groupmenu', description: '打开群管理卡片菜单' },
  { command: 'ask', description: '和机器人说话（/ask 你的问题）' },
  { command: 'bind', description: '绑定个人帐号（扣该帐号 token）' },
  { command: 'bindgroup', description: '绑定群组余额（用兑换码充值）' },
  { command: 'redeem', description: '给群组或绑定帐号充 token' },
  { command: 'groupinfo', description: '查看本群绑定和余额' },
  { command: 'unbind', description: '解除本群绑定' },
  { command: 'lockgroup', description: '设为仅管理员可发言' },
  { command: 'unlockgroup', description: '解除仅管理员可发言' },
];

async function ensureGroupAdminMenu(chatId) {
  const key = String(chatId);
  if (adminMenuSet.has(key)) return true;
  const ok = await botIsGroupAdmin(chatId);
  if (!ok) return false;
  await tg.setMyCommands(GROUP_ADMIN_CMDS, { scope: { type: 'chat', chat_id: chatId } });
  adminMenuSet.add(key);
  return true;
}

function groupBoundText(chatId) {
  const gi = getGroup(chatId) || {};
  if (gi.groupMode) return '群组余额 ' + fmt(getUser('g:' + chatId).balance) + ' token';
  if (gi.payerId) return '个人帐号 ' + gi.payerId + ' · 余额 ' + fmt(getUser(gi.payerId).balance) + ' token';
  return '未绑定';
}

function groupMenuView(chatId, botAdmin) {
  const txt = [
    '🛡 群管理卡片',
    '本群绑定：' + groupBoundText(chatId),
    '机器人权限：' + (botAdmin ? '管理员 ✅（管理功能可用）' : '普通成员（给它管理员权限后解锁禁言/公告）'),
    '',
    '点按钮直接操作；也可以发指令：',
    '/ask 你的问题 · /bind · /bindgroup · /redeem 码 · /groupinfo · /unbind',
  ].join('\n');
  const rows = [
    [{ text: '🎙 和机器人说话', callback_data: 'gm:ask' }, { text: '📌 绑定信息', callback_data: 'gm:info' }],
    [{ text: '🔗 绑定我', callback_data: 'gm:bind' }, { text: '👥 绑定群组', callback_data: 'gm:bindgroup' }],
    [{ text: '🔒 禁言全群', callback_data: 'gm:lock' }, { text: '🔓 解除禁言', callback_data: 'gm:unlock' }],
    [{ text: '📢 发群公告', callback_data: 'gm:announce' }, { text: '🧹 清空记忆', callback_data: 'gm:new' }],
    [{ text: '💰 群余额', callback_data: 'gm:bal' }, { text: '🔄 刷新', callback_data: 'gm:refresh' }],
  ];
  return { txt, rows };
}

async function sendGroupMenu(chatId) {
  const botAdmin = await botIsGroupAdmin(chatId);
  const v = groupMenuView(chatId, botAdmin);
  return tg.sendMessage(chatId, v.txt, { reply_markup: { inline_keyboard: v.rows } }).catch(() => null);
}

async function isGroupAdmin(chatId, userId) {
  try {
    const m = await tg.getChatMember(chatId, userId);
    return !!(m && (m.status === 'administrator' || m.status === 'creator'));
  } catch { return false; }
}

async function handleCallback(cq) {
  const chatId = cq.message?.chat?.id;
  const userId = cq.from?.id;
  if (!chatId || !allowed(userId)) return tg.answerCallbackQuery(cq.id).catch(() => null);
  await tg.answerCallbackQuery(cq.id).catch(() => null);
  if (cq.data?.startsWith('skp:')) {
    await tg.editMessageReplyMarkup(chatId, cq.message.message_id, { inline_keyboard: skillMenu(cq.data.slice(4)) });
    return;
  }
  if (cq.data === 'continue') {
    await handleMessage({ chat: { id: chatId }, from: { id: userId }, text: '继续' });
    return;
  }
  if (cq.data === 'sklist') {
    await tg.editMessageText(chatId, cq.message.message_id, skillListText(), { reply_markup: { inline_keyboard: skillMenu(0) } });
    return;
  }
  if (cq.data?.startsWith('skd:')) {
    const info = skillInfo(cq.data.slice(4));
    if (!info) return;
    const txt = '🎒 ' + info.title + '（' + info.name + '）\n\n' + info.desc + '\n\n📁 包含：' + info.files.slice(0, 12).join('、') + '\n\n加载：/load ' + info.name;
    await tg.editMessageText(chatId, cq.message.message_id, txt, {
      reply_markup: { inline_keyboard: [[{ text: '⬅️ 返回技能列表', callback_data: 'sklist' }]] },
    });
    return;
  }
  if (cq.data === 'plglist') {
    await tg.editMessageText(chatId, cq.message.message_id, '🔌 已装插件（共 ' + pluginInfo().length + ' 个）\n点按钮看每个插件的工具', { reply_markup: { inline_keyboard: pluginMenu() } });
    return;
  }
  if (cq.data?.startsWith('plg:')) {
    const name = cq.data.slice(4);
    const p = pluginInfo().find((x) => x.name === name);
    if (!p) return;
    const txt = '🔌 插件：' + p.name + '\n文件：' + p.file + '\n\n工具（' + p.tools.length + '）：\n' + p.tools.map((t) => '• ' + t).join('\n');
    await tg.editMessageText(chatId, cq.message.message_id, txt, {
      reply_markup: { inline_keyboard: [[{ text: '⬅️ 返回插件列表', callback_data: 'plglist' }]] },
    });
    return;
  }
  if (cq.data === 'joinclaim') {
    if (joinClaimed(userId)) {
      await tg.answerCallbackQuery(cq.id, '你已经领过啦').catch(() => null);
      return;
    }
    markJoinClaimed(userId);
    const bal = addTokens(userId, 1000000);
    await tg.answerCallbackQuery(cq.id, '领取成功 +1,000,000 token').catch(() => null);
    await tg.sendMessage(chatId, '🎉 已领取官方群奖励：+1,000,000 token\n当前余额：' + fmt(bal) + ' token').catch(() => null);
    return;
  }
  if (cq.data?.startsWith('adjadd:') || cq.data?.startsWith('adjsub:')) {
    const sign = cq.data.startsWith('adjadd:') ? '+' : '-';
    const id = cq.data.split(':')[1];
    pendingAdj.set(userId, { id, sign });
    pendingAdminInput.set(userId, 'adj_amount');
    await tg.answerCallbackQuery(cq.id).catch(() => null);
    await tg.sendMessage(chatId, (sign === '+' ? '➕ 要加多少 token？' : '➖ 要减多少 token？') + '（用户 ' + id + '）');
    return;
  }
  if (cq.data?.startsWith('buy:')) {
    const pkg = PACKAGES.find((p) => p.id === cq.data.slice(4));
    if (!pkg) return;
    await tg.call('sendInvoice', {
      chat_id: chatId,
      title: pkg.title,
      description: pkg.desc,
      payload: 'buy:' + pkg.id + ':' + userId,
      provider_token: '',
      currency: 'XTR',
      prices: [{ label: pkg.title, amount: pkg.stars }],
    }).catch((e) => console.error('[invoice]', e.message));
    return;
  }
  if (cq.data?.startsWith('adm:')) {
    if (!adminMode.has(userId)) { await tg.editMessageText(chatId, cq.message.message_id, '⛔ 你不在管理员模式'); return; }
    const act = cq.data.slice(4);
    if (act === 'backupapi') {
      saveSettings({ useBackup: true });
      const notice = '⚠️ 主模型发生故障，已切换备用线路。\n可能会出现少量故障，请稍后重试。\n（备用线路下每个任务上限 1000 万 token）';
      await notifyApiSwitch(notice);
      await tg.editMessageText(chatId, cq.message.message_id, '✅ 已切换备用 API\n已向所有用户和官方群发送通知。', { reply_markup: { inline_keyboard: [[{ text: '⬅️ 返回菜单', callback_data: 'menu:0' }]] } });
      return;
    }
    if (act === 'mainapi') {
      saveSettings({ useBackup: false });
      const notice = '✅ 主模型线路已恢复，已切回主 API。';
      await notifyApiSwitch(notice);
      await tg.editMessageText(chatId, cq.message.message_id, '✅ 已切回主 API\n已向所有用户和官方群发送通知。', { reply_markup: { inline_keyboard: [[{ text: '⬅️ 返回菜单', callback_data: 'menu:0' }]] } });
      return;
    }
    if (act === 'exit') {
      adminMode.delete(userId);
      saveAdminMode();
      await tg.editMessageText(chatId, cq.message.message_id, '🚪 已退出管理员模式，回到普通用户。', { reply_markup: { inline_keyboard: menuPage(0, userId).rows } });
      return;
    }
    if (act === 'customcode') {
      await tg.editMessageText(chatId, cq.message.message_id, '🎲 自定义兑换码\n\n先选类型：', { reply_markup: { inline_keyboard: [
        [{ text: '💾 工作区储存扩容（GB）', callback_data: 'cctype:storage' }],
        [{ text: '🖥 伺服器名额（个）', callback_data: 'cctype:deploy' }],
        [{ text: '🎫 token 额度', callback_data: 'cctype:token' }],
        [{ text: '⬅️ 返回', callback_data: 'menu:0' }],
      ] } });
      return;
    }
    if (act === 'custompromo') {
      pendingAdminInput.set(userId, 'promo');
      await tg.editMessageText(chatId, cq.message.message_id, '📝 自定义群宣\n发主题/关键词 → AI 帮你写\n发「手动:文案内容」→ 直接发你写的', { reply_markup: { inline_keyboard: [[{ text: '⬅️ 返回', callback_data: 'menu:0' }]] } });
      return;
    }
    if (act === 'adj') {
      pendingAdminInput.set(userId, 'adj_id');
      await tg.editMessageText(chatId, cq.message.message_id, '💰 请输入要调整的用户 ID', { reply_markup: { inline_keyboard: [[{ text: '⬅️ 返回', callback_data: 'menu:0' }]] } });
      return;
    }
    if (act === 'logs') {
      pendingAdminInput.set(userId, 'logs');
      await tg.editMessageText(chatId, cq.message.message_id, '📜 请输入要查看的用户ID', { reply_markup: { inline_keyboard: [[{ text: '⬅️ 返回', callback_data: 'menu:0' }]] } });
      return;
    }
    if (act === 'stats') {
      const rows = allBalances();
      const users = rows.length;
      const totalBal = rows.reduce((a, c) => a + (c.balance || 0), 0);
      const txt = '📊 统计\n用户数：' + users + '\n总余额：' + fmt(totalBal) + ' token\n群组数：' + listGroups().length;
      await tg.editMessageText(chatId, cq.message.message_id, txt, { reply_markup: { inline_keyboard: [[{ text: '⬅️ 返回', callback_data: 'menu:0' }]] } });
      return;
    }
    if (act === 'users') {
      const top = allBalances().sort((a, b) => (b.balance || 0) - (a.balance || 0)).slice(0, 10);
      const txt = '👥 用户列表（按余额）\n' + top.map((v) => v.id + ' · ' + fmt(v.balance || 0) + ' · 已用 ' + fmt(v.totalUsed || 0)).join('\n');
      await tg.editMessageText(chatId, cq.message.message_id, txt, { reply_markup: { inline_keyboard: [[{ text: '⬅️ 返回', callback_data: 'menu:0' }]] } });
      return;
    }
    if (act === 'newcode') {
      const { addCode, randomCode } = await import('./redeem.js');
      const r = addCode(randomCode(), 1000000, 5);
      await tg.editMessageText(chatId, cq.message.message_id, '🎁 新兑换码：' + r.code + '\n额度：' + fmt(r.amount) + ' token\n可兑：' + r.usesLeft + ' 次', { reply_markup: { inline_keyboard: [[{ text: '⬅️ 返回', callback_data: 'menu:0' }]] } });
      return;
    }
    if (act === 'promo') {
      await sendPromo();
      await tg.editMessageText(chatId, cq.message.message_id, '📢 已向 ' + listGroups().length + ' 个群发送宣传文案', { reply_markup: { inline_keyboard: [[{ text: '⬅️ 返回', callback_data: 'menu:0' }]] } });
      return;
    }
    return;
  }
  if (cq.data?.startsWith('cctype:')) {
    if (!adminMode.has(userId)) { await tg.editMessageText(chatId, cq.message.message_id, '⛔ 你不在管理员模式'); return; }
    const kind = cq.data.slice(7);
    if (!['storage', 'deploy', 'token'].includes(kind)) return;
    pendingAdminCodeKind.set(userId, kind);
    pendingAdminInput.set(userId, 'customcode');
    const label = kind === 'storage' ? '工作区储存扩容（GB）' : kind === 'deploy' ? '伺服器名额（个）' : 'token 额度';
    const example = kind === 'storage' ? '- 10 5' : kind === 'deploy' ? '- 3 5' : '- 5000000 10';
    await tg.editMessageText(chatId, cq.message.message_id, '🎲 自定义兑换码 · ' + label + '\n\n发：兑换码 数量 次数\n例：' + example + '\n留 - 表示自动生成码名\n（数量：' + (kind === 'storage' ? 'GB 数' : kind === 'deploy' ? '名额数' : 'token 数') + '，次数：可兑人数）', { reply_markup: { inline_keyboard: [[{ text: '⬅️ 返回', callback_data: 'adm:customcode' }]] } });
    return;
  }
  if (cq.data?.startsWith('gm:')) {
    const op = cq.data.slice(3);
    const chatType = cq.message?.chat?.type;
    if (chatType !== 'group' && chatType !== 'supergroup') return;
    const botAdmin = await botIsGroupAdmin(chatId);
    const userAdmin = await isGroupAdmin(chatId, userId);
    if (op === 'refresh') {
      const v = groupMenuView(chatId, botAdmin);
      await tg.editMessageText(chatId, cq.message.message_id, v.txt, { reply_markup: { inline_keyboard: v.rows } });
      return;
    }
    if (op === 'ask') {
      pendingGroupAsk.set(String(chatId), { userId: String(userId), ts: Date.now() });
      await tg.sendMessage(chatId, '🎙 请你说话\n\n① 直接回复这条消息说出你的问题\n② 或者发：/ask 你的问题');
      return;
    }
    if (op === 'info') {
      let count = 0;
      try { count = await tg.getChatMemberCount(chatId); } catch {}
      await tg.sendMessage(chatId, '📌 群信息\n群 ID：' + chatId + '\n成员：' + count + ' 人\n绑定：' + groupBoundText(chatId) + '\n机器人管理员：' + (botAdmin ? '是 ✅' : '否'));
      return;
    }
    if (op === 'bind') {
      setGroupFields(chatId, { payerId: String(userId), groupMode: false, boundBy: String(userId) });
      await tg.sendMessage(chatId, '✅ 已绑定个人帐号：' + userId + '\n本群和机器人说话将扣除该帐号 token。');
      return;
    }
    if (op === 'bindgroup') {
      setGroupFields(chatId, { groupMode: true, payerId: null, boundBy: String(userId) });
      await tg.sendMessage(chatId, '✅ 已绑定本群余额。\n群组没有签到，用 /redeem 兑换码 给群组充 token。');
      return;
    }
    if (op === 'unbind') {
      setGroupFields(chatId, { groupMode: false, payerId: null });
      await tg.sendMessage(chatId, '✅ 已解除本群绑定。');
      return;
    }
    if (op === 'bal') {
      await tg.sendMessage(chatId, '💰 本群绑定：' + groupBoundText(chatId));
      return;
    }
    if (op === 'new') {
      getSession(chatId).reset();
      await tg.sendMessage(chatId, '🧹 已清空本群记忆。');
      return;
    }
    if (op === 'lock' || op === 'unlock') {
      if (!userAdmin) { await tg.sendMessage(chatId, '⛔ 只有群管理员可以操作。'); return; }
      if (!botAdmin) { await tg.sendMessage(chatId, '⚠️ 我需要群管理员权限才能禁言/解除禁言。'); return; }
      if (op === 'lock') {
        await tg.setChatPermissions(chatId, { can_send_messages: false, can_send_audios: false, can_send_documents: false, can_send_photos: false, can_send_videos: false, can_send_video_notes: false, can_send_voice_notes: false, can_send_polls: false, can_send_other_messages: false, can_add_web_page_previews: false }).catch(() => null);
        await tg.sendMessage(chatId, '🔒 已设置为仅管理员可发言。');
      } else {
        await tg.setChatPermissions(chatId, { can_send_messages: true, can_send_audios: true, can_send_documents: true, can_send_photos: true, can_send_videos: true, can_send_video_notes: true, can_send_voice_notes: true, can_send_polls: true, can_send_other_messages: true, can_add_web_page_previews: true }).catch(() => null);
        await tg.sendMessage(chatId, '🔓 已解除禁言，所有成员可以发言。');
      }
      return;
    }
    if (op === 'announce') {
      if (!userAdmin) { await tg.sendMessage(chatId, '⛔ 只有群管理员可以发群公告。'); return; }
      pendingGroupAnnounce.set(String(chatId), { userId: String(userId), ts: Date.now() });
      await tg.sendMessage(chatId, '📢 请发送公告内容（下一条消息会作为群公告发出）。');
      return;
    }
    return;
  }
  if (cq.data?.startsWith('mode:')) {
    const brief = cq.data.slice(5) === 'brief';
    const sess = getSession(chatId);
    sess.brief = brief;
    sess.save();
    await tg.editMessageText(chatId, cq.message.message_id, '🎛 回复模式（当前：' + (brief ? '精简' : '工程') + '）', {
      reply_markup: { inline_keyboard: [[
        { text: (brief ? '✅ ' : '') + '精简模式', callback_data: 'mode:brief' },
        { text: (!brief ? '✅ ' : '') + '工程模式', callback_data: 'mode:full' },
      ]] },
    });
    return;
  }
  if (cq.data?.startsWith('menu:')) {
    const pg = menuPage(cq.data.slice(5), userId);
    await tg.editMessageReplyMarkup(chatId, cq.message.message_id, { inline_keyboard: pg.rows });
    return;
  }
  if (cq.data?.startsWith('ws:')) {
    const op = cq.data.split(':')[1];
    const idx = Number(cq.data.split(':')[2] || 0);
    const snap = wsSnaps.get(cq.message.message_id) || listFiles(userId).slice(0, 10).map((f) => f.rel);
    if (op === 'g') {
      const rel = snap[idx];
      const f = listFiles(userId).find((x) => x.rel === rel);
      if (!f) { await tg.sendMessage(chatId, '❌ 文件已经不在了（可能已过期清理）'); return; }
      try { await tg.sendDocument(chatId, f.abs, '📄 ' + f.rel + '（' + fmtBytes(f.size) + '）'); }
      catch (e) { await tg.sendMessage(chatId, '❌ 发送失败：' + e.message); }
      return;
    }
    if (op === 'd') {
      const rel = snap[idx];
      if (rel) removeFile(userId, rel);
      await sendWorkspace(chatId, userId, cq.message.message_id);
      return;
    }
    if (op === 'clr') {
      clearUploads(userId);
      await sendWorkspace(chatId, userId, cq.message.message_id);
      return;
    }
    if (op === 'r') {
      await sendWorkspace(chatId, userId, cq.message.message_id);
      return;
    }
  }
  if (cq.data === 'quick:/load' || cq.data === 'quick:/addplugin') {
    const mode = cq.data === 'quick:/load' ? 'skill' : 'plugin';
    pendingUpload.set(userId, mode);
    await tg.answerCallbackQuery(cq.id).catch(() => null);
    await tg.sendMessage(chatId, mode === 'skill'
      ? '📤 请上传技能文件（SKILL.md / .md / .zip）'
      : '📤 请上传插件文件（.js 或 .json）');
    return;
  }
  if (cq.data?.startsWith('quick:')) {
    const cmdText = cq.data.slice(6);
    await handleMessage({ chat: { id: chatId }, from: { id: userId }, text: cmdText });
    return;
  }
  if (cq.data?.startsWith('model:')) {
    const m = cq.data.slice(6);
    saveSettings({ llmModel: m });
    await tg.editMessageText(chatId, cq.message.message_id, '✅ 已切换模型：' + modelLabel(m)).catch(() => null);
    return;
  }
  if (cq.data === 'redeem_ask') {
    pendingRedeem.add(userId);
    await tg.sendMessage(chatId, '🎁 直接把兑换码发给我就行（不用加 /redeem）。');
  }
}

function enqueue(chatId, fn) {
  const prev = queues.get(chatId) || Promise.resolve();
  const next = prev.then(fn).catch((e) => console.error('[queue]', e));
  queues.set(chatId, next.finally(() => { if (queues.get(chatId) === next) queues.delete(chatId); }));
  return next;
}

async function sendChunks(chatId, text, extra = {}) {
  const parts = chunkText(text);
  for (let i = 0; i < parts.length; i++) {
    await tg.sendMessage(chatId, parts[i], i === parts.length - 1 ? extra : {}).catch((e) => console.error('[send]', e.message));
  }
}

function startTyping(chatId) {
  tg.sendChatAction(chatId, 'typing').catch(() => null);
  const timer = setInterval(() => tg.sendChatAction(chatId, 'typing').catch(() => null), 4000);
  return { stop: () => clearInterval(timer) };
}

function skillMenu(page) {
  const all = scan();
  const per = 6;
  const total = Math.max(1, Math.ceil(all.length / per));
  const p = Math.max(0, Math.min(total - 1, Number(page) || 0));
  const items = all.slice(p * per, p * per + per);
  const rows = [];
  for (let i = 0; i < items.length; i += 2) {
    rows.push(items.slice(i, i + 2).map((sk) => ({ text: sk.title, callback_data: 'skd:' + sk.name })));
  }
  const nav = [];
  if (p > 0) nav.push({ text: '⬅️ 上一页', callback_data: 'skp:' + (p - 1) });
  if (p < total - 1) nav.push({ text: '下一页 ➡️', callback_data: 'skp:' + (p + 1) });
  if (nav.length) rows.push(nav);
  return rows;
}

function skillListText() {
  return '🎒 可用技能（共 ' + scan().length + ' 个）\n点按钮看详情，加载用 /load 名字';
}

function pluginMenu() {
  const info = pluginInfo();
  const rows = [];
  for (let i = 0; i < info.length; i += 2) {
    rows.push(info.slice(i, i + 2).map((p) => ({ text: p.name + '（' + p.tools.length + '）', callback_data: 'plg:' + p.name })));
  }
  return rows;
}

function userPluginTools(userId) {
  const { plugins } = getLoads(userId);
  return plugins.map((p) => ({
    type: 'function',
    function: { name: 'plugin__' + p.name, description: (p.desc || p.name) + '（用户自定义插件）', parameters: { type: 'object', properties: {} } },
  }));
}

function ensureOverseasNote(text) {
  const t = String(text || '');
  if (/\.vercel\.app/i.test(t) && !t.includes('海外')) {
    return t + '\n\n⚠️ 该网站仅海外地区可访问（外网可用）';
  }
  return t;
}

// 写代码 / 做应用类任务：不加成，只按基础倍率 ×3（比普通任务省一半）
const CODE_TASK_RE = /(应用|app|软件|程序|代码|源码|脚本|网站|网页|apk|android|html|css|javascript|python|接口|api|插件|小工具|游戏|计算器|记账|待办|简历|博客|系统|工具)/i;

// 统计一段消息的 token 数（新增输入用）
function tokensOfMsgs(msgs) {
  let n = 0;
  for (const m of msgs) {
    const c = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
    n += estimateTokens(c);
    if (m.tool_calls) n += estimateTokens(JSON.stringify(m.tool_calls));
  }
  return n;
}

// 压缩较早的工具输出，控制上下文长度（长任务不会越跑越慢）
function compactMessages(messages) {
  const n = messages.length;
  return messages.map((m, i) => {
    if (i >= n - 8) return m;
    if (m.role === 'tool' && typeof m.content === 'string' && m.content.length > 1200) {
      return { ...m, content: m.content.slice(0, 1200) + '\n…[较早的工具输出已压缩，如需可重新调用工具]' };
    }
    return m;
  });
}

// 包一层重试：超时 / 网络抖动不让整个任务直接挂掉
async function callModel(messages, opts, ac) {
  const r = await gate.run(
    () => chatCompletion(messages, { ...opts, signal: ac.signal, timeoutMs: 90000 }),
    { timeoutMs: 180000 },
  );
  if (r.busy) return { busy: true };
  return { value: r.value };
}

async function sendBillingNote(chatId, userId, charged, meta = {}) {
  const bal = getUser(userId).balance;
  let detail = '';
  if (meta.steps) {
    const tags = [];
    if (meta.steps > LONG_TASK_STEPS) tags.push('第 ' + (LONG_TASK_STEPS + 1) + ' 步起只 ×' + TOKEN_RATE);
    if (meta.codeTask) tags.push('代码/应用任务 ×' + (TOKEN_RATE * CODE_BONUS_MULT));
    if (meta.steps >= LONG_STEP_EVERY) tags.push('长任务额外扣费（50 步 50 万、100 步 125 万、150 步 200 万…）');
    detail = '\n   共 ' + meta.steps + ' 步' + (tags.length ? ' · ' + tags.join(' · ') : '');
  }
  await tg.sendMessage(chatId, '💰 本次任务扣除 ' + fmt(charged) + ' token' + detail + '\n💳 剩余 ' + fmt(bal) + ' token\n💾 想永久记住这段对话？发 /save').catch(() => null);
}

async function replyWithStatus(chatId, statusId, finalText) {
  const parts = chunkText(ensureOverseasNote(finalText));
  if (statusId) {
    await tg.editMessageText(chatId, statusId, parts[0], { reply_markup: { inline_keyboard: [] } });
    for (const p of parts.slice(1)) await tg.sendMessage(chatId, p).catch(() => null);
  } else {
    await sendChunks(chatId, finalText);
  }
}

async function handleUpload(msg, userId, chatId) {
  const doc = msg.document;
  const file = await tgDownloadFile(tg, doc.file_id);
  const buf = file.buf || Buffer.from(file.base64, 'base64');
  const saved = saveUpload(userId, buf, String(doc.file_name || ('file-' + Date.now())));
  const safeName = saved.name;
  const dest = saved.abs;
  const savedLine = '📁 该文件已放置在工作区，可随时调用\n📄 ' + saved.rel + '（' + fmtBytes(saved.size) + '）\n🗂 发 /workspace 查看 / 取回文件';

  const mode = pendingUpload.get(userId) || null;
  pendingUpload.delete(userId);

  if (mode === 'skill') {
    let name = safeName.replace(/\.(md|zip)$/i, '').replace(/[^\w\-\u4e00-\u9fff]/g, '_') || 'skill';
    let skillDir = path.join(cfg.dataDir, 'skills', name);
    if (/\.zip$/i.test(safeName)) {
      const tmp = path.join(cfg.workDir, '.sk-' + Date.now().toString(36));
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.mkdirSync(tmp, { recursive: true });
      await runShellDirect('unzip -o -q "' + dest + '" -d "' + tmp + '"');
      const find = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) { const r = find(p); if (r) return r; }
          else if (e.name === 'SKILL.md') return p;
        }
        return null;
      };
      const skillMd = find(tmp);
      if (!skillMd) {
        fs.rmSync(tmp, { recursive: true, force: true });
        await tg.sendMessage(chatId, '❌ 压缩包里没有 SKILL.md\n' + savedLine);
        return { done: true };
      }
      fs.mkdirSync(skillDir, { recursive: true });
      fs.cpSync(path.dirname(skillMd), skillDir, { recursive: true });
      fs.rmSync(tmp, { recursive: true, force: true });
    } else {
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(path.join(skillDir, 'SKILL.md'), buf);
    }
    try {
      const md = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
      const fm = md.match(/^name:\s*(.+)$/m);
      if (fm && fm[1].trim()) {
        const real = fm[1].trim().replace(/[^\w\-\u4e00-\u9fff]/g, '_');
        if (real && real !== name) {
          const realDir = path.join(cfg.dataDir, 'skills', real);
          if (fs.existsSync(realDir)) fs.rmSync(realDir, { recursive: true, force: true });
          fs.renameSync(skillDir, realDir);
          name = real;
          skillDir = realDir;
        }
      }
    } catch { /* ignore */ }
    const r = loadSkill(userId, name);
    await tg.sendMessage(chatId, (r.ok ? '✅ 技能已加载：' + name : '❌ ' + r.reason) + '\n' + savedLine);
    return { done: true };
  }

  if (mode === 'plugin') {
    let name = safeName.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_') || 'plugin';
    let desc = '用户上传的插件';
    let command = '';
    if (/\.json$/i.test(safeName)) {
      try {
        const j = JSON.parse(buf.toString('utf8'));
        name = String(j.name || name);
        desc = String(j.desc || desc);
        command = String(j.command || '');
      } catch {
        await tg.sendMessage(chatId, '❌ 插件 JSON 解析失败\n' + savedLine);
        return { done: true };
      }
    } else if (/\.js$/i.test(safeName)) {
      command = 'node "' + dest + '"';
    } else {
      await tg.sendMessage(chatId, '❌ 插件只支持 .js 或 .json\n' + savedLine);
      return { done: true };
    }
    const r = addPlugin(userId, { name, desc, command });
    if (!r.ok) {
      await tg.sendMessage(chatId, '❌ ' + r.reason + '\n' + savedLine);
      return { done: true };
    }
    await tg.sendMessage(chatId, '✅ 插件已加载：' + r.plugin.name + '\n' + savedLine);
    return { done: true };
  }

  // 普通文件：已存工作区，通知用户
  await tg.sendMessage(chatId, savedLine);
  return { done: false, saved };
}

// 其它媒体（语音 / 音频 / 视频 / 动画 / 贴纸）一律存工作区并通知
async function saveMedia(msg, media, userId, chatId) {
  try {
    const file = await tgDownloadFile(tg, media.file_id);
    const buf = file.buf || Buffer.from(file.base64, 'base64');
    const ext = file.ext && file.ext !== '.bin' ? file.ext : '.bin';
    const kind = msg.audio ? 'audio' : msg.voice ? 'voice' : msg.video ? 'video'
      : msg.video_note ? 'video-note' : msg.animation ? 'anim' : 'sticker';
    const saved = saveUpload(userId, buf, `${kind}-${Date.now()}${ext}`);
    await tg.sendMessage(chatId, '📁 该文件已放置在工作区，可随时调用\n📄 ' + saved.rel + '（' + fmtBytes(saved.size) + '）\n🗂 发 /workspace 查看 / 取回文件').catch(() => null);
  } catch (e) {
    console.error('[media]', e.message);
    await tg.sendMessage(chatId, '⚠️ 文件保存失败：' + e.message).catch(() => null);
  }
}

// 工作区列表（文字 + 按钮）
function workspaceView(userId) {
  const files = listFiles(userId);
  const used = usageOf(userId);
  const quota = quotaOf(userId);
  const lines = files.slice(0, 30).map((f, i) => `${i + 1}. 📄 ${f.rel} · ${fmtBytes(f.size)}`);
  const txt = [
    '🗂 我的工作区',
    `已用：${fmtBytes(used)} / ${fmtBytes(quota)} · 文件 ${files.length} 个`,
    '上传的图片 / 文档 / 语音 / 视频都会自动存在这里，7 天没动过会自动清理。',
    '',
    files.length ? lines.join('\n') + (files.length > 30 ? `\n…还有 ${files.length - 30} 个` : '') : '（还没有文件，直接发文件/图片给我就行）',
  ].join('\n');
  const rows = files.slice(0, 10).map((f, i) => ([
    { text: '📥 ' + f.name.slice(0, 26), callback_data: 'ws:g:' + i },
    { text: '🗑', callback_data: 'ws:d:' + i },
  ]));
  if (files.length) rows.push([{ text: '🔄 刷新', callback_data: 'ws:r' }, { text: '🧹 清空 uploads', callback_data: 'ws:clr' }]);
  return { txt, rows, files: files.slice(0, 10).map((f) => f.rel) };
}

async function sendWorkspace(chatId, userId, editMsgId) {
  const v = workspaceView(userId);
  let mid = editMsgId;
  if (editMsgId) {
    await tg.editMessageText(chatId, editMsgId, v.txt, { reply_markup: { inline_keyboard: v.rows } }).catch(() => null);
  } else {
    const m = await tg.sendMessage(chatId, v.txt, { reply_markup: { inline_keyboard: v.rows } }).catch(() => null);
    mid = m?.message_id;
  }
  if (mid) {
    wsSnaps.set(mid, v.files);
    if (wsSnaps.size > 200) wsSnaps.delete(wsSnaps.keys().next().value);
  }
  return v.txt;
}

async function handleMessage(msg) {
  const chatId = msg.chat.id;
  const isGroup = msg.chat.type === 'group' || msg.chat.type === 'supergroup';
  let isNewGroup = false;
  if (isGroup) {
    isNewGroup = !listGroups().some((g) => g.id === String(chatId));
    addGroup(chatId, msg.chat.title || '');
    ensureGroupAdminMenu(chatId).catch(() => {});
  }

  const userId = msg.from?.id;
  if (!allowed(userId)) return;

  if (msg.successful_payment) {
    const sp = msg.successful_payment;
    const m = String(sp.invoice_payload || '').match(/^buy:([^:]+):(\d+)$/);
    if (m) {
      const pkg = PACKAGES.find((p) => p.id === m[1]);
      if (pkg) {
        try {
          const { addCode, randomCode } = await import('./redeem.js');
          const r = addCode(randomCode(), pkg.tokens, 1, 'token');
          await tg.sendMessage(chatId, '✅ 支付成功！\n\n兑换码：' + r.code + '\n额度：' + fmt(pkg.tokens) + ' token\n\n发 /redeem ' + r.code + ' 即可兑换，也可以送人。');
        } catch (e) {
          await tg.sendMessage(chatId, '✅ 支付成功，但发放兑换码失败，请联系 @Maomaotaiku 处理。');
        }
      }
    }
    return;
  }

  const payerId = msg.__payerId || userId;
  const user = getUser(payerId);
  const text = (msg.text ?? msg.caption ?? '').trim();
  if (text && !text.startsWith('/') && takeConsumed(chatId, text)) return;

  // ---------- 管理员密码输入 ----------
  if (pendingAdminAuth.has(userId) && !text.startsWith('/')) {
    pendingAdminAuth.delete(userId);
    if (text === ADMIN_PASSWORD) {
      adminMode.add(userId);
      saveAdminMode();
      return handleMessage({ chat: { id: chatId, type: 'private' }, from: msg.from, text: '/start' });
    }
    return tg.sendMessage(chatId, '❌ 密码错误');
  }

  // ---------- 管理员输入：调 token / 看聊天记录 ----------
  if (pendingAdminInput.has(userId) && !text.startsWith('/')) {
    const act = pendingAdminInput.get(userId);
    pendingAdminInput.delete(userId);
    if (act === 'adj_id') {
      const target = text.trim().replace(/[^0-9]/g, '');
      if (!target) return tg.sendMessage(chatId, '❌ 用户ID 只能是数字');
      pendingAdj.set(userId, { id: target, sign: null });
      return tg.sendMessage(chatId, '💰 用户 ' + target + '\n要加 token 还是减 token？', {
        reply_markup: { inline_keyboard: [[
          { text: '➕ 加 token', callback_data: 'adjadd:' + target },
          { text: '➖ 减 token', callback_data: 'adjsub:' + target },
        ]] },
      });
    }
    if (act === 'adj_amount') {
      const st = pendingAdj.get(userId) || {};
      const n = Number(text.replace(/[^0-9]/g, ''));
      if (!n) return tg.sendMessage(chatId, '❌ 请输入数字');
      const delta = st.sign === '-' ? -n : n;
      const bal = addTokens(st.id, delta);
      pendingAdj.delete(userId);
      return tg.sendMessage(chatId, '✅ 已调整用户 ' + st.id + '：' + (delta >= 0 ? '+' : '-') + fmt(Math.abs(delta)) + ' token\n当前余额：' + fmt(bal));
    }
    if (act === 'promo') {
      let content = text;
      if (/^手动[:：]/.test(content)) content = content.replace(/^手动[:：]/, '').trim();
      else {
        try {
          const r = await chatCompletion([{ role: 'system', content: '你是猫毛 Bot 的宣传文案写手。根据主题写一段 100-200 字的群宣传文案。要求：不要称呼主人、不要解释、不要 markdown、直接输出文案正文；必须包含 @maomaoaigoodhelperbot 和官方群链接 https://t.me/+OIAImnizCPcwY2Q9。' }, { role: 'user', content: '主题/关键词：' + content }], { tools: undefined, maxTokens: 600, reasoningEffort: 'minimal', signal: AbortSignal.timeout(60000) });
          content = String(r.choices[0].message.content || '').trim() || content;
        } catch (e) { return tg.sendMessage(chatId, '❌ 生成失败：' + e.message); }
      }
      const grps = listGroups();
      if (!grps.length) return tg.sendMessage(chatId, '⚠️ 还没有记录到群组。请先在官方群里 @ 我一次，再回来发。\n\n生成的文案：\n' + content);
      let sent = 0;
      for (const g of grps) { await tg.sendMessage(g.id, content).catch(() => null); sent++; }
      return tg.sendMessage(chatId, '📢 已发送到 ' + sent + ' 个群：\n\n' + content);
    }
    if (act === 'customcode') {
      const kind = pendingAdminCodeKind.get(userId) || 'token';
      pendingAdminCodeKind.delete(userId);
      const parts = text.trim().split(/[\s,，]+/).filter(Boolean);
      if (parts.length < 2) return tg.sendMessage(chatId, '❌ 格式：兑换码 数量 次数（例：- 5000000 10）');
      const { addCode, randomCode } = await import('./redeem.js');
      const code = parts[0] === '-' ? randomCode() : parts[0].toUpperCase();
      const amount = Number(String(parts[1]).replace(/[^0-9]/g, ''));
      const uses = Number(String(parts[2] || '1').replace(/[^0-9]/g, '')) || 1;
      if (!amount) return tg.sendMessage(chatId, '❌ 数量必须是数字');
      const r = addCode(code, amount, uses, kind);
      if (!r.ok) return tg.sendMessage(chatId, '❌ ' + r.reason);
      const what = kind === 'storage' ? (r.amount + ' GB 工作区') : kind === 'deploy' ? (r.amount + ' 个伺服器名额') : (fmt(r.amount) + ' token');
      return tg.sendMessage(chatId, '✅ 兑换码已生成\n类型：' + (kind === 'storage' ? '工作区储存扩容' : kind === 'deploy' ? '伺服器名额' : 'token') + '\n码：' + r.code + '\n数量：' + what + '\n可兑次数：' + r.usesLeft + '\n\n直接发 /redeem ' + r.code + ' 就能兑');
    }
    if (act === 'logs') {
      const target = text.trim().replace(/[^0-9]/g, '');
      const fp = 'data/sessions/' + target + '.json';
      if (!fs.existsSync(fp)) return tg.sendMessage(chatId, '❌ 找不到该用户的聊天记录：' + target);
      let msgs = [];
      try { msgs = JSON.parse(fs.readFileSync(fp, 'utf8')).messages || []; } catch {}
      const lines = msgs.filter((x) => x.role === 'user' || x.role === 'assistant').map((x) => {
        let c = x.content;
        if (Array.isArray(c)) c = c.map((p) => (p.type === 'text' ? p.text : '[图片]')).join(' ');
        const ts = x.ts ? new Date(x.ts).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '未知时间';
        return '[' + ts + '] ' + (x.role === 'user' ? '用户 ' + target : '猫毛 Bot') + '：' + String(c || '').replace(/\s+/g, ' ');
      });
      const outDir = 'data/work/out';
      try { fs.mkdirSync(outDir, { recursive: true }); } catch {}
      const fp2 = outDir + '/chat-' + target + '-' + Date.now().toString(36) + '.txt';
      fs.writeFileSync(fp2, '用户 ' + target + ' 的聊天记录\n导出时间：' + new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) + '\n\n' + (lines.join('\n') || '(无)'), 'utf8');
      await tg.sendDocument(chatId, fp2, '📜 用户 ' + target + ' 的聊天记录（' + lines.length + ' 条）').catch((e) => console.error('[senddoc]', e.message));
      return tg.sendMessage(chatId, '📜 已导出聊天记录：' + lines.length + ' 条').catch(() => null);
    }
  }

  // ---------- 群组：平时不触发，只有指令才能和机器人说话 ----------
  if (isGroup && !msg.__groupAsk) {
    if (/^\/(私|pm|secret)(@\w+)?$/i.test(text)) {
      pendingPrivate.add(userId);
      return tg.sendMessage(chatId, '🤫 好，你下一条消息我会私信回复（仅你可见）。').catch(() => null);
    }
    if (pendingPrivate.has(userId) && text && !text.startsWith('/')) {
      pendingPrivate.delete(userId);
      tg.sendMessage(chatId, '🤫 已私信回复你').catch(() => null);
      return handleMessage({ chat: { id: userId, type: 'private' }, from: msg.from, text });
    }
    if (text.startsWith('/')) {
      const cmdRaw = text.split(/\s+/)[0];
      const gcmd = cmdRaw.split('@')[0].toLowerCase();
      const garg = text.slice(cmdRaw.length).trim();
      const gi = getGroup(chatId) || {};
      const gPayer = gi.groupMode ? ('g:' + chatId) : (gi.payerId ? String(gi.payerId) : null);
      const boundText = gi.groupMode
        ? ('群组余额 ' + fmt(getUser('g:' + chatId).balance) + ' token')
        : (gi.payerId ? ('个人帐号 ' + gi.payerId + ' · 余额 ' + fmt(getUser(gi.payerId).balance) + ' token') : '未绑定');

      if (gcmd === '/bind' || gcmd === '/绑定') {
        const target = garg.replace(/[^0-9]/g, '');
        const id = target || String(userId);
        if (target && target !== String(userId) && !cfg.adminUsers.includes(userId)) {
          return tg.sendMessage(chatId, '⚠️ 只能绑定自己的帐号（直接发 /bind），或由管理员发 /bind 用户ID。');
        }
        setGroupFields(chatId, { payerId: id, groupMode: false, boundBy: String(userId) });
        return tg.sendMessage(chatId, '✅ 已绑定个人帐号：' + id + '\n本群和机器人说话将扣除该帐号 token。');
      }
      if (gcmd === '/bindgroup' || gcmd === '/绑定群组') {
        setGroupFields(chatId, { groupMode: true, payerId: null, boundBy: String(userId) });
        return tg.sendMessage(chatId, '✅ 已绑定本群余额。\n群组没有签到，用 /redeem 兑换码 给群组充 token。\n说话：先发 /ask 再发内容。');
      }
      if (gcmd === '/unbind' || gcmd === '/解绑') {
        setGroupFields(chatId, { groupMode: false, payerId: null });
        return tg.sendMessage(chatId, '✅ 已解除本群绑定。');
      }
      if (gcmd === '/groupinfo' || gcmd === '/绑定信息') {
        return tg.sendMessage(chatId, '📌 本群绑定：' + boundText + '\n\n/bind — 绑定自己的帐号\n/bind 用户ID — 管理员绑定他人\n/bindgroup — 绑定群组余额\n/redeem 兑换码 — 给绑定帐号或群组充值\n/ask — 和机器人说话');
      }
      if (gcmd === '/redeem' || gcmd === '/兑换') {
        if (!garg) return tg.sendMessage(chatId, '用法：/redeem 兑换码');
        const target = gPayer || ('g:' + chatId);
        if (!gPayer) setGroupFields(chatId, { groupMode: true, boundBy: String(userId) });
        return doRedeem(chatId, target, garg);
      }
      if (gcmd === '/groupmenu' || gcmd === '/管理' || gcmd === '/群管理' || gcmd === '/menu') {
        return sendGroupMenu(chatId);
      }
      if (gcmd === '/unlockgroup') {
        if (!(await isGroupAdmin(chatId, userId))) return tg.sendMessage(chatId, '⛔ 只有群管理员可以操作。');
        await tg.setChatPermissions(chatId, { can_send_messages: true, can_send_audios: true, can_send_documents: true, can_send_photos: true, can_send_videos: true, can_send_video_notes: true, can_send_voice_notes: true, can_send_polls: true, can_send_other_messages: true, can_add_web_page_previews: true }).catch(() => null);
        return tg.sendMessage(chatId, '🔓 已解除禁言，所有成员可以发言。');
      }
      if (gcmd === '/ask' || gcmd === '/说' || gcmd === '/talk' || gcmd === '/chat') {
        if (!gPayer) {
          return tg.sendMessage(chatId, '⚠️ 本群还没绑定帐号，先发：\n/bind — 绑定自己的帐号\n/bindgroup — 绑定群组余额（用 /redeem 充值）');
        }
        if (garg) {
          // /ask 你的问题 —— 直接把问题带在指令里，最稳（群里 privacy 模式也能收到）
          return handleMessage({ ...msg, text: garg, __groupAsk: true, __payerId: gPayer });
        }
        pendingGroupAsk.set(String(chatId), { userId: String(userId), ts: Date.now() });
        return tg.sendMessage(chatId, '🎙 请你说话\n\n① 直接回复这条消息说出你的问题\n② 或者发：/ask 你的问题\n\n（机器人没关 privacy 模式时，普通群聊消息收不到）');
      }
      if (gcmd === '/lockgroup' && ((await isGroupAdmin(chatId, userId)) || cfg.adminUsers.includes(userId))) {
        await tg.setChatPermissions(chatId, { can_send_messages: false, can_send_audios: false, can_send_documents: false, can_send_photos: false, can_send_videos: false, can_send_video_notes: false, can_send_voice_notes: false, can_send_polls: false, can_send_other_messages: false, can_add_web_page_previews: false }).catch(() => null);
        return tg.sendMessage(chatId, '🔒 已设置为仅管理员可发言。').catch(() => null);
      }
      return; // 其它指令在群里不处理
    }
    // 管理员发群公告
    const ann = pendingGroupAnnounce.get(String(chatId));
    if (ann && String(ann.userId) === String(userId) && text && Date.now() - ann.ts < 10 * 60 * 1000) {
      pendingGroupAnnounce.delete(String(chatId));
      await tg.sendMessage(chatId, '📢 群公告\n\n' + text).catch(() => null);
      if (await botIsGroupAdmin(chatId)) await tg.deleteMessage(chatId, msg.message_id).catch(() => null);
      return;
    }
    // 非指令：只有「请你说话」的那个人能触发机器人，其他群聊一律忽略
    const ask = pendingGroupAsk.get(String(chatId));
    const askFresh = ask && (Date.now() - ask.ts < 10 * 60 * 1000);
    if (askFresh && String(ask.userId) === String(userId) && text) {
      pendingGroupAsk.delete(String(chatId));
      const gi = getGroup(chatId) || {};
      const gPayer = gi.groupMode ? ('g:' + chatId) : (gi.payerId ? String(gi.payerId) : null);
      if (!gPayer) return tg.sendMessage(chatId, '⚠️ 本群还没绑定帐号，先发 /bind 或 /bindgroup');
      return handleMessage({ ...msg, __groupAsk: true, __payerId: gPayer });
    }
    if (ask && !askFresh) pendingGroupAsk.delete(String(chatId));
    return; // 普通群聊：不触发机器人
  }

  // ---------- 命令 ----------
  if (text.startsWith('/')) {
    const [cmdRaw] = text.split(/\s+/);
    const cmd = cmdRaw.split('@')[0].toLowerCase();
    const arg = text.slice(cmdRaw.length).trim();
    const sess = getSession(chatId);
    const st = getSettings();

    switch (cmd) {
      case '/start': {
        if (arg.startsWith('ref_')) {
          const inviter = arg.slice(4).replace(/[^0-9]/g, '');
          const r = recordInvite(userId, inviter);
          if (r.ok) {
            addTokens(userId, cfg.refInvitee || 500000);
            addTokens(Number(inviter), cfg.refInviter || 1000000);
            let note = '🎉 有人通过你的邀请链接加入了，+1,000,000 token\n已邀请 ' + r.count + ' 人';
            const ms = claimMilestones(Number(inviter));
            for (const m of ms) {
              const bonus = addTokens(Number(inviter), m.reward);
              note += '\n🏆 达成 ' + m.count + ' 人成就，额外 +' + fmt(m.reward) + ' token（余额 ' + fmt(bonus) + '）';
            }
            await tg.sendMessage(Number(inviter), note).catch(() => null);
            await tg.sendMessage(chatId, '🎉 邀请奖励到账：+500,000 token').catch(() => null);
          }
        }
        const l = getLoads(userId);
        const txt = [
          ...(adminMode.has(userId) ? ['🔴 管理员状态（仅你可见）'] : []),
          '🐱 猫毛 Bot（@maomaoaigoodhelperbot）',
          '不设限 AI：聊天 · 写代码 · 做 APK · 反编译 · 挂网站 · 技能包 · 签到领 token',
          '',
          '💰 余额：' + fmt(user.balance) + ' token',
          '📅 连续签到：' + (user.streak || 0) + ' 天（上次：' + (user.lastCheckin || '从未') + '）',
          '🧠 模型：' + modelLabel(st.llmModel),
          '🎭 模式：' + (sess.creative ? '创作' : '破甲'),
          '🔌 工具：开 · 已加载技能 ' + l.skills.length + ' 个 / 插件 ' + l.plugins.length + ' 个',
          '',
          '💳 充值 / 反馈：@Maomaotaiku',
          '',
          '点下面的按钮，或者直接发消息开聊。',
        ].join('\n');
        return tg.sendMessage(chatId, txt, {
          reply_markup: {
            inline_keyboard: [
              [{ text: '💎 购买 token', callback_data: 'quick:/buy' }, { text: '💳 充值', callback_data: 'quick:/recharge' }],
              ...menuPage(0, userId).rows,
            ],
          },
        });
      }

      case '/help': {
        if (arg !== 'all') {
          return tg.sendMessage(chatId, [
            '🤖 猫毛 Bot',
            '',
            '/start — 主菜单（余额、快捷按钮）',
            '/checkin — 每日签到',
            '/redeem — 兑换码',
            '/buy — 💎 用 Stars 购买 token 兑换码',
            '/model — 换模型',
            '/workspace — 🗂 我的工作区（上传的文件都在这，可一键取回）',
            '/help all — 查看全部命令',
            '',
            '发图片给我 → 自动读图里的文字（OCR）；发文件/语音/视频 → 自动存进工作区。',
            '其他模式：/creative 创作 · /normal 破甲 · /new 清空记忆',
          ].join('\n'));
        }
        return sendChunks(chatId, [
          '📖 全部命令',
          '',
          '/start /help /help all',
          '/checkin /balance /redeem /buy',
          '/model /creative /normal /new',
          '/plugins — 已装插件',
          '/skill — 可用技能',
          '/load 技能名 · /unload 技能名 · /loads',
          '/addplugin 名字|描述|命令 · /delplugin 名字',
          '/workspace — 工作区文件（/files 同义）',
          '/status · /id · /sh 命令',
          '',
          '上传的图片 / 文档 / 语音 / 视频会自动存到工作区 uploads/，并提示保存位置。',
          '发图片会直接读图：图片文字用 OCR，画面内容用视觉模型。',
          '',
          '💡 计费：只算每步新增内容（不再重复收历史）。',
          '普通任务前 25 步 ×3×2，第 26 步起只 ×3；写代码/做应用任务前 25 步 ×3×15，第 26 步起只 ×3；每满 50 步额外扣 50 万；生图 15 万/张。',
        ].join('\n'));
      }

      case '/id':
        return tg.sendMessage(chatId, `chat_id: ${chatId}\nuser_id: ${userId}`);

      case '/checkin':
      case '/sign': {
        const r = checkin(userId);
        if (r.already) {
          return tg.sendMessage(chatId, `今天已经签过啦～\n连续签到：${r.streak} 天\n当前余额：${fmt(r.balance)} token\n下次签到：${r.nextAt}`);
        }
        return tg.sendMessage(chatId, [
          `✅ 签到成功！+${fmt(r.added)} token`,
          `连续签到：${r.streak} 天`,
          `当前余额：${fmt(r.balance)} token`,
        ].join('\n'));
      }

      case '/balance':
      case '/money':
        return tg.sendMessage(chatId, [
          `💰 余额：${fmt(user.balance)} token`,
          `已用：${fmt(user.totalUsed)} token`,
          `累计签到：${fmt(user.totalCheckin)} token`,
          `上次签到：${user.lastCheckin || '从未'}`,
        ].join('\n'));

      case '/creative':
        sess.creative = true;
        sess.save();
        return tg.sendMessage(chatId, '✍️ 已切换到创作模式：写小说、剧本、同人、开车，直接说要什么。');

      case '/normal':
        sess.creative = false;
        sess.save();
        return tg.sendMessage(chatId, '🔓 已切回破甲模式。');

      case '/new':
        sess.reset();
        return tg.sendMessage(chatId, '🧹 记忆已清空。');

      case '/sys': {
        if (!arg) return sendChunks(chatId, currentPersona(sess));
        if (arg.toLowerCase() === 'reset') {
          sess.systemOverride = null;
          sess.save();
          return tg.sendMessage(chatId, '✅ 已恢复默认人设。');
        }
        sess.systemOverride = arg;
        sess.save();
        return tg.sendMessage(chatId, `✅ 人设已更新（${arg.length} 字）。`);
      }

      case '/persona':
        return sendChunks(chatId, currentPersona(sess));

      case '/model': {
        if (arg) {
          saveSettings({ llmModel: arg });
          sess.model = arg;
          sess.save();
          return tg.sendMessage(chatId, `✅ 模型切换为 ${arg}（${fmtMult(modelMultiplier(arg))}）`);
        }
        const models = await listModels();
        if (!models.length) return tg.sendMessage(chatId, '拿不到模型列表，请直接发 /model 模型名');
        const rows = [];
        for (let i = 0; i < models.length; i += 2) {
          rows.push(models.slice(i, i + 2).map((m) => ({ text: (m === st.llmModel ? '✅ ' : '') + modelLabel(m), callback_data: 'model:' + m })));
        }
        return tg.sendMessage(chatId, '🧠 当前模型：' + modelLabel(st.llmModel) + '\n（括号里是该模型的计费倍率）\n点下面的按钮切换：', {
          reply_markup: { inline_keyboard: rows },
        });
      }

      case '/plugins': {
        return tg.sendMessage(chatId, '🔌 已装插件（共 ' + pluginInfo().length + ' 个）\n点按钮看每个插件的工具', { reply_markup: { inline_keyboard: pluginMenu() } });
      }

      case '/redeem':
      case '/兑换': {
        if (!arg) {
          return tg.sendMessage(chatId, '🎁 点下面的按钮，或者直接发：\n/redeem 你的兑换码', {
            reply_markup: {
              inline_keyboard: [[{ text: '🎁 输入兑换码', callback_data: 'redeem_ask' }]],
            },
          });
        }
        return doRedeem(chatId, userId, arg);
      }

      case '/skill': {
        return tg.sendMessage(chatId, skillListText(), { reply_markup: { inline_keyboard: skillMenu(0) } });
      }

      case '/load': {
        if (!arg) {
          pendingUpload.set(userId, 'skill');
          return tg.sendMessage(chatId, '📤 请上传技能文件（SKILL.md / .md / .zip）');
        }
        const r = loadSkill(userId, arg);
        return tg.sendMessage(chatId, r.ok ? `✅ 已加载技能「${arg}」到你的名下` : `❌ ${r.reason}`);
      }

      case '/unload': {
        if (!arg) return tg.sendMessage(chatId, '用法：/unload 技能名');
        return tg.sendMessage(chatId, unloadSkill(userId, arg) ? `✅ 已卸载「${arg}」` : '没找到这个技能');
      }

      case '/loads': {
        const l = getLoads(userId);
        return sendChunks(chatId, [
          '📦 你加载的技能：' + (l.skills.join(', ') || '无'),
          '🔌 你加载的插件：' + (l.plugins.map((p) => p.name).join(', ') || '无'),
        ].join('\n'));
      }

      case '/addplugin': {
        if (!arg) {
          pendingUpload.set(userId, 'plugin');
          return tg.sendMessage(chatId, '📤 请上传插件文件（.js 或 .json）');
        }
        const [nm, ...restParts] = arg.split('|');
        const rest = restParts.join('|');
        const i = rest.indexOf('|');
        const desc = i >= 0 ? rest.slice(0, i) : rest;
        const command = i >= 0 ? rest.slice(i + 1) : '';
        const r = addPlugin(userId, { name: nm.trim(), desc: desc.trim(), command: command.trim() });
        return tg.sendMessage(chatId, r.ok ? `✅ 插件已加载：${r.plugin.name}` : `❌ ${r.reason}`);
      }

      case '/delplugin': {
        if (!arg) return tg.sendMessage(chatId, '用法：/delplugin 插件名');
        return tg.sendMessage(chatId, delPlugin(userId, arg) ? `✅ 已删除插件「${arg}」` : '没找到这个插件');
      }

      case '/mode': {
        return tg.sendMessage(chatId, '🎛 回复模式（当前：' + (sess.brief ? '精简' : '工程') + '）', {
          reply_markup: { inline_keyboard: [[
            { text: (sess.brief ? '✅ ' : '') + '精简模式', callback_data: 'mode:brief' },
            { text: (!sess.brief ? '✅ ' : '') + '工程模式', callback_data: 'mode:full' },
          ]] },
        });
      }

      case '/token': {
        const cur = getUserTokens(userId);
        if (!arg) {
          return tg.sendMessage(chatId, '🔑 Vercel 令牌：' + (cur.vercel ? '已设置' : '未设置') + '\n设置：/token vercel=你的令牌');
        }
        const i = arg.indexOf('=');
        const v = (i >= 0 ? arg.slice(i + 1) : arg).trim();
        if (!v) return tg.sendMessage(chatId, '格式：/token vercel=你的令牌');
        setUserTokens(userId, { vercel: v });
        return tg.sendMessage(chatId, '✅ 已保存 Vercel 令牌。');
      }

      case '/admin': {
        if (adminMode.has(userId)) {
          return handleMessage({ chat: { id: chatId, type: 'private' }, from: msg.from, text: '/start' });
        }
        pendingAdminAuth.add(userId);
        return tg.sendMessage(chatId, '🔐 请输入管理员密码');
      }

      case '/joingroup': {
        return tg.sendMessage(chatId, '👥 加入猫毛 Bot 官方群，领 1,000,000 token！\n' + OFFICIAL_GROUP_LINK, {
          reply_markup: { inline_keyboard: [[{ text: '✅ 我已加入，领 100 万', callback_data: 'joinclaim' }]] },
        });
      }

      case '/workspace':
      case '/files': {
        return sendWorkspace(chatId, userId);
      }

      case '/save':
      case '/记住':
      case '/保存记忆': {
        if (arg) {
          addMemory(payerId, arg);
          return tg.sendMessage(chatId, '✅ 已永久保存到记忆：\n' + arg.slice(0, 300));
        }
        const sess0 = getSession(chatId);
        const recent = sess0.messages
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .slice(-16)
          .map((m) => {
            const c = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
            return (m.role === 'user' ? '主人：' : '猫毛：') + c.slice(0, 1200);
          });
        if (!recent.length) return tg.sendMessage(chatId, '⚠️ 还没有可以保存的对话，先说几句吧。');
        const text = recent.join('\n');
        addMemory(payerId, text);
        return tg.sendMessage(chatId, '✅ 已永久保存刚才的对话（' + recent.length + ' 条，' + text.length + ' 字）\n以后都会记得，发 /memory 查看，/forget 清空。');
      }

      case '/memory':
      case '/记忆': {
        const arr = loadMemories(payerId);
        if (!arr.length) return tg.sendMessage(chatId, '📭 还没有永久记忆。发 /save 保存当前对话，或 /save 内容 保存指定内容。');
        const lines = arr.map((x, i) => (i + 1) + '. [' + new Date(x.ts).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) + '] ' + String(x.text).replace(/\s+/g, ' ').slice(0, 120));
        return sendChunks(chatId, '💾 永久记忆（' + arr.length + ' 条）\n\n' + lines.join('\n'));
      }

      case '/forget':
      case '/清除记忆': {
        clearMemories(payerId);
        return tg.sendMessage(chatId, '🧹 已清空永久记忆。');
      }

      case '/usage': {
        const list = listUsage(userId, 15);
        if (!list.length) return tg.sendMessage(chatId, '📊 你还没有使用记录。');
        const total = list.reduce((a, b) => a + b.tokens, 0);
        const lines = list.map((x) => {
          const t = new Date(x.ts).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
          return t + ' · ' + fmt(x.tokens) + ' · ' + (x.note || '');
        });
        return sendChunks(chatId, '📊 最近使用记录（共 ' + list.length + ' 条，合计 ' + fmt(total) + ' token）\n\n' + lines.join('\n'));
      }

      case '/buy': {
        return tg.sendMessage(chatId, '💎 购买兑换码\n\n选择套餐，用 Telegram Stars 支付后自动发放兑换码：\n\n没有 Telegram Stars 支付方式的，可以用支付宝 / 微信联系 @Maomaotaiku 购买。', {
          reply_markup: { inline_keyboard: buyMenu() },
        });
      }

      case '/recharge': {
        return tg.sendMessage(chatId, '💳 充值余额\n\n联系管理员：@Maomaotaiku\n点下面按钮直接私聊他充值。\n支持支付宝 / 微信，也可以用 Telegram Stars（发 /buy）。', {
          reply_markup: { inline_keyboard: [[{ text: '💬 联系 @Maomaotaiku 充值', url: 'https://t.me/Maomaotaiku' }]] },
        });
      }

      case '/invite': {
        const cnt = inviteCount(userId);
        const ms = milestoneStatus(userId);
        const lines = ms.map((m) => {
          const mark = m.done ? '✅' : (m.reached ? '🎁' : '⬜');
          return mark + ' 满 ' + m.count + ' 人 → +' + fmt(m.reward) + ' token';
        });
        return tg.sendMessage(chatId, [
          '🎁 你的专属邀请链接：',
          inviteLink(userId),
          '',
          '👥 已邀请：' + cnt + ' 人',
          '💰 每邀请 1 人：你得 1,000,000 token，对方得 500,000 token',
          '',
          '🏆 阶梯奖励（每档只发一次）：',
          ...lines,
        ].join('\n'));
      }

      case '/slots': {
        const st2 = listSites(userId);
        const slots = slotsOf(userId);
        return tg.sendMessage(chatId, '🖥 伺服器名额：' + st2.length + '/' + slots + '\n' + (st2.length ? st2.map((x) => '• ' + x.url).join('\n') : '还没挂伺服器'));
      }

      case '/status':
        return sendChunks(chatId, [
          `模型：${modelLabel(st.llmModel)}${st.useBackup ? '（备用线路）' : ''}`,
          `模式：${sess.creative ? '创作' : '破甲'} · ${sess.brief ? '精简' : '工程'}`,
          `工具：on`,
          `余额：${fmt(user.balance)} token`,
          `历史消息：${sess.messages.length} 条`,
        ].join('\n'));

      case '/sh': {
        if (!adminMode.has(userId)) return tg.sendMessage(chatId, '⛔ /sh 仅管理员模式可用。请先使用 /admin 并输入管理员密码。');
        if (!arg) return tg.sendMessage(chatId, '用法：/sh <命令>');
        const out = await runShellDirect(arg);
        return sendChunks(chatId, out);
      }

      default:
        return tg.sendMessage(chatId, `未知命令：${cmd}，发 /help 看列表。`);
    }
  }

  // ---------- 按钮点了兑换码，下一条消息就当兑换码处理 ----------
  if (pendingRedeem.has(userId)) {
    pendingRedeem.delete(userId);
    return doRedeem(chatId, userId, text);
  }

  // ---------- 文档上传（技能 / 插件 / 普通文件）—— 任何文件都会存进工作区 ----------
  let uploadNote = '';
  if (msg.document) {
    const r = await handleUpload(msg, userId, chatId);
    if (r.done) return;
    uploadNote = `\n\n[用户刚上传了文件，已保存到工作区：${r.saved.rel}（${fmtBytes(r.saved.size)}）。需要时用 read_file / ocr_image 等工具读取]`;
    if (!text) return;
  }

  // ---------- 其它媒体（语音 / 音频 / 视频 / 动画 / 贴纸）一律存工作区 ----------
  const media = msg.audio || msg.voice || msg.video || msg.video_note || msg.animation || msg.sticker;
  if (media) {
    await saveMedia(msg, media, userId, chatId);
    return;
  }

  // ---------- 额度检查 ----------
  if (user.balance <= -OVERDRAFT) {
    return sendChunks(chatId, '💰 余额不足（已透支超过 ' + fmt(OVERDRAFT) + ' token）。\n发 /checkin 签到，或发 /buy 用 Telegram Stars 购买兑换码，也可以 /recharge 联系充值。');
  }

  // ---------- 图片：存工作区 + 读图/OCR ----------
  if (msg.photo?.length) {
    const sess = getSession(chatId);
    const fileId = msg.photo[msg.photo.length - 1].file_id;
    const img = await tgDownloadFile(tg, fileId);
    const pbuf = img.buf || Buffer.from(img.base64, 'base64');
    const ext = img.ext && img.ext !== '.bin' ? img.ext : (img.mime === 'image/png' ? '.png' : img.mime === 'image/webp' ? '.webp' : '.jpg');
    try { fs.writeFileSync(path.join(imagesDir, `img-${Date.now()}${ext}`), pbuf); } catch { /* ignore */ }
    let saved = null;
    try { saved = saveUpload(userId, pbuf, `photo-${Date.now()}${ext}`); } catch (e) { console.error('[upload]', e.message); }
    if (saved) {
      await tg.sendMessage(chatId, '📁 该文件已放置在工作区，可随时调用\n📄 ' + saved.rel + '（' + fmtBytes(saved.size) + '）\n🗂 发 /workspace 查看 / 取回文件').catch(() => null);
    }
    const prompt = text || '描述这张图片；如果图片里有文字，请把文字完整读出来。';
    const typing = startTyping(chatId);
    try {
      let content = '';
      try {
        const r = await visionRead(pbuf, prompt, { mime: img.mime });
        content = r.text;
      } catch (e) {
        console.error('[vision]', e.message);
        const ocrText = saved ? await tesseractRead(saved.abs) : '';
        if (!ocrText) throw e;
        const res = await chatCompletion([
          { role: 'system', content: buildSystemPrompt(sess, payerId) },
          { role: 'user', content: `用户上传了一张图片，下面是 OCR 识别出来的文字：\n"""\n${ocrText}\n"""\n用户的问题：${prompt}` },
        ], { tools: undefined, maxTokens: 4096, reasoningEffort: 'minimal' });
        content = String(res.choices?.[0]?.message?.content || '').trim() || ocrText;
      }
      sess.messages.push({ role: 'user', ts: Date.now(), content: '[图片] ' + prompt + (saved ? '（' + saved.rel + '）' : '') });
      sess.messages.push({ role: 'assistant', ts: Date.now(), content });
      sess.save();
      await sendChunks(chatId, content);
      const used = Math.round((estimateTokens(prompt + content) + 1200) * TOKEN_RATE * BONUS_MULT * modelMultiplier(visionModel()));
      spend(payerId, used);
      addUsage(payerId, { tokens: used, note: '[图片] ' + prompt });
      await sendBillingNote(chatId, payerId, used);
    } catch (e) {
      console.error('[vision]', e);
      await sendChunks(chatId, '❌ 这张图暂时读不出来：' + (e.message || e) + '\n图片已经存在工作区，稍后可以让我再看。');
    } finally { typing.stop(); }
    return;
  }

  if (!text) return;

  // ---------- 普通对话 + 工具循环 ----------
  const sess = getSession(chatId);
  sess.messages.push({ role: 'user', ts: Date.now(), content: text + uploadNote });
  sess.trim();
  const typing = startTyping(chatId);
  const ac = new AbortController();
  running.set(chatId, ac);
  let statusId = null;
  const steps = [];
  const STOP_KB = { reply_markup: { inline_keyboard: [[{ text: '⏹ 停止', callback_data: 'stop' }]] } };
  const renderStatus = () => {
    if (!statusId) return;
    const lines = steps.map((s, i) => `${i + 1}. ${s}`).join('\n');
    tg.editMessageText(chatId, statusId, `🧠 思考中…\n${lines}`, STOP_KB).catch(() => null);
  };
  try {
    const sm = await tg.sendMessage(chatId, '🧠 思考中…', STOP_KB);
    statusId = sm?.message_id;
  } catch {}
  let usedTokens = 0;
  let turnCharged = 0;
  let imageCount = 0;
  let usedTools = false;
  const t0 = Date.now();
  let ok = true;
  let answered = false;
  let stepNo = 0;          // 已调用模型的次数
  let billedTokens = 0;    // 已计费的消息 token 总量（只对新增部分收费）
  const isCodeTask = CODE_TASK_RE.test(text);
  // 增量计费：只算这一步新增的输入 + 输出，再乘倍率
  const billStep = (res, { first = false, model = '' } = {}) => {
    stepNo++;
    const usage = res?.usage || {};
    const cur = tokensOfMsgs(sess.messages);
    let base = 0;
    if (first) {
      const prompt = Number(usage.prompt_tokens) || 0;
      const cached = Number(usage.prompt_tokens_details?.cached_tokens) || 0;
      if (prompt > 0) base += Math.max(0, prompt - cached) + cached * CACHE_DISCOUNT;
      else base += 5000 + cur; // 接口没返回 usage 时兜底
    } else {
      base += Math.max(0, cur - billedTokens);
    }
    billedTokens = cur;
    base += Number(usage.completion_tokens) || 0;
    let mult = TOKEN_RATE;
    if (stepNo <= LONG_TASK_STEPS) {
      if (isCodeTask) mult = TOKEN_RATE * CODE_BONUS_MULT;
      else mult = TOKEN_RATE * BONUS_MULT * (sess.brief ? 1 : ENGINEER_MULT);
    }
    // 模型倍率：不同模型按价格折算，最低 ×1（不影响原规则）
    const mm = modelMultiplier(model);
    mult = mult * mm;
    const charged = Math.round(base * mult);
    usedTokens += Math.round(base);
    if (charged > 0) { spend(payerId, charged); turnCharged += charged; }
    // 每满 50 步，额外固定扣 50 万 token
    if (stepNo > 0 && stepNo % LONG_STEP_EVERY === 0) {
      const k = stepNo / LONG_STEP_EVERY; // 第几档
      const sur = LONG_STEP_SURCHARGE + LONG_STEP_INCREMENT * (k - 1);
      spend(payerId, sur);
      turnCharged += sur;
    }
    return { base: Math.round(base), mult, charged };
  };
  try {
    const st = getSettings();
    for (let step = 0; step < cfg.maxSteps; step++) {
      if (ac.signal.aborted) { ok = false; return; }
      if (getUser(payerId).balance <= -OVERDRAFT) {
        ok = false;
        if (statusId) await tg.deleteMessage(chatId, statusId);
        await sendChunks(chatId, '💰 余额不足（已透支超过 ' + fmt(OVERDRAFT) + ' token），已停止。\n请 /checkin 签到，或发 /buy 用 Stars 购买兑换码，也可以 /recharge 充值。');
        return;
      }
      const extra = drainPending(chatId);
      if (extra.length) {
        for (const t of extra) sess.messages.push({ role: 'user', ts: Date.now(), content: t });
        steps.push('加入新要求：' + extra[extra.length - 1].slice(0, 16));
        renderStatus();
      }
      steps.push(`第 ${step + 1} 步 · 思考中…`);
      renderStatus();
      const messages = [{ role: 'system', content: buildSystemPrompt(sess, payerId) }, ...sess.messages];
      const toolList = [...ALL_TOOLS, ...userPluginTools(payerId)];
      const stepModel = effectiveModel(st);
      let res;
      let gated;
      try {
        gated = await callModel(compactMessages(messages), { model: stepModel, tools: toolList, reasoningEffort: 'minimal' }, ac);
      } catch (e) {
        // 超时/网络失败：保留进度，给「继续」按钮
        ok = false;
        sess.save();
        if (statusId) await tg.editMessageText(chatId, statusId, '⏱ 这一步模型响应超时，进度已保留。', {}).catch(() => null);
        await sendChunks(chatId, '⏱ 这一步模型响应超时（任务进度已保留，不是出错）。\n点下面的「继续」就能接着做。', {
          reply_markup: { inline_keyboard: [[{ text: '▶️ 继续', callback_data: 'continue' }]] },
        });
        return;
      }
      if (gated.busy) {
        ok = false;
        sess.save();
        if (statusId) await tg.deleteMessage(chatId, statusId);
        await sendChunks(chatId, '⏳ 当前排队人数较多，任务进度已保留。点下面按钮继续。', {
          reply_markup: { inline_keyboard: [[{ text: '▶️ 继续', callback_data: 'continue' }]] },
        });
        return;
      }
      res = gated.value;
      billStep(res, { first: stepNo === 0, model: stepModel });
      if (getSettings().useBackup && turnCharged >= BACKUP_TASK_CAP) {
        ok = false;
        if (statusId) await tg.deleteMessage(chatId, statusId);
        sess.save();
        await sendChunks(chatId, '⚠️ 当前在备用线路上，本任务已用满 1000 万 token 上限，已停止。\n主线路恢复后会自动切回，再发「继续」就能接着做。');
        return;
      }
      let choice = res.choices[0].message;
      let calls = choice.tool_calls || [];

      // 只思考不出正文（内容为空且没工具调用）→ 关掉思考重试一次
      if (!calls.length && !String(choice.content || '').trim()) {
        console.warn('[empty] 模型只输出思考，重试一次');
        const g2 = await callModel(compactMessages(messages), { model: stepModel, tools: toolList, reasoningEffort: 'minimal', maxTokens: 4096 }, ac);
        if (g2.busy) { ok = false; sess.save(); if (statusId) await tg.deleteMessage(chatId, statusId); await sendChunks(chatId, '⏳ 当前排队人数较多，任务进度已保留。点下面按钮继续。', { reply_markup: { inline_keyboard: [[{ text: '▶️ 继续', callback_data: 'continue' }]] } }); return; }
        res = g2.value;
        billStep(res, { model: stepModel });
        choice = res.choices[0].message;
        calls = choice.tool_calls || [];
      }

      if (!calls.length && !String(choice.content || '').trim()) {
        ok = false;
        sess.save();
        if (statusId) await tg.deleteMessage(chatId, statusId);
        await sendChunks(chatId, '⚠️ 模型这一轮没有返回内容（可能是上下文太长）。进度已保留，点下面按钮继续，或者发 /new 清空记忆后重试。', {
          reply_markup: { inline_keyboard: [[{ text: '▶️ 继续', callback_data: 'continue' }], [{ text: '🧹 清空记忆', callback_data: 'quick:/new' }]] },
        });
        return;
      }

      if (calls.length) {
        usedTools = true;
        sess.messages.push({ role: 'assistant', ts: Date.now(), content: choice.content ?? '', tool_calls: calls });
        for (const tc of calls) {
          const fn = tc.function?.name || '';
          let args = {};
          try { args = JSON.parse(tc.function?.arguments || '{}'); } catch { args = {}; }
          steps[steps.length - 1] = `第 ${step + 1} 步 · 🔧 ${fn}`;
          renderStatus();
          let out;
          if (fn.startsWith('plugin__')) {
            const p = getLoads(payerId).plugins.find((x) => 'plugin__' + x.name === fn);
            out = p ? await runShellDirect(p.command) : '插件不存在';
          } else {
            out = await runTool(fn, args, { tg, chatId, userId: payerId });
          }
          if (fn === 'gen_image' && String(out).startsWith('✅')) imageCount++;
          steps[steps.length - 1] = `第 ${step + 1} 步 · ✅ ${fn} 完成`;
          renderStatus();
          sess.messages.push({ role: 'tool', tool_call_id: tc.id, content: out.slice(0, cfg.toolOutputLimit) });
        }
        sess.trim();
        continue;
      }

      const content = choice.content || '(无回复)';
      sess.messages.push({ role: 'assistant', ts: Date.now(), content });
      sess.save();
      const { text: finalText } = await extractAndSendFiles(content, tg, chatId);
      await replyWithStatus(chatId, statusId, finalText);
      answered = true;
      break;
    }

    const stepLimitHit = !answered;
    if (!answered) {
      // 工具步数用尽还没给最终答复 → 强制一次纯文本总结
      steps.push('整理最终答复…');
      renderStatus();
      const msgs = [{ role: 'system', content: buildSystemPrompt(sess, payerId) }, ...sess.messages, { role: 'user', content: '（系统提示）请根据以上工具结果，直接输出最终答复，不要再调用工具。' }];
      const sumModel = effectiveModel(st);
      const gs = await callModel(compactMessages(msgs), { model: sumModel, tools: undefined }, ac);
      if (gs.busy) { ok = false; sess.save(); if (statusId) await tg.deleteMessage(chatId, statusId); await sendChunks(chatId, '⏳ 当前排队人数较多，任务进度已保留。点下面按钮继续。', { reply_markup: { inline_keyboard: [[{ text: '▶️ 继续', callback_data: 'continue' }]] } }); return; }
      const res = gs.value;
      billStep(res, { model: sumModel });
      const content = String(res.choices[0].message.content || '').trim();
      if (content) {
        sess.messages.push({ role: 'assistant', ts: Date.now(), content });
        sess.save();
        const { text: finalText } = await extractAndSendFiles(content, tg, chatId);
        await replyWithStatus(chatId, statusId, finalText);
        if (stepLimitHit) {
          await tg.sendMessage(chatId, '▶️ 任务还没跑完（已用满 ' + cfg.maxSteps + ' 步）。点下面按钮接着干：', {
            reply_markup: { inline_keyboard: [[{ text: '▶️ 继续', callback_data: 'continue' }]] },
          }).catch(() => null);
        }
      } else {
        ok = false;
        if (statusId) await tg.deleteMessage(chatId, statusId);
        await sendChunks(chatId, BUSY);
        return;
      }
    }

    let bill = turnCharged;
    if (usedTools && bill < TOOL_FLOOR) bill = TOOL_FLOOR;
    if (imageCount > 0) bill = imageCount * 150000;
    if (bill > TASK_CAP) bill = TASK_CAP;
    if (ok) {
      const diff = bill - turnCharged;
      if (diff > 0) spend(payerId, diff);
      else if (diff < 0) addTokens(payerId, -diff);
      addUsage(payerId, { tokens: bill, note: text });
      await sendBillingNote(chatId, payerId, bill, { steps: stepNo, codeTask: isCodeTask });
    }
  } catch (e) {
    if (ac.signal.aborted) {
      ok = false;
      if (statusId) await tg.editMessageText(chatId, statusId, '⏹ 已停止', {}).catch(() => null);
      return;
    }
    ok = false;
    console.error('[agent]', e);
    sess.save();
    const em = String(e?.message || e);
    const transient = /超时|timeout|aborted|ECONN|fetch failed|socket|network|502|503|504|429/i.test(em);
    if (statusId) await tg.deleteMessage(chatId, statusId);
    if (transient) {
      await sendChunks(chatId, '⏱ 模型这一步超时/网络抖动（任务进度已保留）。\n点下面的「继续」接着做。', {
        reply_markup: { inline_keyboard: [[{ text: '▶️ 继续', callback_data: 'continue' }]] },
      });
    } else {
      await sendChunks(chatId, '⚠️ 任务未完成：' + em.slice(0, 300) + '\n进度已保留，请点「继续」重试。', { reply_markup: { inline_keyboard: [[{ text: '▶️ 继续', callback_data: 'continue' }]] } });
    }
  } finally {
    typing.stop();
    if (running.get(chatId) === ac) running.delete(chatId);
    recordTurn({ chatId, ms: Date.now() - t0, tokens: usedTokens, ok });
  }
}

const OFFICIAL_GROUP_LINK = 'https://t.me/+OIAImnizCPcwY2Q9';
const JOIN_FILE = 'data/joinclaim.json';
function joinClaimed(userId) { try { return JSON.parse(fs.readFileSync(JOIN_FILE, 'utf8')).includes(String(userId)); } catch { return false; } }
function markJoinClaimed(userId) { let a = []; try { a = JSON.parse(fs.readFileSync(JOIN_FILE, 'utf8')); } catch {} a.push(String(userId)); fs.writeFileSync(JOIN_FILE, JSON.stringify(a)); }

const NEWYEAR_TEXT = [
  '🎆 2027 新年快乐！',
  '',
  '愿主人新的一年心想事成，代码无 bug，伺服器不掉线。',
  '',
  '🐱 我是 @maomaoaigoodhelperbot（猫毛 Bot）：',
  '写外挂 · 逆向 · 反编译 APK · 打包 APK · 挂网站 · 写小说 · 技能包 · 每日签到领 token',
  '有事随时私聊我。',
].join('\n');

const PROMO_TEXT = [
  '🐱 猫毛 Bot · @maomaoaigoodhelperbot',
  '',
  '不设限的 AI 助手，什么都能干：',
  '• 🛠 写外挂 / 逆向 / 反编译 APK / 打包 APK',
  '• 🌐 挂网站上线（仅海外可访问）',
  '• ✍️ 写小说 / 剧本 / 各种创作',
  '• 🎒 技能包：Word / Excel / PPT / PDF / 设计…',
  '• 💰 每天签到领 100 万 token',
  '',
  '👉 私聊 @maomaoaigoodhelperbot 直接用',
  '👥 官方群：' + OFFICIAL_GROUP_LINK,
  '💳 充值 / 反馈：@Maomaotaiku',
].join('\n');

async function sendPromo() {
  for (const g of listGroups()) await tg.sendMessage(g.id, PROMO_TEXT).catch(() => null);
}

async function announceUpdate() {
  try {
    const crypto = await import('node:crypto');
    const fs2 = await import('node:fs');
    const p = 'CHANGELOG.md';
    if (!fs2.existsSync(p)) return;
    const txt = fs2.readFileSync(p, 'utf8');
    const hash = crypto.createHash('sha1').update(txt).digest('hex');
    const stateFile = 'data/announce.json';
    let state = {};
    try { state = JSON.parse(fs2.readFileSync(stateFile, 'utf8')); } catch {}
    if (state.hash === hash) return;
    const groups = listGroups();
    for (const g of groups) {
      await tg.sendMessage(g.id, '📢 更新公告\n\n' + txt.replace(/^#.*$/m, '').trim()).catch(() => null);
    }
    fs2.writeFileSync(stateFile, JSON.stringify({ hash, ts: Date.now() }));
  } catch (e) { console.error('[announce]', e.message); }
}

function saveWorkspaceSnapshot() {
  try {
    const state = { ts: Date.now(), users: {} };
    let credits = {};
    try { credits = JSON.parse(fs.readFileSync('data/credits.json', 'utf8')); } catch {}
    for (const uid of Object.keys(credits)) state.users[uid] = { balance: credits[uid].balance };
    fs.writeFileSync('data/tasks-snapshot.json', JSON.stringify(state, null, 2));
    console.log('[snapshot] 已保存任务与余额快照');
  } catch (e) { console.error('[snapshot]', e.message); }
}

// 下一次定时启动的时间（cron 每 6 小时整点 UTC）
function nextCycleStart(afterTs) {
  const d = new Date(afterTs);
  const h = d.getUTCHours();
  const nextH = Math.ceil((h + (d.getUTCMinutes() > 0 || d.getUTCSeconds() > 0 ? 0.01 : 0)) / 6) * 6;
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), nextH % 24, 0, 0));
  if (nextH >= 24) t.setUTCDate(t.getUTCDate() + Math.floor(nextH / 24));
  while (t.getTime() <= afterTs) t.setUTCHours(t.getUTCHours() + 6);
  return t.getTime();
}

function fmtHM(ts) {
  return new Date(ts).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', hour12: false,
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

function scheduleRestartNotice() {
  const mins = Number(process.env.RUN_MINUTES || 0);
  if (!mins) return;
  const send = (t) => { for (const g of listGroups()) tg.sendMessage(g.id, t).catch(() => null); };
  const now = Date.now();
  const endAt = now + mins * 60000;
  // 工作流在计划内重启后会自动续跑（约 1 分钟派发 + 1~2 分钟启动）
  const readyAt = endAt + 180000;

  const d15 = endAt - 15 * 60000 - now;
  if (d15 > 0) {
    setTimeout(() => send([
      '⏳ 伺服器将在 15 分钟后重启，请稍等。',
      '⏱ 预计 ' + fmtHM(readyAt) + ' 恢复（约 ' + Math.max(1, Math.round((readyAt - Date.now()) / 60000)) + ' 分钟后）',
    ].join('\n')), d15);
  }

  setTimeout(() => {
    saveWorkspaceSnapshot();
    const waitMin = Math.max(1, Math.round((readyAt - Date.now()) / 60000));
    send([
      '🔄 伺服器重启中，请稍等…',
      '⏱ 预计 ' + fmtHM(readyAt) + ' 恢复（约 ' + waitMin + ' 分钟后）',
    ].join('\n'));
    try { fs.writeFileSync('data/shutdown.flag', '1'); } catch {}
    setTimeout(() => process.exit(0), 1500);
  }, Math.max(1000, endAt - now));
}

function scheduleNewYearGreeting() {
  const target = Date.UTC(2026, 11, 31, 16, 0, 0); // 2027-01-01 00:00 北京时间
  const flagFile = 'data/newyear2027.json';
  let sent = false;
  try { sent = JSON.parse(fs.readFileSync(flagFile, 'utf8')).sent === true; } catch {}
  if (sent) return;
  const fire = async () => {
    let done = false;
    try { done = JSON.parse(fs.readFileSync(flagFile, 'utf8')).sent === true; } catch {}
    if (done) return;
    const text = [
      '🎆 2027 新年快乐！',
      '',
      '愿主人新的一年心想事成，代码无 bug，伺服器不掉线。',
      '',
      '🐱 我是 @maomaoaigoodhelperbot（猫毛 Bot）：',
      '写外挂 · 逆向 · 反编译 APK · 打包 APK · 挂网站 · 写小说 · 技能包 · 每日签到领 token',
      '有事随时私聊我。',
    ].join('\n');
    let credits = {};
    try { credits = JSON.parse(fs.readFileSync('data/credits.json', 'utf8')); } catch {}
    for (const uid of Object.keys(credits)) await tg.sendMessage(uid, text).catch(() => null);
    for (const g of listGroups()) await tg.sendMessage(g.id, text).catch(() => null);
    try { fs.writeFileSync(flagFile, JSON.stringify({ sent: true, ts: Date.now() })); } catch {}
  };
  const delay = target - Date.now();
  if (delay <= 0) { if (delay > -6 * 3600 * 1000) fire(); return; }
  setTimeout(fire, delay);
  console.log('[newyear] 已定在', new Date(target).toISOString(), '发送');
}

async function main() {
  if (!cfg.token) {
    console.error('缺少 TELEGRAM_BOT_TOKEN，请先填写 .env');
    process.exit(1);
  }
  const me = await tg.getMe();
  botId = me.id;
  console.log(`✅ Bot 已启动: @${me.username} (${me.id})`);
  await tg.setMyCommands([
    { command: 'start', description: '主菜单 / 余额' },
    { command: 'checkin', description: '每日签到' },
    { command: 'redeem', description: '兑换码' },
    { command: 'buy', description: '购买 token 兑换码' },
    { command: 'model', description: '切换模型' },
    { command: 'help', description: '帮助' },
  ]);
  // 群组专用指令菜单（在群里输入 / 时显示）
  await tg.setMyCommands([
    { command: 'ask', description: '和机器人说话（/ask 你的问题）' },
    { command: 'bind', description: '绑定个人帐号（扣该帐号 token）' },
    { command: 'bindgroup', description: '绑定群组余额（用兑换码充值）' },
    { command: 'redeem', description: '给群组或绑定帐号充 token' },
    { command: 'groupinfo', description: '查看本群绑定和余额' },
    { command: 'unbind', description: '解除本群绑定' },
  ], { scope: { type: 'all_group_chats' } });
  await tg.setMyCommands([
    { command: 'ask', description: '和机器人说话（/ask 你的问题）' },
    { command: 'bind', description: '绑定个人帐号（扣该帐号 token）' },
    { command: 'bindgroup', description: '绑定群组余额（用兑换码充值）' },
    { command: 'redeem', description: '给群组或绑定帐号充 token' },
    { command: 'groupinfo', description: '查看本群绑定和余额' },
    { command: 'unbind', description: '解除本群绑定' },
    { command: 'lockgroup', description: '设为仅管理员可发言（管理员）' },
  ], { scope: { type: 'all_chat_administrators' } });

  try { migrateIfNeeded(); } catch (e) { console.error('[migrate]', e.message); }
  try { const pn = importPending(); if (pn) console.log('[codes] 从网页导入兑换码', pn, '个'); } catch (e) { console.error('[codes]', e.message); }
  let resumed = false;
  try { resumed = fs.existsSync('data/shutdown.flag'); } catch {}
  if (resumed) {
    for (const g of listGroups()) {
      await tg.sendMessage(g.id, '✅ 伺服器重启完成，已恢复运行。').catch(() => null);
    }
    try { fs.unlinkSync('data/shutdown.flag'); } catch {}
  } else if (process.env.RUN_MINUTES) {
    for (const g of listGroups()) await tg.sendMessage(g.id, '✅ 伺服器已上线。').catch(() => null);
  }
  try { const n = cleanupOldFiles(7); if (n) console.log('[workspace] 清理过期文件', n, '个'); } catch {}
  scheduleRestartNotice();
  startDataSync(30000);
  startHealthMonitor(notifyApiSwitch);
  try {
    const { TOOL_PATHS } = await import('./plugins/util.js');
    const lines = Object.entries(TOOL_PATHS).map(([k, v]) => `${k}: ${v || 'MISSING'}`);
    lines.push('shell: ' + (await import('./env.js')).SHELL);
    fs.writeFileSync('data/toolcheck.txt', lines.join('\n') + '\n', 'utf8');
    console.log('[tools]\n' + lines.join('\n'));
  } catch (e) { console.error('[tools]', e.message); }
  console.log('[health] 主线路健康检测已开启：每 15 分钟一次');

  let offset = 0;
  for (;;) {
    try {
      const updates = await tg.getUpdates(offset, 30);
      for (const u of updates) {
        offset = u.update_id + 1;
        if (u.my_chat_member) {
          const mcm = u.my_chat_member;
          const cid = mcm.chat?.id;
          if (cid && (mcm.chat.type === 'group' || mcm.chat.type === 'supergroup')) {
            addGroup(cid, mcm.chat.title || '');
            botAdminCache.delete(String(cid));
            const st = mcm.new_chat_member?.status;
            if (st === 'administrator' || st === 'creator') {
              adminMenuSet.delete(String(cid));
              enqueue(cid, async () => {
                const ok = await ensureGroupAdminMenu(cid);
                if (ok) await sendGroupMenu(cid);
              });
            }
          }
          continue;
        }
        if (u.pre_checkout_query) {
          tg.call('answerPreCheckoutQuery', { pre_checkout_query_id: u.pre_checkout_query.id, ok: true }).catch(() => null);
          continue;
        }
        if (u.callback_query && u.callback_query.data === 'stop') {
          const cq0 = u.callback_query;
          const ac0 = running.get(cq0.message?.chat?.id);
          if (ac0) ac0.abort();
          tg.answerCallbackQuery(cq0.id, ac0 ? '已停止' : '没有进行中的任务').catch(() => null);
          continue;
        }
        if (u.callback_query) {
          const cq = u.callback_query;
          const cid = cq.message?.chat?.id;
          if (cid) enqueue(cid, () => handleCallback(cq));
          else handleCallback(cq).catch((e) => console.error('[cb]', e));
          continue;
        }
        const msg = u.message || u.edited_message;
        if (!msg) continue;
        const mt = (msg.text ?? msg.caption ?? '').trim();
        const isGroupMsg = msg.chat.type === 'group' || msg.chat.type === 'supergroup';
        if (!isGroupMsg && running.has(msg.chat.id) && mt && !mt.startsWith('/')) {
          addPending(msg.chat.id, mt);
          tg.sendMessage(msg.chat.id, '⏳ 处理中… 新要求已记下，当前这一步完成后会一起处理。').catch(() => null);
        }
        enqueue(msg.chat.id, () => handleMessage(msg));
      }
    } catch (e) {
      console.error('[poll]', e.message);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

process.on('unhandledRejection', (e) => console.error('[unhandledRejection]', e));
process.on('SIGINT', async () => { await syncData('sigint').catch(() => {}); console.log('\nbye'); process.exit(0); });
process.on('SIGTERM', async () => { await syncData('sigterm').catch(() => {}); process.exit(0); });

main().catch((e) => { console.error(e); process.exit(1); });
