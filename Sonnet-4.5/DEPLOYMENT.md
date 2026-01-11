# 部署说明

## 前置要求

1. 安装 Wrangler CLI:
```bash
npm install -g wrangler
```

2. 登录 Cloudflare:
```bash
wrangler login
```

## 部署步骤

### 1. 创建 D1 数据库

```bash
wrangler d1 create learning-cards-db
```

复制返回的 `database_id`，更新到 `wrangler.toml` 中。

### 2. 创建 KV Namespace

```bash
wrangler kv:namespace create "SESSIONS"
```

复制返回的 `id`，更新到 `wrangler.toml` 中。

### 3. 部署 Worker

```bash
wrangler deploy
```

### 4. 访问应用

部署成功后，Wrangler 会输出应用的 URL，例如：
```
https://spaced-repetition-app.your-subdomain.workers.dev
```

## 本地开发

```bash
# 启动本地开发服务器
wrangler dev

# 访问 http://localhost:8787
```

## 验收测试步骤

按照 challenge.md 第 9 节进行验收：

1. **注册登录**
   - 访问应用首页
   - 点击 "Register" 注册新用户
   - 使用新账号登录

2. **创建卡片**
   - 点击 "My Cards"
   - 创建 10 张卡片，其中 3 张包含 `jp` 标签
   - 验证卡片列表正确显示

3. **复习功能**
   - 点击 "Review"
   - 对 3 张卡片分别打分：5、3、0
   - 验证间隔算法生效（不同分数产生不同的复习间隔）

4. **统计功能**
   - 点击 "Dashboard"
   - 查看统计：已复习数应为 3，平均分应约为 2.67

5. **实时同步**
   - 打开两个浏览器标签页（都登录同一账号）
   - 在标签页 A 提交复习
   - 验证标签页 B 的统计自动刷新（无需手动刷新）
   - 查看右上角的 "Live" 指示器

## 架构说明

### 核心组件

1. **认证系统**
   - PBKDF2 密码哈希（100,000 次迭代）
   - KV Session 存储（7 天过期）
   - HttpOnly + SameSite Cookie

2. **数据库 Schema**
   - `users`: 用户信息
   - `cards`: 学习卡片
   - `sr_state`: 间隔重复状态
   - `review_log`: 复习历史

3. **SM-2 算法**
   - 初始 EF: 2.5
   - 失败（grade < 3）：重置间隔为 1 天，EF 减 0.2
   - 成功（grade >= 3）：根据 reps 递增间隔，EF 随 grade 调整
   - EF 范围：1.3 - 2.8

4. **实时同步**
   - Durable Object 管理每个用户的连接
   - Server-Sent Events (SSE) 推送更新
   - 自动重连机制

### API 端点

- `POST /api/register` - 用户注册
- `POST /api/login` - 用户登录
- `POST /api/logout` - 用户登出
- `GET /api/me` - 获取当前用户
- `GET /api/cards` - 获取卡片列表（支持搜索、分页）
- `POST /api/cards` - 创建卡片
- `PUT /api/cards/:id` - 更新卡片
- `DELETE /api/cards/:id` - 删除卡片
- `GET /api/review/next` - 获取下一张待复习卡片
- `POST /api/review/submit` - 提交复习评分
- `GET /api/realtime` - SSE 实时连接
- `GET /api/stats` - 获取统计数据

## 安全特性

1. **SQL 注入防护**: 所有查询使用参数化语句
2. **密码安全**: PBKDF2 哈希，盐值使用用户名
3. **输入验证**:
   - front/back <= 2000 字符
   - tags <= 200 字符
   - username/password <= 128 字符
4. **会话安全**: HttpOnly + SameSite Cookie
5. **认证保护**: 所有 API（除注册/登录）需要认证

## 故障排查

### 数据库未初始化
- 确保首次访问时自动执行了建表语句
- 检查 Wrangler 日志：`wrangler tail`

### SSE 连接失败
- 检查浏览器控制台是否有 CORS 错误
- 验证 Durable Object 正确绑定

### 登录失败
- 清除浏览器 Cookie
- 检查密码哈希逻辑（盐值必须一致）

## 性能优化建议

1. **索引优化**: 已创建关键索引
   - `cards(user_id)`
   - `sr_state(user_id, due_at)`
   - `review_log(user_id, reviewed_at)`

2. **缓存策略**:
   - 静态 HTML 可添加 Cache-Control
   - 考虑使用 KV 缓存热门统计数据

3. **连接管理**:
   - Durable Object 自动清理失效连接
   - SSE 连接支持自动重连

## 扩展建议

1. **导出功能**: 使用 R2 存储导出的备份文件
2. **标签管理**: 添加标签自动补全和层级结构
3. **学习曲线**: 使用 Canvas 绘制复习进度图表
4. **移动端优化**: 添加 PWA 支持和触摸手势
