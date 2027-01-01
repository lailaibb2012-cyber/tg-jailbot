// OpenAI 兼容 /chat/completions 客户端（配置来自 settings，可网页热切换）
import { cfg } from './config.js';
import { getSettings } from './settings.js';

function chooseModel(st, requested) {
  let mdl = requested || st.llmModel || (st.useBackup ? cfg.llmBackupModel : cfg.llmModel);
  // 当前接口没有 claude-sonnet-5-6，备用 key 统一使用接口已有的主模型名。
  if (st.useBackup && /claude|sonnet/i.test(String(mdl))) mdl = cfg.llmModel;
  return mdl;
}

async function requestCompletion(url, key, body, signal) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    signal,
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = null; }
  return { res, text, data };
}

// 单次请求：独立 AbortController，超时可重试
async function attemptCompletion({ url, key, body, timeoutMs, userSignal }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timeout')), timeoutMs);
  const onUserAbort = () => ctrl.abort(new Error('user-abort'));
  if (userSignal) {
    if (userSignal.aborted) ctrl.abort(new Error('user-abort'));
    else userSignal.addEventListener('abort', onUserAbort, { once: true });
  }
  try {
    const r = await requestCompletion(url, key, body, ctrl.signal);
    return { ...r, timedOut: false };
  } catch (e) {
    return { res: null, text: '', data: null, error: e, timedOut: ctrl.signal.aborted && !userSignal?.aborted };
  } finally {
    clearTimeout(timer);
    if (userSignal) userSignal.removeEventListener('abort', onUserAbort);
  }
}

export async function chatCompletion(messages, {
  model,
  tools,
  temperature,
  maxTokens,
  reasoningEffort,
  signal,
  timeoutMs = 180000,
} = {}) {
  const st = getSettings();
  const base = String(st.llmBase || cfg.llmBase).replace(/\/+$/, '');
  const url = `${base}/chat/completions`;
  const key = st.useBackup ? (cfg.llmBackupKey || st.llmKey || cfg.llmKey) : (st.llmKey || cfg.llmKey);
  const mdl = chooseModel(st, model);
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

  // 最多尝试 3 次：超时 / 网络抖动自动重试，不把长任务直接打断
  let lastErr = null;
  for (let i = 0; i < 3; i++) {
    if (signal?.aborted) throw new Error('已停止');
    const wait = i === 0 ? timeoutMs : Math.min(timeoutMs * (i + 1), 300000);
    const r = await attemptCompletion({ url, key, body, timeoutMs: wait, userSignal: signal });

    if (r.res && r.res.ok && r.data?.choices?.[0]?.message) return r.data;

    // 明确的接口错误
    if (r.res && !r.res.ok) {
      const msg = r.data?.error?.message || r.text.slice(0, 500) || `HTTP ${r.res.status}`;
      // 备用线路模型名不存在 → 换成主模型名重试
      if (st.useBackup && mdl !== cfg.llmModel) {
        const retry = await attemptCompletion({ url, key, body: { ...body, model: cfg.llmModel }, timeoutMs: wait, userSignal: signal });
        if (retry.res?.ok && retry.data?.choices?.[0]?.message) return retry.data;
      }
      // 主 key 出错 → 备用 key 兜底
      if (!st.useBackup && cfg.llmBackupKey && key !== cfg.llmBackupKey) {
        const fb = await attemptCompletion({ url, key: cfg.llmBackupKey, body: { ...body, model: cfg.llmModel }, timeoutMs: wait, userSignal: signal });
        if (fb.res?.ok && fb.data?.choices?.[0]?.message) return fb.data;
      }
      lastErr = new Error(`LLM 接口错误 ${r.res.status}: ${msg}`);
      // 4xx 不重试（除 429），直接抛出
      if (r.res.status >= 400 && r.res.status < 500 && r.res.status !== 429) throw lastErr;
    } else if (r.timedOut) {
      lastErr = new Error('LLM 响应超时');
    } else if (r.error) {
      lastErr = r.error;
    } else if (r.data && !r.data.choices?.[0]?.message) {
      lastErr = new Error(`LLM 返回格式异常: ${String(r.text).slice(0, 300)}`);
    } else {
      lastErr = new Error('LLM 请求失败');
    }
    console.warn(`[llm] 第 ${i + 1} 次失败: ${lastErr.message}`);
    if (i < 2) await new Promise((res) => setTimeout(res, 1500));
  }
  throw lastErr || new Error('LLM 请求失败');
}

// 线路健康探测：用极短请求确认指定 key + 模型能正常回答
export async function probeLlm({ backup = false, timeoutMs = 15000 } = {}) {
  const st = getSettings();
  const base = String(st.llmBase || cfg.llmBase).replace(/\/+$/, '');
  const key = backup ? (cfg.llmBackupKey || '') : (st.llmKey || cfg.llmKey || '');
  let model = backup ? (cfg.llmBackupModel || cfg.llmModel) : cfg.llmModel;
  if (backup && /claude|sonnet/i.test(String(model))) model = cfg.llmModel;
  if (!key || !base || !model) return { ok: false, error: '线路配置不完整', model };
  try {
    const r = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: '只回复 ok' }], max_tokens: 8, temperature: 0 }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await r.text();
    let data = null; try { data = JSON.parse(text); } catch { /* ignore */ }
    if (!r.ok || !data?.choices?.[0]?.message) {
      return { ok: false, status: r.status, error: data?.error?.message || text.slice(0, 180), model };
    }
    return { ok: true, status: r.status, model };
  } catch (e) {
    return { ok: false, error: e.message, model };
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
