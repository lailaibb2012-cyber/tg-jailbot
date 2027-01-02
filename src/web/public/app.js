// 管理后台前端
let sessions = [];
let currentChat = null;
let chatData = null;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtNum = (n) => Number(n || 0).toLocaleString('zh-CN');
const fmtTime = (ts) => new Date(ts).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) { showLogin(); throw new Error('401'); }
  return res.json();
}

function showLogin() {
  $('login').classList.remove('hidden');
  $('app').classList.add('hidden');
}
function showApp() {
  $('login').classList.add('hidden');
  $('app').classList.remove('hidden');
  route();
}

// ---------- 登录 ----------
$('login-btn').onclick = async () => {
  const password = $('login-pass').value;
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  const j = await res.json().catch(() => ({}));
  if (j.ok) { $('login-err').textContent = ''; try { localStorage.setItem('wj_pass', password); } catch {} showApp(); }
  else $('login-err').textContent = j.error || '登录失败';
};
$('login-pass').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('login-btn').click(); });
$('logout').onclick = async () => { document.cookie = 'adm=; Max-Age=0; Path=/'; showLogin(); };

// ---------- 路由 ----------
function route() {
  const view = (location.hash || '#dashboard').slice(1);
  document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
  const el = $('view-' + view);
  if (el) el.classList.remove('hidden');
  document.querySelectorAll('.nav-item').forEach((a) => a.classList.toggle('active', a.dataset.view === view));
  if (view === 'dashboard') loadDashboard();
  if (view === 'chats') loadChats();
  if (view === 'images') loadImages();
  if (view === 'accounts') loadUsers();
  if (view === 'codes') loadCodes();
  if (view === 'sites') loadSites();
  if (view === 'loads') loadLoads();
  if (view === 'persona') loadPersona();
  if (view === 'settings') loadSettings();
}
window.addEventListener('hashchange', route);

// ---------- 数据概览 ----------
async function loadDashboard() {
  const s = await api('/api/stats');
  const cards = [
    { label: '今日活跃用户', value: fmtNum(s.todayUsers), delta: s.deltas.users },
    { label: '今日对话轮次', value: fmtNum(s.todayTurns), delta: s.deltas.turns },
    { label: '今日生成图片', value: fmtNum(s.todayImages), delta: s.deltas.images },
    { label: '平均响应耗时', value: s.avgLatency + ' ms', delta: s.deltas.latency, invert: true },
  ];
  $('stat-cards').innerHTML = cards.map((c) => {
    const d = c.delta;
    const cls = d === 0 ? '' : (c.invert ? (d > 0 ? 'down' : 'up') : (d > 0 ? 'up' : 'down'));
    const sign = d > 0 ? '+' : '';
    return `<div class="card">
      <div class="label">${c.label}</div>
      <div class="value num">${c.value}</div>
      <span class="delta ${cls}">${sign}${d}% 较昨日</span>
    </div>`;
  }).join('');

  drawChart(s.series);

  $('recent-users').innerHTML = (s.recentUsers || []).map((u) => `
    <div class="list-row" onclick="openChat('${esc(u.id)}')">
      <div>
        <div class="who">用户 ${esc(u.id)}</div>
        <div class="meta">${fmtNum(u.balance)} token · ${u.count} 条消息</div>
      </div>
      <div class="meta">${fmtTime(u.lastActive)}</div>
    </div>`).join('') || '<div class="muted">暂无活跃用户</div>';
}

function drawChart(series) {
  const el = $('chart');
  const W = 800, H = 220, padL = 36, padB = 26, padT = 14, padR = 12;
  const maxV = Math.max(1, ...series.map((d) => Math.max(d.chats, d.images)));
  const x = (i) => padL + (i * (W - padL - padR)) / Math.max(1, series.length - 1);
  const y = (v) => padT + (1 - v / maxV) * (H - padT - padB);

  const line = (key) => series.map((d, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(d[key]).toFixed(1)}`).join(' ');
  const area = (key) => `${line(key)} L${x(series.length - 1)},${H - padB} L${x(0)},${H - padB} Z`;
  const grid = [0, .25, .5, .75, 1].map((t) => {
    const gy = padT + t * (H - padT - padB);
    return `<line x1="${padL}" y1="${gy}" x2="${W - padR}" y2="${gy}" stroke="#E5E7EB" stroke-width="1"/>
            <text x="${padL - 8}" y="${gy + 4}" text-anchor="end" font-size="10" fill="#94A3B8">${Math.round(maxV * (1 - t))}</text>`;
  }).join('');
  const labels = series.map((d, i) => `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="#94A3B8">${d.date.slice(5)}</text>`).join('');

  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="100%" preserveAspectRatio="none">
    <defs>
      <linearGradient id="g1" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#6366F1" stop-opacity=".22"/>
        <stop offset="100%" stop-color="#6366F1" stop-opacity="0"/>
      </linearGradient>
    </defs>
    ${grid}
    <path d="${area('chats')}" fill="url(#g1)"/>
    <path d="${line('chats')}" fill="none" stroke="#6366F1" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    <path d="${line('images')}" fill="none" stroke="#0F172A" stroke-width="2" stroke-dasharray="4 4" stroke-linejoin="round" stroke-linecap="round"/>
    ${series.map((d, i) => `<circle cx="${x(i)}" cy="${y(d.chats)}" r="3" fill="#6366F1"/>`).join('')}
    ${labels}
  </svg>`;
}

// ---------- 对话记录 ----------
async function loadChats() {
  sessions = await api('/api/chats');
  const dates = [...new Set(sessions.map((s) => new Date(s.lastActive).toISOString().slice(0, 10)))];
  const sel = $('chat-date');
  sel.innerHTML = '<option value="">全部日期</option>' + dates.map((d) => `<option value="${d}">${d}</option>`).join('');
  renderChatList();
}

function renderChatList() {
  const q = ($('chat-search').value || '').toLowerCase();
  const d = $('chat-date').value;
  const list = sessions.filter((s) => {
    if (d && new Date(s.lastActive).toISOString().slice(0, 10) !== d) return false;
    if (q && !(String(s.id).includes(q) || (s.preview || '').toLowerCase().includes(q))) return false;
    return true;
  });
  $('sessions').innerHTML = list.map((s) => `
    <div class="session ${currentChat === s.id ? 'active' : ''}" onclick="openChat('${esc(s.id)}')">
      <div class="top"><span>用户 ${esc(s.id)}</span><span class="muted">${s.count}</span></div>
      <div class="prev">${esc(s.preview || '(空)')}</div>
      <div class="prev">${fmtTime(s.lastActive)}</div>
    </div>`).join('') || '<div class="muted" style="padding:10px">没有匹配的会话</div>';
}

async function openChat(id) {
  location.hash = '#chats';
  currentChat = id;
  chatData = await api('/api/chats/' + encodeURIComponent(id));
  const sp = $('chat-split');
  if (sp) sp.classList.add('chat-open');
  renderChatList();
  renderChatDetail();
}

function contentHtml(c) {
  if (Array.isArray(c)) {
    return c.map((p) => {
      if (p.type === 'text') return esc(p.text);
      if (p.type === 'image_url') return `<img src="${esc(p.image_url?.url || '')}" onclick="zoom(this.src)">`;
      return '';
    }).join(' ');
  }
  return esc(c);
}

function renderChatDetail() {
  const el = $('chat-detail');
  if (!chatData) { el.innerHTML = '<div class="empty">← 选择左边的一个会话</div>'; return; }
  const msgs = (chatData.messages || []).filter((m) => m.role === 'user' || m.role === 'assistant');
  el.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
      <div style="display:flex;align-items:center;gap:8px"><button class="btn-outline mobile-only" onclick="closeChat()">← 返回</button><b>用户 ${esc(chatData.id)}</b> <span class="muted">· ${msgs.length} 条</span></div>
      <div class="chat-actions">
        <button class="btn-outline" onclick="simulateChat()">生成模拟对话</button>
        <a class="btn-outline" href="/api/chats/${encodeURIComponent(chatData.id)}/export" target="_blank" style="text-decoration:none">导出</a>
      </div>
    </div>
    <div class="bubbles" id="bubbles">
      ${msgs.map((m) => `<div class="bubble ${m.role === 'user' ? 'user' : 'bot'}">${contentHtml(m.content)}<span class="ts">${fmtTime(m.ts)}</span></div>`).join('') || '<div class="empty">还没有消息</div>'}
    </div>`;
  const b = $('bubbles'); if (b) b.scrollTop = b.scrollHeight;
}

async function simulateChat() {
  if (!chatData) return;
  await api('/api/chats/' + encodeURIComponent(chatData.id) + '/simulate', { method: 'POST' });
  chatData = await api('/api/chats/' + encodeURIComponent(chatData.id));
  renderChatDetail();
}

function zoom(src) {
  $('modal-img').src = src;
  $('modal').classList.remove('hidden');
}

// ---------- 图片库 ----------
async function loadImages() {
  const imgs = await api('/api/images');
  $('image-grid').innerHTML = imgs.map((i) => `
    <div class="image-cell">
      <img src="${i.url}" onclick="zoom('${i.url}')">
      <div class="cap">${esc(i.name)} · ${(i.size / 1024).toFixed(1)} KB</div>
    </div>`).join('') || '<div class="muted">还没有图片</div>';
}

// ---------- 人设 ----------
async function loadPersona() {
  const s = await api('/api/settings');
  $('p-system').value = s.systemPrompt || '';
  $('p-creative').value = s.creativePrompt || '';
}
async function savePersona() {
  await api('/api/settings', {
    method: 'POST',
    body: { systemPrompt: $('p-system').value, creativePrompt: $('p-creative').value },
  });
  $('persona-msg').textContent = '✅ 已保存，立即生效';
  setTimeout(() => { $('persona-msg').textContent = ''; }, 2500);
}

// ---------- 系统设置 ----------
async function loadSettings() {
  const s = await api('/api/settings');
  $('s-base').value = s.llmBase || '';
  $('s-key').value = s.llmKey || '';
  $('s-model').value = s.llmModel || '';
  if ($('s-vision')) $('s-vision').value = s.llmVisionModel || '';
  $('s-daily').value = s.dailyTokens || 1000000;
}
async function saveSettings() {
  await api('/api/settings', {
    method: 'POST',
    body: {
      llmBase: $('s-base').value.trim(),
      llmKey: $('s-key').value.trim(),
      llmModel: $('s-model').value.trim(),
      llmVisionModel: ($('s-vision')?.value || '').trim(),
      dailyTokens: Number($('s-daily').value) || 1000000,
    },
  });
  $('llm-msg').textContent = '✅ 已保存，bot 下一条消息就生效';
  setTimeout(() => { $('llm-msg').textContent = ''; }, 2500);
}
async function testLlm() {
  $('llm-msg').textContent = '测试中…';
  const r = await api('/api/llm/test', {
    method: 'POST',
    body: { llmBase: $('s-base').value.trim(), llmKey: $('s-key').value.trim(), llmModel: $('s-model').value.trim() },
  });
  $('llm-msg').textContent = r.ok ? `✅ 连接成功 ${r.ms}ms · 回复：${r.reply || ''}` : `❌ 失败：${r.error}`;
}

async function loadCodes() {
  const list = await api('/api/codes');
  $('codes').innerHTML = `<table>
    <thead><tr><th>兑换码</th><th>额度</th><th>剩余次数</th><th>已兑换</th><th>类型</th><th></th></tr></thead>
    <tbody>${list.map((c) => `<tr>
      <td class="code-mono">${esc(c.code)}</td>
      <td>${fmtNum(c.amount)}</td>
      <td>${c.usesLeft}</td>
      <td>${c.used}</td>
      <td>${c.kind === 'deploy' ? '挂伺服器名额' : c.kind === 'storage' ? '工作区扩容' : 'token'}</td>
      <td><button class="btn-danger" onclick="delCode('${esc(c.code)}')">删除</button></td>
    </tr>`).join('') || '<tr><td colspan="5" class="muted">还没有兑换码</td></tr>'}</tbody>
  </table>`;
}
async function addCode() {
  const r = await api('/api/codes', {
    method: 'POST',
    body: { code: $('c-code').value.trim(), amount: Number($('c-amount').value), uses: Number($('c-uses').value) || 1, kind: $('c-kind').value },
  });
  if (!r.ok) { alert(r.reason || '生成失败'); return; }
  $('c-code').value = ''; $('c-amount').value = '';
  loadCodes();
}
async function delCode(code) {
  if (!confirm('删除兑换码 ' + code + '？')) return;
  await api('/api/codes/delete', { method: 'POST', body: { code } });
  loadCodes();
}

// ---------- 启动 ----------
(async function init() {
  try {
    const me = await api('/api/me');
    if (me.ok) { showApp(); return; }
  } catch { /* ignore */ }
  let saved = '';
  try { saved = localStorage.getItem('wj_pass') || ''; } catch { /* ignore */ }
  if (saved) {
    const res = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: saved }) });
    const j = await res.json().catch(() => ({}));
    if (j.ok) { showApp(); return; }
  }
  showLogin();
})();

async function loadSites() {
  const list = await api('/api/deployments');
  $('sites').innerHTML = `<table>
    <thead><tr><th>用户</th><th>项目</th><th>链接</th><th>名额</th><th></th></tr></thead>
    <tbody>${list.map((s) => `<tr>
      <td>${esc(s.userId)}</td>
      <td class="code-mono">${esc(s.project)}</td>
      <td><a href="${esc(s.url)}" target="_blank" style="color:#6366F1">${esc(s.url.replace('https://', ''))}</a></td>
      <td>${s.slots}</td>
      <td><button class="btn-danger" onclick="delSite('${esc(s.userId)}','${esc(s.project)}')">下线</button></td>
    </tr>`).join('') || '<tr><td colspan="5" class="muted">还没有人挂伺服器</td></tr>'}</tbody>
  </table>`;
}
async function delSite(userId, project) {
  if (!confirm('下线 ' + project + '？')) return;
  await api('/api/deployments/delete', { method: 'POST', body: { userId, project } });
  loadSites();
}

async function loadLoads() {
  const list = await api('/api/loads');
  $('loads').innerHTML = `<table>
    <thead><tr><th>用户</th><th>技能</th><th>插件</th></tr></thead>
    <tbody>${list.map((u) => `<tr>
      <td>${esc(u.userId)}</td>
      <td>${(u.skills || []).map((s) => `<span class="code-mono">${esc(s)}</span> <button class="btn-danger" onclick="delLoad('${esc(u.userId)}','skill','${esc(s)}')">x</button> `).join('') || '<span class="muted">—</span>'}</td>
      <td>${(u.plugins || []).map((p) => `<span class="code-mono">${esc(p.name)}</span> <button class="btn-danger" onclick="delLoad('${esc(u.userId)}','plugin','${esc(p.name)}')">x</button> `).join('') || '<span class="muted">—</span>'}</td>
    </tr>`).join('') || '<tr><td colspan="3" class="muted">还没有用户加载东西</td></tr>'}</tbody>
  </table>`;
}
async function delLoad(userId, type, name) {
  await api('/api/loads/delete', { method: 'POST', body: { userId, type, name } });
  loadLoads();
}

async function loadUsers() {
  const list = await api('/api/users');
  $('users').innerHTML = `<table>
    <thead><tr><th>用户 ID</th><th>余额</th><th>已用</th><th>累计签到</th><th>上次签到</th><th>调整</th></tr></thead>
    <tbody>${list.map((u) => `<tr>
      <td>${esc(u.id)}</td>
      <td>${fmtNum(u.balance)}</td>
      <td>${fmtNum(u.totalUsed)}</td>
      <td>${fmtNum(u.totalCheckin)}</td>
      <td>${u.lastCheckin || '—'}</td>
      <td>
        <input type="number" placeholder="+/- token" id="adj-${esc(u.id)}" style="width:120px;display:inline-block">
        <button class="btn-outline" onclick="adjustUser('${esc(u.id)}')">调整</button>
      </td>
    </tr>`).join('') || '<tr><td colspan="6" class="muted">还没有用户</td></tr>'}</tbody>
  </table>`;
}
async function adjustUser(id) {
  const v = Number(($('adj-' + id) || {}).value || 0);
  if (!v) return;
  await api('/api/users/adjust', { method: 'POST', body: { id, delta: v } });
  loadUsers();
}

async function seedDemo() {
  if (!confirm('生成一批演示数据？')) return;
  await api('/api/demo/seed', { method: 'POST' });
  loadDashboard();
}

function closeChat() {
  currentChat = null;
  chatData = null;
  const sp = $('chat-split');
  if (sp) sp.classList.remove('chat-open');
  renderChatList();
  $('chat-detail').innerHTML = '<div class="empty">← 选择左边的一个会话</div>';
}
