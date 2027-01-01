// OpenAI 兼容 /chat/completions 客户端（配置来自 settings，可网页热切换）
import { cfg } from './config.js';
import { getSettings } from './settings.js';

export async function chatCompletion(messages, {
  model,
  tools,
  temperature,
  maxTokens,
  reasoningEffort,
  signal,
  timeoutMs = 90000,
} = {}) {
  const st = getSettings();
  const base = String(st.llmBase || cfg.llmBase).replace(/\/+$/, '');
  const key = st.useBackup ? (cfg.llmBackupKey || st.llmKey || cfg.llmKey) : (st.llmKey || cfg.llmKey);
  const mdl = model || (st.llmModel || (st.useBackup ? cfg.llmBackupModel : cfg.llmModel));
  const body = {
    model: mdl,
    messages,
    temperature: temperature ?? cfg.temperature,
    max_tokens: maxTokens ?? cfg.maxTokens,
  };
  const re = reasoningEffort === undefined ? cfg.reasoningEffort : reasoningEffort;
  if (re) body.reasoning_effort = re;
  if (tools?.length) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  if (signal) { if (signal.aborted) ctrl.abort(); else signal.addEventListener('abort', () => ctrl.abort(), { once: true }); }
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = null; }
    if (!res.ok || !data) {
      const msg = data?.error?.message || text.slice(0, 500) || `HTTP ${res.status}`;
      if ((res.status === 401 || res.status === 403 || res.status === 429) && cfg.llmBackupKey && key !== cfg.llmBackupKey) {
        const backup = await fetch(`${base}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.llmBackupKey}` }, body: JSON.stringify(body), signal: ctrl.signal });
        const bt = await backup.text();
        let bd; try { bd = JSON.parse(bt); } catch { bd = null; }
        if (backup.ok && bd?.choices?.[0]?.message) return bd;
      }
      throw new Error(`LLM 接口错误 ${res.status}: ${msg}`);
    }
    if (!data.choices?.[0]?.message) {
      throw new Error(`LLM 返回格式异常: ${text.slice(0, 500)}`);
    }
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// 测试一组配置是否可用（不依赖已保存的设置）
export async function testLlm({ base, key, model }) {
  const b = String(base || '').replace(/\/+$/, '');
  if (!b) throw new Error('缺少 base URL');
  const t0 = Date.now();
  const res = await fetch(`${b}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key || ''}` },
    body: JSON.stringify({
      model: model || 'gpt-4o-mini',
      messages: [{ role: 'user', content: '回复：ok' }],
      max_tokens: 16,
    }),
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* ignore */ }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${data?.error?.message || text.slice(0, 200)}`);
  return { ok: true, ms: Date.now() - t0, reply: data?.choices?.[0]?.message?.content?.slice(0, 100) || '' };
}

// 拉取可用模型列表（给 /model 菜单用）
let modelCache = { ts: 0, list: [] };
export async function listModels() {
  const st = getSettings();
  if (Date.now() - modelCache.ts < 600000 && modelCache.list.length) return modelCache.list;
  const base = String(st.llmBase || cfg.llmBase).replace(/\/+$/, '');
  const key = st.llmKey || cfg.llmKey;
  try {
    const res = await fetch(base + '/models', { headers: { authorization: 'Bearer ' + key } });
    const j = await res.json();
    const list = (j.data || []).map((m) => m.id).filter(Boolean);
    if (list.length) modelCache = { ts: Date.now(), list };
    return list;
  } catch { return modelCache.list || []; }
}
