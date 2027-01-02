// 模型计费倍率：按「模型价格表汇总.txt」的实付价格折算
// 基准：deepseek-v4.1-flash（实付 输入 $0.48 / 输出 $1.92 每 1M token）→ ×1（保持原计费不变）
// 折算方式：混合价 = 0.7×输入 + 0.3×输出，倍率 = 混合价 / 基准混合价，最低 1，保留一位小数

export const BASE_MODEL = 'deepseek-v4.1-flash';

// 归一化后的模型名 → 倍率
const TABLE = {
  // ===== 1 倍（不比基准贵）=====
  'deepseek-v4.1-flash': 1,
  'deepseek-v4.1-flash-1017': 1,
  'deepseek-v4.1-flash-1214': 1,
  'deepseek-v4.1-flash-sg': 1,
  'deepseek-v4-1-flash-1017': 1,
  'deepseek-v4-1-flash-1214': 1,
  'deepseek-flash': 1,
  'deepseek-v4-flash': 1,
  'deepseek-v4-flash-vision-exp': 1,
  'glm-5.3-flash': 1,
  'glm-5-3-flash': 1,
  'glm-5.4': 1,
  'minimax-m3': 1,
  'kimi-k3.1-pro': 1,
  'kimi-k3-1-pro': 1,

  // ===== 按价格折算 =====
  'deepseek-v4-pro': 1.2,
  'minimax-m4': 1.6,
  'glm-5v-turbo': 1.7,
  'glm-5.1': 1.9,
  'glm-5.3': 2.3,
  'glm-5-4': 2.3,
  'qwen4-max': 2.6,
  'kimi-k3': 7.2,

  // ===== 价格表里没有的（按档位估）=====
  'hy4.1-flash': 1.5,
  'hy4.1-flash-paid': 2.5,
  'kimi-k3.2-flash': 2,
  'max-model': 3,
};

// 归一化：小写、去掉 [1m] / (第一行) 之类的后缀
export function normModel(name) {
  let s = String(name || '').trim().toLowerCase();
  s = s.replace(/\s*\((第一行|第二行|工作日[^)]*)\)\s*$/g, '');
  s = s.replace(/\[[^\]]*\]/g, '');
  s = s.replace(/\s+/g, '');
  return s;
}

// 取某个模型的倍率（最低 1）
export function modelMultiplier(name) {
  const k = normModel(name);
  if (!k) return 1;
  if (k in TABLE) return Math.max(1, TABLE[k]);
  // 精确匹配不到 → 去掉版本后缀再试（如 deepseek-v4.1-flash-1214 → deepseek-v4.1-flash）
  const base = k.replace(/-\d{4}$/i, '');
  if (base in TABLE) return Math.max(1, TABLE[base]);
  // 名称启发式兜底
  if (/max/.test(k)) return 3;
  if (/pro|plus/.test(k)) return 2;
  if (/flash|mini|lite|turbo/.test(k)) return 1.5;
  return 2;
}

// 显示用：×1 / ×1.5 / ×7.2
export function fmtMult(m) {
  const v = Number(m) || 1;
  return '×' + (Number.isInteger(v) ? String(v) : v.toFixed(1));
}

// 给 /model 菜单用的标签
export function modelLabel(name) {
  return name + '（' + fmtMult(modelMultiplier(name)) + '）';
}

export function pricingTable() {
  return Object.entries(TABLE).map(([name, mult]) => ({ name, mult }));
}
