// 网页搜索插件：Bing HTML 版
const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: '用搜索引擎搜网页，返回标题+链接+摘要（默认 5 条）。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          max_results: { type: 'integer', description: '默认 5，最多 10' },
        },
        required: ['query'],
      },
    },
  },
];

function decode(s) {
  return String(s)
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
}

export default {
  name: 'web',
  tools: TOOLS,
  async run(name, args) {
    if (name !== 'web_search') return null;
    const q = String(args.query || '').trim();
    if (!q) return '缺少 query';
    const max = Math.min(10, Number(args.max_results) || 5);
    const res = await fetch('https://www.bing.com/search?q=' + encodeURIComponent(q) + '&setlang=zh-CN', {
      headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36' },
      signal: AbortSignal.timeout(20000),
    });
    const html = await res.text();
    const out = [];
    const blocks = html.split(/<li class="b_algo"/).slice(1);
    for (const b of blocks) {
      if (out.length >= max) break;
      const m = b.match(/<a[^>]*href="([^"]+)"[^>]*>[\s\S]*?<h2[^>]*>([\s\S]*?)<\/h2>/);
      if (!m) continue;
      const p = b.match(/<p[^>]*>([\s\S]*?)<\/p>/);
      out.push(`${out.length + 1}. ${decode(m[2])}\n   ${m[1]}\n   ${p ? decode(p[1]).slice(0, 220) : ''}`);
    }
    return out.join('\n\n') || '没有搜到结果（可能被限流）';
  },
};
