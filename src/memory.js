// 会话存储：每个 chat 一个 JSON 文件
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';

const dir = path.join(cfg.dataDir, 'sessions');
if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

export class Session {
  constructor(chatId) {
    this.chatId = chatId;
    this.file = path.join(dir, `${chatId}.json`);
    this.messages = [];
    this.model = cfg.llmModel;
    this.toolsOn = true;
    this.creative = false;
    this.brief = true;
    this.systemOverride = null;
    this.load();
  }

  load() {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.messages = Array.isArray(j.messages) ? j.messages : [];
      this.model = j.model || cfg.llmModel;
      this.toolsOn = true;
      this.creative = j.creative === true;
      this.brief = j.brief !== false;
      this.systemOverride = j.systemOverride || null;
    } catch { /* 新会话 */ }
  }

  save() {
    const data = JSON.stringify({
      model: this.model,
      toolsOn: this.toolsOn,
      creative: this.creative,
      brief: this.brief,
      systemOverride: this.systemOverride,
      messages: this.messages,
    });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, data, 'utf8');
    fs.renameSync(tmp, this.file);
  }

  reset() {
    this.messages = [];
    this.save();
  }

  // 只从 user 消息处裁剪，保证 tool_call / tool 结果配对不被打断
  trim() {
    const max = cfg.maxHistory;
    while (this.messages.length > max) {
      const idx = this.messages.findIndex((m) => m.role === 'user');
      if (idx < 0) break;
      if (idx === 0) {
        const next = this.messages.findIndex((m, i) => i > 0 && m.role === 'user');
        if (next < 0) break;
        this.messages.splice(0, next);
      } else {
        this.messages.splice(0, idx);
      }
    }
  }
}
