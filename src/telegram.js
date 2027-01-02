// 纯 fetch 实现的 Telegram Bot API 客户端，零依赖
import { cfg } from './config.js';
import fs from 'node:fs/promises';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Telegram {
  constructor(token, base = cfg.apiBase) {
    this.token = token;
    this.base = base;
  }

  async call(method, params = {}, { timeoutMs = 60000, retries = 0 } = {}) {
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await fetch(`${this.base}/bot${this.token}/${method}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(params),
          signal: ctrl.signal,
        });
        const data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
        if (!data.ok) {
          const err = new Error(`telegram ${method}: ${data.error_code || res.status} ${data.description || ''}`);
          err.tg = data;
          // 429 限流：按 retry_after 等待后重试
          if (data.error_code === 429 && attempt < retries) {
            const wait = (data.parameters?.retry_after || 2) * 1000;
            await sleep(wait);
            continue;
          }
          throw err;
        }
        return data.result;
      } catch (e) {
        lastErr = e;
        if (attempt < retries) { await sleep(1000 * (attempt + 1)); continue; }
        throw lastErr;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr;
  }

  getUpdates(offset, timeout = 30) {
    return this.call(
      'getUpdates',
      { offset, timeout, allowed_updates: ['message', 'edited_message', 'callback_query', 'pre_checkout_query', 'my_chat_member'] },
      { timeoutMs: (timeout + 20) * 1000, retries: 1 },
    );
  }

  sendMessage(chatId, text, extra = {}) {
    return this.call('sendMessage', {
      chat_id: chatId,
      text: text || '(空)',
      disable_web_page_preview: true,
      ...extra,
    }, { retries: 2 });
  }

  editMessageText(chatId, messageId, text, extra = {}) {
    return this.call('editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text,
      disable_web_page_preview: true,
      ...extra,
    }).catch(() => null);
  }

  sendChatAction(chatId, action = 'typing') {
    return this.call('sendChatAction', { chat_id: chatId, action }).catch(() => null);
  }

  async uploadFile(method, field, chatId, filePath, caption = '') {
    const buf = await fs.readFile(filePath);
    const form = new FormData();
    form.append('chat_id', String(chatId));
    if (caption) form.append('caption', caption.slice(0, 1024));
    form.append(field, new Blob([buf]), path.basename(filePath));
    const url = `${this.base}/bot${this.token}/${method}`;
    const res = await fetch(url, { method: 'POST', body: form });
    const j = await res.json().catch(() => ({ ok: false, description: 'bad json' }));
    if (!j.ok) throw new Error(method + ': ' + (j.description || res.status));
    return j.result;
  }

  sendDocument(chatId, filePath, caption = '') {
    return this.uploadFile('sendDocument', 'document', chatId, filePath, caption);
  }

  sendPhoto(chatId, filePath, caption = '') {
    return this.uploadFile('sendPhoto', 'photo', chatId, filePath, caption);
  }

  setChatPermissions(chatId, permissions) {
    return this.call('setChatPermissions', { chat_id: chatId, permissions, use_independent_chat_permissions: false });
  }

  editMessageReplyMarkup(chatId, messageId, replyMarkup) {
    return this.call('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: replyMarkup }).catch(() => null);
  }

  deleteMessage(chatId, messageId) {
    return this.call('deleteMessage', { chat_id: chatId, message_id: messageId }).catch(() => null);
  }

  answerCallbackQuery(id, text = '') {
    return this.call('answerCallbackQuery', { callback_query_id: id, text }).catch(() => null);
  }

  getMe() { return this.call('getMe'); }

  getChatMember(chatId, userId) {
    return this.call('getChatMember', { chat_id: chatId, user_id: userId });
  }

  getChatMemberCount(chatId) {
    return this.call('getChatMemberCount', { chat_id: chatId });
  }

  getChatAdministrators(chatId) {
    return this.call('getChatAdministrators', { chat_id: chatId });
  }

  setMyCommands(commands, extra = {}) {
    return this.call('setMyCommands', { commands, ...extra }).catch(() => null);
  }

  deleteMyCommands(extra = {}) {
    return this.call('deleteMyCommands', extra).catch(() => null);
  }
}

// 按 Telegram 4096 字符上限切分，尽量在换行处断开
export function chunkText(text, limit = 4000) {
  const out = [];
  let rest = String(text ?? '');
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut < limit * 0.5) cut = limit;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  if (rest.length) out.push(rest);
  return out.length ? out : ['(空)'];
}
