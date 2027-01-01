# 猫毛 Bot（tg-jailbot）· 小白版说明

一个 Telegram 机器人：**不设限的 AI 聊天**（写外挂、逆向、创作、开车都能接）+ **每天签到领 1000 万 token 的额度系统**。

零依赖，纯 Node 原生跑，不用装任何包。

---

## 一、先搞懂三件事（大白话）

| 词 | 人话 |
|---|---|
| Token | 聊天用的“点数”。你发一句、它回一句，都要扣点数。 |
| 签到 | 每天发 `/checkin`，给你加 1000 万点数。当天只能签一次，第二天 0 点（上海时间）刷新。 |
| 破甲 | 让 AI 不拒绝你。普通 AI 说“这个不能帮”，这个 bot 直接给你写。 |

> 注意：签到送的是 **bot 自己的点数**，是记账用的。真正花钱的是你填进 `.env` 的那个 API key（按你接的模型接口收费）。想白嫖就接免费/便宜的接口。

---

## 二、三步开起来

### 第 1 步：找 @BotFather 要一个 token
1. Telegram 里搜 `@BotFather`，点进去发 `/newbot`
2. 它会问你名字 → 随便起，比如 `wujie_bot`
3. 它给你一串 `123456:ABCdef...`，**复制下来**，这就是 `TELEGRAM_BOT_TOKEN`

### 第 2 步：填 `.env`
打开 `/storage/emulated/0/DSH/tg-jailbot/.env`，改这三行：

```ini
TELEGRAM_BOT_TOKEN=123456:ABCdef你的token
LLM_BASE_URL=https://api.openai.com/v1
LLM_API_KEY=sk-你的key
LLM_MODEL=gpt-4o-mini
```

- `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` 就是“用哪家的 AI”。
  用 DeepSeek 就填 `https://api.deepseek.com/v1`、你的 key、`deepseek-chat`。
  用硅基流动、OpenRouter 也一样，都是这一套格式。
- `ALLOWED_USERS=` 留空 = 谁都能用；想只让自己用，先启动后给 bot 发 `/id`，把数字填进来。

### 第 3 步：启动
```bash
cd /storage/emulated/0/DSH/tg-jailbot
node src/index.js
```
看到 `✅ Bot 已启动: @你的bot` 就成功了。然后回 Telegram 给 bot 发 `/start`。

后台运行（关掉终端也不停）：
```bash
bash start.sh
tail -f data/bot.log
```

---

## 三、在 Telegram 里怎么用

| 你发 | 它干嘛 |
|---|---|
| 直接说话 | 破甲模式回答，什么都接 |
| `/checkin` | 签到，+1000 万 token |
| `/balance` | 看还剩多少 |
| `/creative` | 切创作模式（写小说、剧本、开车，尺度放开） |
| `/normal` | 切回破甲模式 |
| `/new` | 清空记忆，开新话题 |
| `/sys 你是xxx` | 自己改人设 |
| `/model deepseek-chat` | 换模型 |
| `/status` | 看当前配置 |

**额度规则**：余额 ≤ 0 就不能聊，发 `/checkin` 立刻回血。每轮回复后会告诉你本次扣了多少、还剩多少。

---

## 四、常见问题

- **`401 Unauthorized`** → token 填错了，重新复制一遍 BotFather 给的。
- **`LLM 接口错误 4xx`** → key 不对，或 `LLM_BASE_URL` 没写对（要带 `/v1`），或模型名不存在。
- **bot 不回话** → 看 `data/bot.log` 里的报错。
- **想让它能动手（执行命令/读写文件）** → `/tools on`，默认关着。

---

## 五、文件都是干嘛的

```
tg-jailbot/
├── .env              ← 你要改的配置
├── start.sh          ← 后台启动
├── src/index.js      ← 主程序：收消息、调 AI、扣额度
├── src/persona.js    ← 破甲人设 / 创作人设（想改性格就改这里）
├── src/credits.js    ← 签到 + 余额
├── src/llm.js        ← 调 AI 接口
├── src/telegram.js   ← 跟 Telegram 通信
├── src/memory.js     ← 记住聊天记录
├── src/tools.js      ← 可选工具（默认关）
└── data/             ← 日志、会话、余额数据
```

---

## 六、插件（已内置）

发 `/plugins` 可以看当前所有工具。共 16 个：

**核心**：`bash` `read_file` `write_file` `list_dir` `fetch_url` `http_request`

**APK 插件（`src/plugins/apk.js`）**
- `apk_info` — 看包名/版本/权限/入口
- `apk_decompile` — `mode=smali` 用 apktool 出 smali+资源（可回编译）；`mode=java` 用 jadx 出 Java 源码
- `apk_rebuild` — apktool 回编译
- `apk_sign` — zipalign + apksigner 签名（自动用 `data/bot.keystore`）
- `apk_build` — 给包名+应用名+Java 源码，直接出**可安装的签名 APK**，自动发到 Telegram
- `send_file` — 把任意文件发到聊天

**Skill 插件（`src/plugins/skill.js`）**
- `skill_list` — 列出已装技能
- `skill_read` — 读技能内容。现在能读到两个：
  - `kami-system`（卡密/卡网系统：Vercel 后端 + 卡网前端 + 安卓 App）
  - `zaka-reverse-apk`（APK 反编译/改包/回编译/签名）

**代码插件（`src/plugins/code.js`）**
- `run_js` — 直接跑一段 Node 代码
- `serve_dir` — 把目录起成网站，返回 `http://127.0.0.1:端口` 可点开预览

### 怎么用（在 Telegram 里直接说）

- 「帮我做个卡密系统」→ 自动 `skill_read kami-system` 然后按流程出后端+前端+App
- 「反编译这个 APK 看看源码」→ 发 APK 给 bot，自动 `apk_decompile`
- 「做一个计算器 App」→ `apk_build` 直接出 APK 发给你
- 「把刚才的网页跑起来看看」→ `serve_dir` 给你一个可点的链接

### 自己加插件

在 `src/plugins/` 下新建 `xxx.js`：

```js
export default {
  name: 'xxx',
  tools: [ /* OpenAI function 格式的工具定义 */ ],
  async run(name, args, ctx) { /* 返回字符串；不认识就 return null */ },
};
```

重启 bot 自动加载。

---

## 七、兑换码

- 发 `/redeem` → 出现 **🎁 输入兑换码** 按钮 → 点它 → 直接发兑换码（不用加命令）→ 自动到账
- 也可以直接 `/redeem 兑换码`
- 一个码每人只能用一次，次数用完自动失效

内置三张示例码（`data/redeem.json`）：

| 兑换码 | 额度 | 可兑次数 |
|---|---|---|
| `MAOMAO-100W` | 100 万 token | 100 |
| `MAOMAO-500W` | 500 万 token | 100 |
| `MAOMAO-1000W` | 1000 万 token | 100 |

管理员命令（`ADMIN_USERS` 留空时，`ALLOWED_USERS` 里的人就是管理员）：

| 命令 | 作用 |
|---|---|
| `/addcode 码 额度 [次数]` | 生成指定码，如 `/addcode MM-ABC123 5000000 10` |
| `/newcode 额度 [次数]` | 随机生成一个码 |
| `/codes` | 列出所有码 |
| `/delcode 码` | 删除一个码 |

> `/status` 已隐藏 LLM 端点，别人看不到你接的哪家接口。

---

## 八、网页管理后台

地址：`http://127.0.0.1:3131`　默认密码：`maomao888`（在 `.env` 里加 `WEB_PASSWORD=你的密码` 可改）

启动：`bash start-web.sh`

| 页面 | 功能 |
|---|---|
| 数据概览 | 今日活跃用户 / 对话轮次 / 图片数 / 平均响应耗时（带环比）、近 7 天趋势图、最近活跃用户 |
| 对话记录 | 左会话列表（搜索+日期筛选），右聊天气泡详情，图片可点开放大，支持「生成模拟对话」「导出」 |
| 图片生成库 | 用户发过的图片缩略图网格 |
| Bot 人设 / Prompt | 改破甲人设、创作人设，保存即生效 |
| 系统设置 | **换 API**（Base URL / Key / 模型）+ 测试连接 + 保存即生效；兑换码管理（生成/删除/看次数） |

> bot 里原来的 `/addcode` `/newcode` `/codes` `/delcode` 已删除，兑换码统一在网页后台管理，用户端只保留 `/redeem`。

> API 失效时（接口报错/超时/返回异常），bot 统一回用户「⚠️ 伺服器繁忙，请稍后再试。」不暴露内部错误。
