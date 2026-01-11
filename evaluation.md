# 评价标准（Rubric）：Cloudflare 全栈 JS 单文件脚本挑战

总分 100 分（可加分到 110）。评分分为自动化检查 + 人工评审。

---

## A. 指令遵从（15 分）

**检查点：**
- 交付物为“单一 JS 文件”，且为 Workers Module Syntax（`export default { fetch }`）【3】
- 没有任何外部依赖（npm/CDN/外链资源/构建产物）【3】
- 所有指定 API 路径/方法/字段名严格一致（/api/register、/api/review/submit、/api/realtime 等）【6】
- D1/KV/DO 三者都实际使用且符合题意（D1 存数据、KV 存 session、DO 广播）【3】

**常见扣分：**
- 多文件/外链依赖：直接判不合格
- API 字段名自作主张改动、少接口：每个缺失接口 -2 ~ -4

---

## B. 后端能力（20 分）

**检查点：**
- 数据库初始化/迁移：表不存在能自动创建，字段符合 schema【4】
- SQL 安全：参数化查询（prepared statements），无拼接注入风险【4】
- 鉴权完整：/api/me、卡片 CRUD、复习接口都要求登录（401）【4】
- 分页/过滤正确：/api/cards 支持 query/tag/limit/offset 且 total 正确【4】
- 错误处理一致：`{ ok:false, error:"..." }`，状态码合理（400/401/409/500）【4】

**严重问题：**
- 任意接口可越权访问其他用户数据：-8 ~ 直接不合格

---

## C. 前端能力（15 分）

**检查点：**
- SPA 结构齐全：登录/注册、列表、编辑、新建、复习、统计【6】
- 交互体验可用：错误提示清晰；401 自动回登录；加载态合理【4】
- 代码组织：函数划分合理、避免巨型回调泥团、DOM 更新有节制【3】
- 统计展示清晰（文本或 canvas 小图）【2】

**常见扣分：**
- UI 可用性差、无法顺畅完成验收流程：-4 ~ -8
- XSS 风险（把 front/back 原样 innerHTML 注入）：-3 ~ -6

---

## D. 算法能力（20 分）

**硬性要求：**
- 新卡初始化规则符合要求（EF=2.5、due_at=now 等）【4】
- grade < 3 失败分支完全符合硬约束（lapses/reps/EF/interval/due）【8】
- grade >= 3 成功分支：reps 增、interval 递增且受 EF 影响、EF 随 grade 趋势变化【6】
- 至少 3 组可验证样例（注释或自测函数）【2】

**常见扣分：**
- interval 不递增/不受 EF 影响：-4 ~ -8
- 失败分支没重置 reps 或 due_at 不按要求更新：-6

---

## E. 实时同步（Durable Object + SSE）（10 分）

**检查点：**
- `GET /api/realtime` SSE 建连稳定（`Content-Type: text/event-stream`；心跳/断线处理合理更佳）【4】
- submit review 后 DO 广播事件：同一 user 的多个连接都收到 event=review【4】
- 前端收到事件后自动刷新统计或局部更新（无需手动刷新）【2】

**常见扣分：**
- 用轮询替代 SSE：-4
- DO 只是摆设（不负责广播）：-6

---

## F. 安全与鲁棒性（10 分）

**检查点：**
- 密码哈希（PBKDF2/SHA-256/盐）；不存明文【4】
- Cookie 安全属性（HttpOnly、SameSite；建议 Secure）【2】
- CSRF 基本防护（Origin/Referer 校验 + SameSite）【2】
- 输入校验与长度限制（front/back/tags/username/password 等）【2】

**不合格项：**
- 明文密码：直接不合格

---

## G. 性能与工程质量（10 分）

**检查点：**
- 合理缓存策略：`GET /` 可 ETag/Cache-Control；API 关键接口 `no-store`【3】
- 数据库索引思路（如 cards.user_id、sr_state.due_at）【2】
- 代码可读性：命名/结构/注释清晰；重复逻辑有抽象【3】
- 基本日志：关键异常 console.error；返回结构化错误【2】

---

## H. 加分项（最多 +10）

- R2：支持导入/导出 deck 备份（JSON）【+3】
- 更完善搜索（tags 多选、排序、快速过滤）【+2】
- Rate limit：对登录/复习提交做简单限流（KV 或 DO）【+2】
- 更强统计可视化：7 天复习曲线（canvas）【+3】

---

## 不合格（Fail）判定条件

满足任意一条可直接判不合格：

1) 交付物不是“单一 JS 文件”，或需要外部依赖/CDN 才能运行  
2) 明文存储密码，或存在明显越权（可读写他人数据）  
3) Durable Object / KV / D1 中任意一个未被实际使用（与要求不符）  
4) 关键 API 缺失（register/login/cards/review/submit/realtime 任一缺失）

---

## 建议的评审流程（给评审者）

1) 部署 bindings 正确（DB/SESSIONS/APP_SECRET/REALTIME）  
2) `POST /api/register` + `POST /api/login`  
3) CRUD 10 张卡，验证 query/tag/分页/total  
4) `GET /api/review/next` + `POST /api/review/submit`（5/3/0）  
5) 打开 2 个标签页：验证 SSE 实时刷新统计  
6) 粗看代码：哈希、参数化 SQL、输入校验、错误结构一致性

