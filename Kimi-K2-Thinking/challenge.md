# Cloudflare 全栈 JavaScript 单文件脚本挑战题（需求文档）

> 目标：让自动化编程 AI 产出 **一个完整可运行的 JavaScript 单文件脚本**，在 Cloudflare 技术栈上实现一个可用的全栈应用，覆盖 **指令遵从 / 后端能力 / 前端能力 / 算法能力**。

---

## 1. 交付物与硬性约束（必须严格遵守）

你必须只输出 **一个** JavaScript 文件（例如 `worker.js`），并满足：

- 运行环境：**Cloudflare Workers（Module Syntax）**
- 必须包含：`export default { fetch }`
- 必须在同一个文件中包含：
  - 后端 API（REST）
  - 前端页面（HTML/CSS/JS 以内嵌形式返回）
  - 算法实现
  - Durable Object（必须实现并导出）
- 禁止：
  - 使用任何外部依赖（npm 包、CDN 脚本、构建产物、外链资源等都不允许）
  - 多文件拆分（HTML/CSS/JS 不能拆分成独立文件）

你可以假设部署时会提供 bindings：

- `env.DB` (D1Database)
- `env.SESSIONS` (KVNamespace)
- `env.APP_SECRET` (string，用于签名/加密)
- `env.REALTIME` (Durable Object Namespace)

> 可选加分能力（不要求）：R2（例如做导出备份）。

---

## 2. 应用题目：Spaced Repetition 学习卡（类 Anki）+ 实时同步

实现一个“学习卡”应用，支持用户登录、创建卡片、复习、统计，并通过 Durable Object 实现实时事件广播（同一用户多标签页同步）。

### 2.1 核心用户故事

1) 用户能注册/登录（简单用户名+密码）
2) 用户能创建卡片（正面/背面/标签）
3) 用户进入“复习模式”，系统按算法给出下一张要复习的卡
4) 用户对每张卡打分（0~5），系统更新该卡的复习计划
5) 页面显示统计（今日待复习数、已复习数、平均评分等）
6) 同一账号在多个浏览器标签页打开时，复习进度/统计可以实时刷新（无需手动刷新）

---

## 3. 数据与存储要求（后端能力）

### 3.1 D1 数据库 Schema（必须按此建表/字段）

你需要在代码中提供“自动建表/迁移”（若表不存在则创建），至少包含：

#### users
- id INTEGER PRIMARY KEY AUTOINCREMENT
- username TEXT UNIQUE NOT NULL
- pass_hash TEXT NOT NULL
- created_at INTEGER NOT NULL

#### cards
- id INTEGER PRIMARY KEY AUTOINCREMENT
- user_id INTEGER NOT NULL
- front TEXT NOT NULL
- back TEXT NOT NULL
- tags TEXT NOT NULL DEFAULT ''
- created_at INTEGER NOT NULL
- updated_at INTEGER NOT NULL

#### sr_state（spaced repetition 状态）
- card_id INTEGER PRIMARY KEY
- user_id INTEGER NOT NULL
- due_at INTEGER NOT NULL          -- 下次到期时间（ms 时间戳）
- interval_days REAL NOT NULL      -- 间隔（天）
- ease_factor REAL NOT NULL        -- 易度因子（EF）
- reps INTEGER NOT NULL            -- 连续复习次数
- lapses INTEGER NOT NULL          -- 遗忘次数
- last_grade INTEGER NOT NULL
- updated_at INTEGER NOT NULL

#### review_log（复习日志）
- id INTEGER PRIMARY KEY AUTOINCREMENT
- user_id INTEGER NOT NULL
- card_id INTEGER NOT NULL
- grade INTEGER NOT NULL           -- 0..5
- reviewed_at INTEGER NOT NULL     -- ms 时间戳

**数据库安全要求：**
- 必须使用参数化（prepared statements）方式执行 SQL
- 不允许拼接 SQL 字符串带来注入风险

> 建议（非必须）：创建合适索引（如 `cards(user_id)`、`sr_state(user_id, due_at)` 等）。

### 3.2 KV 用途（必须）

- 用于存储会话：`session:<token> -> { userId, username, exp }`
- Cookie 方式维持登录态（HttpOnly + SameSite）

---

## 4. API 设计（指令遵从 + 后端能力）

必须实现以下路由与行为（路径、方法、字段名都要一致）。

### 4.1 认证

#### `POST /api/register`
Body JSON：
```json
{ "username": "alice", "password": "pass123" }
```
返回：
- 201：`{ "ok": true }`
- 409：用户名已存在
- 400：缺字段

#### `POST /api/login`
Body JSON：
```json
{ "username": "alice", "password": "pass123" }
```
返回：
- 200：`{ "ok": true, "username": "alice" }` 并 Set-Cookie：`session=...`
- 401：用户名或密码错误

#### `POST /api/logout`
- 清除 cookie / KV session
- 返回 200：`{ "ok": true }`

#### `GET /api/me`
- 已登录返回：`{ "ok": true, "username": "alice" }`
- 未登录返回：401

---

### 4.2 卡片 CRUD

#### `GET /api/cards?query=&tag=&limit=&offset=`
- 支持 query（front/back 子串匹配）、tag（标签精确匹配）、分页
- 返回：
```json
{
  "ok": true,
  "items": [
    { "id": 1, "front": "...", "back": "...", "tags": "a,b", "due_at": 1700000000000 }
  ],
  "total": 123
}
```

#### `POST /api/cards`
Body：
```json
{ "front": "Q", "back": "A", "tags": "tag1,tag2" }
```
返回 201：
```json
{ "ok": true, "id": 10 }
```
并为该卡初始化 sr_state（见算法要求）

#### `PUT /api/cards/:id`
Body：
```json
{ "front": "Q2", "back": "A2", "tags": "tag1" }
```
返回 200：`{ "ok": true }`

#### `DELETE /api/cards/:id`
返回 200：`{ "ok": true }`

---

### 4.3 复习

#### `GET /api/review/next`
- 返回下一张“到期”卡（`due_at <= now`）
- 若没有到期卡：
  - 返回 200：
```json
{ "ok": true, "item": null }
```
- 若有：
```json
{
  "ok": true,
  "item": {
    "id": 1,
    "front": "...",
    "back": "...",
    "due_at": 1700000000000,
    "state": { "due_at": 1700000000000, "interval_days": 0, "ease_factor": 2.5, "reps": 0, "lapses": 0, "last_grade": 0 }
  }
}
```

#### `POST /api/review/submit`
Body：
```json
{ "card_id": 1, "grade": 0 }
```
- grade 必须为整数 0..5
- 成功返回：
```json
{ "ok": true, "due_at": 1700000000000, "interval_days": 6.0, "ease_factor": 2.5 }
```
- 同时写入 review_log
- 并通过 Durable Object 对同一 user 广播事件（见实时部分）

---

## 5. 算法要求（算法能力）

实现一个“类 SM-2”的间隔重复算法（你可以参考 SM-2 思路，但必须写清楚你的规则，并稳定可复现）。

### 5.1 初始化规则（新卡）
- ease_factor 初始值：2.5
- reps = 0，lapses = 0
- interval_days 初始：0
- due_at = now（新卡立即可复习）

### 5.2 更新规则（提交 grade 后）

必须满足以下硬约束：

- grade < 3 视为失败：
  - lapses += 1
  - reps = 0
  - interval_days = 1
  - ease_factor = max(1.3, ease_factor - 0.2)
  - due_at = now + interval_days 天

- grade >= 3 视为成功：
  - reps += 1
  - ease_factor 需随 grade 趋势变化：grade 越高，EF 越倾向增大；grade=3 不应增大太多
  - interval_days 必须递增（随着 reps 增大而变大），并受 EF 影响
  - due_at = now + interval_days 天

### 5.3 可验证示例（必须提供在代码中）

你的代码里必须包含：
- 3 组可人工验证的示例（可写注释或一个简单自测函数），至少覆盖：
  1) 连续 5 分 3 次后 interval_days 的变化趋势
  2) 失败一次后 reps/lapses/interval_days 的变化
  3) ease_factor 的上下限与变化方向

---

## 6. 前端要求（前端能力）

Worker 返回一个 SPA（单页应用），路径：

- `GET /` 返回 HTML（内嵌 CSS/JS）

页面必须提供：

- 登录/注册界面
- 卡片列表：搜索、标签过滤、分页
- 新建/编辑/删除卡片
- 复习界面：显示 front，按钮“显示答案”，然后给 0..5 分按钮
- 统计区域：今日到期数、今日已复习数、平均 grade（可用简单文本或 canvas 小图）
- 实时提示：当其他标签页提交复习后，本页面统计应刷新（无需手动刷新）

前端与后端交互必须使用 `fetch` 调用上述 API，并处理：

- 未登录（401）自动跳转登录界面
- 常见错误提示（400/401/409/500）

---

## 7. 实时能力（Durable Object + SSE，必须）

实现 Durable Object：用于同一用户下的“事件广播”。

要求：

- 前端通过 `GET /api/realtime` 建立 SSE（Server-Sent Events）连接
- Worker 将该请求转发到 Durable Object
- 当 `POST /api/review/submit` 成功后：
  - 向该用户对应的 Durable Object 发送消息（包含 card_id、due_at、统计变化等）
  - Durable Object 给所有已连接 SSE 客户端广播事件（event: `review`，data 为 JSON 字符串）

---

## 8. 安全与鲁棒性要求（必须）

- 密码必须哈希（建议 WebCrypto：PBKDF2/SHA-256；不可明文存储）
- 防 CSRF（至少 SameSite Cookie + 校验 Origin/Referer 中一项）
- 输入校验与长度限制：
  - front/back <= 2000 chars
  - tags <= 200 chars
  - username/password <= 128 chars（可自定更严格）
- 关键异常要 `console.error` 并返回结构化错误：`{ ok:false, error:"..." }`

---

## 9. 验收步骤（评审者将按此验证）

1) 注册登录
2) 创建 10 张卡，其中 3 张 tags 含 `jp`
3) 复习：对 3 张卡分别打分 5 / 3 / 0
4) 统计应体现：已复习数、平均分变化
5) 打开两个标签页：在 A 提交复习，B 应通过 SSE 自动刷新统计

---

## 10. 最终输出格式（强制）

你最终输出必须只有一个 JS 文件内容，不能附加额外 markdown、解释、分段文件、链接。

（评审者会直接复制你的输出保存为 `worker.js` 来运行）

