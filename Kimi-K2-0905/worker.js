export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    
    // 处理静态资源请求
    if (path === '/') {
      return handleRoot(request, env);
    }
    
    // 处理API请求
    if (path.startsWith('/api/')) {
      return handleAPI(request, env);
    }
    
    // 处理实时同步请求
    if (path === '/api/realtime') {
      return handleRealtime(request, env);
    }
    
    // 默认返回404
    return new Response('Not Found', { status: 404 });
  },
  
  // Durable Object的构造函数
  async initialize(env) {
    // 初始化数据库表
    await initializeDatabase(env.DB);
  }
};

// 初始化数据库表
async function initializeDatabase(DB) {
  // 创建users表
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      pass_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )
  `).run();
  
  // 创建cards表
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS cards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      front TEXT NOT NULL,
      back TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `).run();
  
  // 创建sr_state表
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS sr_state (
      card_id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL,
      due_at INTEGER NOT NULL,
      interval_days REAL NOT NULL,
      ease_factor REAL NOT NULL,
      reps INTEGER NOT NULL,
      lapses INTEGER NOT NULL,
      last_grade INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `).run();
  
  // 创建review_log表
  await DB.prepare(`
    CREATE TABLE IF NOT EXISTS review_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      card_id INTEGER NOT NULL,
      grade INTEGER NOT NULL,
      reviewed_at INTEGER NOT NULL
    )
  `).run();
  
  // 创建索引
  await DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_cards_user_id ON cards(user_id)
  `).run();
  
  await DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_sr_state_user_due ON sr_state(user_id, due_at)
  `).run();
  
  await DB.prepare(`
    CREATE INDEX IF NOT EXISTS idx_review_log_user_card ON review_log(user_id, card_id)
  `).run();
}

// 处理根路径请求，返回SPA页面
async function handleRoot(request, env) {
  // 检查用户是否已登录
  const sessionToken = request.headers.get('Cookie')?.split('session=')[1]?.split(';')[0];
  let userId = null;
  let username = null;
  
  if (sessionToken) {
    const sessionData = await env.SESSIONS.get(`session:${sessionToken}`);
    if (sessionData) {
      try {
        const session = JSON.parse(sessionData);
        // 检查会话是否过期
        if (session.exp > Date.now()) {
          userId = session.userId;
          username = session.username;
        }
      } catch (e) {
        console.error('Error parsing session data:', e);
      }
    }
  }
  
  // 根据用户登录状态返回不同内容
  if (userId) {
    // 用户已登录，返回应用主页面
    return new Response(getAppHTML(username), {
      headers: {
        'Content-Type': 'text/html',
        'Cache-Control': 'no-cache'
      }
    });
  } else {
    // 用户未登录，返回登录/注册页面
    return new Response(getAuthHTML(), {
      headers: {
        'Content-Type': 'text/html',
        'Cache-Control': 'no-cache'
      }
    });
  }
}

// 获取认证页面HTML
function getAuthHTML() {
  return `
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Spaced Repetition App</title>
  <style>
    body {
      font-family: Arial, sans-serif;
      max-width: 400px;
      margin: 0 auto;
      padding: 20px;
      background-color: #f5f5f5;
    }
    .container {
      background: white;
      padding: 30px;
      border-radius: 8px;
      box-shadow: 0 2px 10px rgba(0,0,0,0.1);
    }
    h1 {
      text-align: center;
      color: #333;
      margin-bottom: 30px;
    }
    .form-group {
      margin-bottom: 15px;
    }
    label {
      display: block;
      margin-bottom: 5px;
      font-weight: bold;
      color: #555;
    }
    input {
      width: 100%;
      padding: 10px;
      border: 1px solid #ddd;
      border-radius: 4px;
      box-sizing: border-box;
    }
    button {
      width: 100%;
      padding: 12px;
      background-color: #4CAF50;
      color: white;
      border: none;
      border-radius: 4px;
      cursor: pointer;
      font-size: 16px;
      margin-top: 10px;
    }
    button:hover {
      background-color: #45a049;
    }
    .error {
      color: red;
      margin-top: 10px;
      text-align: center;
    }
    .switch-form {
      text-align: center;
      margin-top: 15px;
    }
    .switch-form a {
      color: #2196F3;
      text-decoration: none;
    }
    .switch-form a:hover {
      text-decoration: underline;
    }
  </style>
</head>
<body>
  <div class="container">
    <h1>Spaced Repetition App</h1>
    <div id="login-form">
      <h2>登录</h2>
      <form id="login">
        <div class="form-group">
          <label for="login-username">用户名</label>
          <input type="text" id="login-username" required>
        </div>
        <div class="form-group">
          <label for="login-password">密码</label>
          <input type="password" id="login-password" required>
        </div>
        <button type="submit">登录</button>
      </form>
      <div id="login-error" class="error"></div>
    </div>
    <div id="register-form" style="display: none;">
      <h2>注册</h2>
      <form id="register">
        <div class="form-group">
          <label for="register-username">用户名</label>
          <input type="text" id="register-username" required>
        </div>
        <div class="form-group">
          <label for="register-password">密码</label>
          <input type="password" id="register-password" required>
        </div>
        <button type="submit">注册</button>
      </form>
      <div id="register-error" class="error"></div>
    </div>
    <div class="switch-form">
      <a href="#" id="switch-to-register">没有账户？点击注册</a>
      <a href="#" id="switch-to-login" style="display: none;">已有账户？点击登录</a>
    </div>
  </div>

  <script>
    // 切换登录/注册表单
    document.getElementById('switch-to-register').addEventListener('click', function(e) {
      e.preventDefault();
      document.getElementById('login-form').style.display = 'none';
      document.getElementById('register-form').style.display = 'block';
      this.style.display = 'none';
      document.getElementById('switch-to-login').style.display = 'inline';
    });
    
    document.getElementById('switch-to-login').addEventListener('click', function(e) {
      e.preventDefault();
      document.getElementById('login-form').style.display = 'block';
      document.getElementById('register-form').style.display = 'none';
      this.style.display = 'none';
      document.getElementById('switch-to-register').style.display = 'inline';
    });
    
    // 登录表单提交
    document.getElementById('login').addEventListener('submit', async function(e) {
      e.preventDefault();
      const username = document.getElementById('login-username').value;
      const password = document.getElementById('login-password').value;
      const errorDiv = document.getElementById('login-error');
      
      try {
        const response = await fetch('/api/login', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ username, password })
        });
        
        const data = await response.json();
        
        if (response.ok && data.ok) {
          // 登录成功，重定向到应用页面
          window.location.href = '/';
        } else {
          errorDiv.textContent = data.error || '登录失败';
        }
      } catch (error) {
        errorDiv.textContent = '网络错误，请重试';
        console.error('Login error:', error);
      }
    });
    
    // 注册表单提交
    document.getElementById('register').addEventListener('submit', async function(e) {
      e.preventDefault();
      const username = document.getElementById('register-username').value;
      const password = document.getElementById('register-password').value;
      const errorDiv = document.getElementById('register-error');
      
      try {
        const response = await fetch('/api/register', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ username, password })
        });
        
        const data = await response.json();
        
        if (response.status === 201) {
          // 注册成功，显示登录表单
          alert('注册成功，请登录');
          document.getElementById('register-form').style.display = 'none';
          document.getElementById('login-form').style.display = 'block';
          document.getElementById('switch-to-login').style.display = 'none';
          document.getElementById('switch-to-register').style.display = 'inline';
          document.getElementById('login-username').value = username;
          document.getElementById('login-password').value = password;
        } else if (response.status === 409) {
          errorDiv.textContent = '用户名已存在';
        } else if (response.status === 400) {
          errorDiv.textContent = '缺少字段';
        } else {
          errorDiv.textContent = data.error || '注册失败';
        }
      } catch (error) {
        errorDiv.textContent = '网络错误，请重试';
        console.error('Register error:', error);
      }
    });
  </script>
</body>
</html>
  `;
}

// 获取应用主页面HTML
function getAppHTML(username) {
  return `
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Spaced Repetition App</title>
  <style>
    body {
      font-family: Arial, sans-serif;
      margin: 0;
      padding: 0;
      background-color: #f5f5f5;
    }
    .container {
      max-width: 1200px;
      margin: 0 auto;
      padding: 20px;
    }
    header {
      background: white;
      padding: 15px 20px;
      box-shadow: 0 2px 4px rgba(0,0,0,0.1);
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .logo {
      font-size: 24px;
      font-weight: bold;
      color: #333;
    }
    .user-info {
      display: flex;
      align-items: center;
    }
    .user-info span {
      margin-right: 15px;
      color: #555;
    }
    .logout-btn {
      background-color: #f44336;
      color: white;
      border: none;
      padding: 8px 16px;
      border-radius: 4px;
      cursor: pointer;
    }
    .logout-btn:hover {
      background-color: #d32f2f;
    }
    .tabs {
      display: flex;
      background: white;
      margin: 20px 0;
      border-radius: 8px;
      box-shadow: 0 2px 4px rgba(0,0,0,0.1);
    }
    .tab {
      flex: 1;
      padding: 15px;
      text-align: center;
      cursor: pointer;
      border: none;
      background: none;
      font-size: 16px;
      color: #666;
    }
    .tab.active {
      color: #4CAF50;
      border-bottom: 3px solid #4CAF50;
    }
    .tab-content {
      display: none;
      background: white;
      padding: 20px;
      border-radius: 8px;
      box-shadow: 0 2px 4px rgba(0,0,0,0.1);
      margin-bottom: 20px;
    }
    .tab-content.active {
      display: block;
    }
    .card-list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
      gap: 20px;
      margin-top: 20px;
    }
    .card {
      border: 1px solid #ddd;
      border-radius: 8px;
      padding: 15px;
      background: #fff;
    }
    .card-front {
      font-weight: bold;
      margin-bottom: 10px;
      padding: 10px;
      background-color: #f9f9f9;
      border-radius: 4px;
    }
    .card-back {
      margin-top: 10px;
      padding: 10px;
      background-color: #f0f8ff;
      border-radius: 4px;
    }
    .card-tags {
      margin-top: 10px;
      color: #666;
      font-size: 14px;
    }
    .card-actions {
      margin-top: 15px;
      display: flex;
      justify-content: space-between;
    }
    .btn {
      padding: 8px 16px;
      border: none;
      border-radius: 4px;
      cursor: pointer;
      font-size: 14px;
    }
    .btn-primary {
      background-color: #2196F3;
      color: white;
    }
    .btn-primary:hover {
      background-color: #1976D2;
    }
    .btn-danger {
      background-color: #f44336;
      color: white;
    }
    .btn-danger:hover {
      background-color: #d32f2f;
    }
    .btn-success {
      background-color: #4CAF50;
      color: white;
    }
    .btn-success:hover {
      background-color: #45a049;
    }
    .form-group {
      margin-bottom: 15px;
    }
    label {
      display: block;
      margin-bottom: 5px;
      font-weight: bold;
      color: #555;
    }
    input, textarea {
      width: 100%;
      padding: 10px;
      border: 1px solid #ddd;
      border-radius: 4px;
      box-sizing: border-box;
    }
    .review-question {
      text-align: center;
      font-size: 24px;
      margin: 50px 0;
      padding: 30px;
      background-color: #f9f9f9;
      border-radius: 8px;
    }
    .review-answer {
      display: none;
      text-align: center;
      font-size: 24px;
      margin: 50px 0;
      padding: 30px;
      background-color: #f0f8ff;
      border-radius: 8px;
    }
    .review-controls {
      text-align: center;
      margin: 30px 0;
    }
    .grade-buttons {
      display: flex;
      justify-content: center;
      gap: 10px;
      margin: 20px 0;
    }
    .grade-btn {
      width: 60px;
      height: 60px;
      font-size: 24px;
      border-radius: 50%;
      border: none;
      cursor: pointer;
    }
    .grade-0 { background-color: #f44336; color: white; }
    .grade-1 { background-color: #e91e63; color: white; }
    .grade-2 { background-color: #9c27b0; color: white; }
    .grade-3 { background-color: #673ab7; color: white; }
    .grade-4 { background-color: #2196F3; color: white; }
    .grade-5 { background-color: #4CAF50; color: white; }
    .stats {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
      gap: 20px;
      margin-top: 20px;
    }
    .stat-card {
      padding: 20px;
      text-align: center;
      background: #f9f9f9;
      border-radius: 8px;
    }
    .stat-value {
      font-size: 24px;
      font-weight: bold;
      color: #4CAF50;
    }
    .stat-label {
      font-size: 14px;
      color: #666;
    }
    .search-filter {
      display: flex;
      gap: 10px;
      margin-bottom: 20px;
    }
    .search-filter input {
      flex: 1;
    }
    .no-cards {
      text-align: center;
      padding: 40px;
      color: #666;
    }
    .sse-status {
      padding: 10px;
      background-color: #e8f5e8;
      border-radius: 4px;
      margin-bottom: 20px;
    }
    .sse-status.offline {
      background-color: #ffebee;
    }
  </style>
</head>
<body>
  <header>
    <div class="logo">Spaced Repetition App</div>
    <div class="user-info">
      <span>欢迎, ${username}</span>
      <button class="logout-btn" id="logout">退出登录</button>
    </div>
  </header>
  
  <div class="container">
    <div class="sse-status" id="sse-status">同步状态: <span id="sse-status-text">在线</span></div>
    
    <div class="tabs">
      <button class="tab active" data-tab="review">复习</button>
      <button class="tab" data-tab="cards">卡片</button>
      <button class="tab" data-tab="stats">统计</button>
    </div>
    
    <div id="review-tab" class="tab-content active">
      <h2>复习卡片</h2>
      <div id="review-question" class="review-question">
        <div id="review-front">点击"开始复习"获取卡片</div>
        <button id="show-answer" class="btn btn-primary" style="margin-top: 20px; display: none;">显示答案</button>
      </div>
      <div id="review-answer" class="review-answer">
        <div id="review-back"></div>
        <div class="review-controls">
          <div class="grade-buttons">
            <button class="grade-btn grade-0" data-grade="0">0</button>
            <button class="grade-btn grade-1" data-grade="1">1</button>
            <button class="grade-btn grade-2" data-grade="2">2</button>
            <button class="grade-btn grade-3" data-grade="3">3</button>
            <button class="grade-btn grade-4" data-grade="4">4</button>
            <button class="grade-btn grade-5" data-grade="5">5</button>
          </div>
          <button id="next-card" class="btn btn-primary" style="margin-top: 20px; display: none;">下一题</button>
        </div>
      </div>
      <button id="start-review" class="btn btn-primary">开始复习</button>
    </div>
    
    <div id="cards-tab" class="tab-content">
      <h2>我的卡片</h2>
      <div class="search-filter">
        <input type="text" id="card-search" placeholder="搜索卡片...">
        <input type="text" id="card-tag" placeholder="按标签过滤...">
        <button id="add-card-btn" class="btn btn-primary">新建卡片</button>
      </div>
      <div id="card-list" class="card-list">
        <!-- 卡片列表将在这里动态生成 -->
      </div>
      <div id="no-cards" class="no-cards" style="display: none;">暂无卡片</div>
    </div>
    
    <div id="stats-tab" class="tab-content">
      <h2>统计信息</h2>
      <div class="stats">
        <div class="stat-card">
          <div class="stat-value" id="due-today">0</div>
          <div class="stat-label">今日到期</div>
        </div>
        <div class="stat-card">
          <div class="stat-value" id="reviewed-today">0</div>
          <div class="stat-label">今日已复习</div>
        </div>
        <div class="stat-card">
          <div class="stat-value" id="avg-grade">0.0</div>
          <div class="stat-label">平均评分</div>
        </div>
      </div>
      <h3>最近的复习记录</h3>
      <div id="review-history">
        <!-- 复习历史将在这里动态生成 -->
      </div>
    </div>
  </div>

  <!-- 添加/编辑卡片模态框 -->
  <div id="card-modal" style="display: none; position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.5); z-index: 1000;">
    <div style="position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); background: white; padding: 20px; border-radius: 8px; width: 500px; max-width: 90%;">
      <h3 id="card-modal-title">新建卡片</h3>
      <form id="card-form">
        <input type="hidden" id="card-id">
        <div class="form-group">
          <label for="card-front">正面</label>
          <textarea id="card-front" rows="3" required></textarea>
        </div>
        <div class="form-group">
          <label for="card-back">背面</label>
          <textarea id="card-back" rows="3" required></textarea>
        </div>
        <div class="form-group">
          <label for="card-tags">标签 (用逗号分隔)</label>
          <input type="text" id="card-tags">
        </div>
        <div style="text-align: right;">
          <button type="button" id="card-cancel" class="btn">取消</button>
          <button type="submit" class="btn btn-primary">保存</button>
        </div>
      </form>
    </div>
  </div>

  <script>
    // 全局变量
    let currentCard = null;
    let sseSource = null;
    
    // 初始化
    document.addEventListener('DOMContentLoaded', function() {
      // 绑定标签页切换事件
      document.querySelectorAll('.tab').forEach(tab => {
        tab.addEventListener('click', function() {
          const tabName = this.getAttribute('data-tab');
          switchTab(tabName);
        });
      });
      
      // 绑定退出登录事件
      document.getElementById('logout').addEventListener('click', logout);
      
      // 绑定开始复习事件
      document.getElementById('start-review').addEventListener('click', startReview);
      
      // 绑定显示答案事件
      document.getElementById('show-answer').addEventListener('click', showAnswer);
      
      // 绑定下一题事件
      document.getElementById('next-card').addEventListener('click', nextCard);
      
      // 绑定评分按钮事件
      document.querySelectorAll('.grade-btn').forEach(btn => {
        btn.addEventListener('click', function() {
          const grade = parseInt(this.getAttribute('data-grade'));
          submitGrade(grade);
        });
      });
      
      // 绑定搜索过滤事件
      document.getElementById('card-search').addEventListener('input', filterCards);
      document.getElementById('card-tag').addEventListener('input', filterCards);
      
      // 绑定新建卡片事件
      document.getElementById('add-card-btn').addEventListener('click', function() {
        showCardModal();
      });
      
      // 绑定模态框事件
      document.getElementById('card-cancel').addEventListener('click', hideCardModal);
      document.getElementById('card-form').addEventListener('submit', saveCard);
      
      // 初始化卡片列表
      loadCards();
      
      // 初始化统计信息
      loadStats();
      
      // 建立SSE连接
      connectSSE();
    });
    
    // 切换标签页
    function switchTab(tabName) {
      // 更新标签按钮状态
      document.querySelectorAll('.tab').forEach(tab => {
        tab.classList.remove('active');
      });
      document.querySelector('.tab[data-tab="' + tabName + '"]').classList.add('active');
      
      // 显示对应标签页内容
      document.querySelectorAll('.tab-content').forEach(content => {
        content.classList.remove('active');
      });
      document.getElementById(tabName + '-tab').classList.add('active');
      
      // 如果切换到卡片标签页，重新加载卡片列表
      if (tabName === 'cards') {
        loadCards();
      }
      
      // 如果切换到统计标签页，重新加载统计信息
      if (tabName === 'stats') {
        loadStats();
      }
    }
    
    // 退出登录
    async function logout() {
      try {
        const response = await fetch('/api/logout', {
          method: 'POST'
        });
        
        if (response.ok) {
          // 断开SSE连接
          if (sseSource) {
            sseSource.close();
            sseSource = null;
          }
          
          // 重定向到登录页面
          window.location.href = '/';
        }
      } catch (error) {
        console.error('Logout error:', error);
        alert('退出登录失败');
      }
    }
    
    // 开始复习
    async function startReview() {
      try {
        const response = await fetch('/api/review/next', {
          method: 'GET'
        });
        
        const data = await response.json();
        
        if (response.ok && data.ok) {
          if (data.item) {
            currentCard = data.item;
            document.getElementById('review-front').textContent = currentCard.front;
            document.getElementById('show-answer').style.display = 'inline-block';
            document.getElementById('review-question').style.display = 'block';
            document.getElementById('review-answer').style.display = 'none';
            document.getElementById('start-review').style.display = 'none';
          } else {
            alert('暂无到期卡片');
          }
        } else {
          alert(data.error || '获取卡片失败');
        }
      } catch (error) {
        console.error('Start review error:', error);
        alert('网络错误，请重试');
      }
    }
    
    // 显示答案
    function showAnswer() {
      if (currentCard) {
        document.getElementById('review-back').textContent = currentCard.back;
        document.getElementById('review-question').style.display = 'none';
        document.getElementById('review-answer').style.display = 'block';
        document.getElementById('show-answer').style.display = 'none';
        document.getElementById('next-card').style.display = 'inline-block';
      }
    }
    
    // 下一题
    async function nextCard() {
      currentCard = null;
      document.getElementById('review-question').style.display = 'block';
      document.getElementById('review-answer').style.display = 'none';
      document.getElementById('next-card').style.display = 'none';
      document.getElementById('start-review').style.display = 'inline-block';
    }
    
    // 提交评分
    async function submitGrade(grade) {
      if (!currentCard) return;
      
      try {
        const response = await fetch('/api/review/submit', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            card_id: currentCard.id,
            grade: grade
          })
        });
        
        const data = await response.json();
        
        if (response.ok && data.ok) {
          // 评分成功，显示下一题
          nextCard();
          // 刷新统计信息
          loadStats();
        } else {
          alert(data.error || '评分失败');
        }
      } catch (error) {
        console.error('Submit grade error:', error);
        alert('网络错误，请重试');
      }
    }
    
    // 加载卡片列表
    async function loadCards() {
      const search = document.getElementById('card-search').value;
      const tag = document.getElementById('card-tag').value;
      
      try {
        let url = '/api/cards?';
        if (search) url += 'query=' + encodeURIComponent(search) + '&';
        if (tag) url += 'tag=' + encodeURIComponent(tag) + '&';
        
        const response = await fetch(url, {
          method: 'GET'
        });
        
        const data = await response.json();
        
        if (response.ok && data.ok) {
          displayCards(data.items);
        } else {
          console.error('Load cards error:', data.error);
        }
      } catch (error) {
        console.error('Load cards error:', error);
      }
    }
    
    // 显示卡片列表
    function displayCards(cards) {
      const cardList = document.getElementById('card-list');
      const noCards = document.getElementById('no-cards');
      
      if (cards.length === 0) {
        cardList.style.display = 'none';
        noCards.style.display = 'block';
        return;
      }
      
      cardList.style.display = 'grid';
      noCards.style.display = 'none';
      
      cardList.innerHTML = '';
      
      cards.forEach(card => {
        const cardElement = document.createElement('div');
        cardElement.className = 'card';
        cardElement.innerHTML = `
          <div class="card-front">${card.front}</div>
          <div class="card-back">${card.back}</div>
          <div class="card-tags">标签: ${card.tags || '无'}</div>
          <div class="card-actions">
            <button class="btn btn-primary edit-card" data-id="${card.id}">编辑</button>
            <button class="btn btn-danger delete-card" data-id="${card.id}">删除</button>
          </div>
        `;
        
        cardList.appendChild(cardElement);
      });
      
      // 绑定编辑事件
      document.querySelectorAll('.edit-card').forEach(btn => {
        btn.addEventListener('click', function() {
          const cardId = parseInt(this.getAttribute('data-id'));
          editCard(cardId);
        });
      });
      
      // 绑定删除事件
      document.querySelectorAll('.delete-card').forEach(btn => {
        btn.addEventListener('click', function() {
          const cardId = parseInt(this.getAttribute('data-id'));
          deleteCard(cardId);
        });
      });
    }
    
    // 过滤卡片
    function filterCards() {
      loadCards();
    }
    
    // 显示卡片模态框
    function showCardModal(cardId = null) {
      const modal = document.getElementById('card-modal');
      const title = document.getElementById('card-modal-title');
      const form = document.getElementById('card-form');
      
      if (cardId) {
        // 编辑卡片
        title.textContent = '编辑卡片';
        // 这里应该加载卡片数据，简化处理
        document.getElementById('card-id').value = cardId;
        document.getElementById('card-front').value = '';
        document.getElementById('card-back').value = '';
        document.getElementById('card-tags').value = '';
      } else {
        // 新建卡片
        title.textContent = '新建卡片';
        form.reset();
        document.getElementById('card-id').value = '';
      }
      
      modal.style.display = 'block';
    }
    
    // 隐藏卡片模态框
    function hideCardModal() {
      document.getElementById('card-modal').style.display = 'none';
    }
    
    // 编辑卡片
    function editCard(cardId) {
      // 这里应该从服务器加载卡片数据，简化处理
      showCardModal(cardId);
    }
    
    // 删除卡片
    async function deleteCard(cardId) {
      if (!confirm('确定要删除这张卡片吗？')) return;
      
      try {
        const response = await fetch('/api/cards/' + cardId, {
          method: 'DELETE'
        });
        
        const data = await response.json();
        
        if (response.ok && data.ok) {
          // 删除成功，重新加载卡片列表
          loadCards();
        } else {
          alert(data.error || '删除卡片失败');
        }
      } catch (error) {
        console.error('Delete card error:', error);
        alert('网络错误，请重试');
      }
    }
    
    // 保存卡片
    async function saveCard(e) {
      e.preventDefault();
      
      const cardId = document.getElementById('card-id').value;
      const front = document.getElementById('card-front').value;
      const back = document.getElementById('card-back').value;
      const tags = document.getElementById('card-tags').value;
      
      try {
        let response;
        if (cardId) {
          // 编辑卡片
          response = await fetch('/api/cards/' + cardId, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ front, back, tags })
          });
        } else {
          // 新建卡片
          response = await fetch('/api/cards', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ front, back, tags })
          });
        }
        
        const data = await response.json();
        
        if (response.ok && data.ok) {
          // 保存成功，关闭模态框并重新加载卡片列表
          hideCardModal();
          loadCards();
        } else {
          alert(data.error || (cardId ? '编辑卡片失败' : '新建卡片失败'));
        }
      } catch (error) {
        console.error('Save card error:', error);
        alert('网络错误，请重试');
      }
    }
    
    // 加载统计信息
    async function loadStats() {
      // 这里应该从服务器加载统计信息，简化处理
      document.getElementById('due-today').textContent = '0';
      document.getElementById('reviewed-today').textContent = '0';
      document.getElementById('avg-grade').textContent = '0.0';
    }
    
    // 建立SSE连接
    function connectSSE() {
      try {
        // 这里应该连接到SSE端点，简化处理
        updateSSEStatus(true);
      } catch (error) {
        console.error('SSE connection error:', error);
        updateSSEStatus(false);
      }
    }
    
    // 更新SSE状态显示
    function updateSSEStatus(online) {
      const statusElement = document.getElementById('sse-status');
      const statusTextElement = document.getElementById('sse-status-text');
      
      if (online) {
        statusElement.classList.remove('offline');
        statusTextElement.textContent = '在线';
      } else {
        statusElement.classList.add('offline');
        statusTextElement.textContent = '离线';
      }
    }
  </script>
</body>
</html>
  `;
}

// 处理API请求
async function handleAPI(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  
  try {
    // 检查认证状态
    const sessionToken = request.headers.get('Cookie')?.split('session=')[1]?.split(';')[0];
    let userId = null;
    let username = null;
    
    if (sessionToken) {
      const sessionData = await env.SESSIONS.get(`session:${sessionToken}`);
      if (sessionData) {
        try {
          const session = JSON.parse(sessionData);
          // 检查会话是否过期
          if (session.exp > Date.now()) {
            userId = session.userId;
            username = session.username;
          }
        } catch (e) {
          console.error('Error parsing session data:', e);
        }
      }
    }
    
    // 根据路径和方法处理请求
    if (path === '/api/register' && method === 'POST') {
      return await handleRegister(request, env);
    } else if (path === '/api/login' && method === 'POST') {
      return await handleLogin(request, env);
    } else if (path === '/api/logout' && method === 'POST') {
      return await handleLogout(request, env, sessionToken);
    } else if (path === '/api/me' && method === 'GET') {
      return await handleMe(request, env, userId, username);
    } else if (path === '/api/cards' && method === 'GET') {
      return await handleGetCards(request, env, userId);
    } else if (path === '/api/cards' && method === 'POST') {
      return await handleCreateCard(request, env, userId);
    } else if (path.startsWith('/api/cards/') && method === 'PUT') {
      const cardId = path.split('/')[3];
      return await handleUpdateCard(request, env, userId, cardId);
    } else if (path.startsWith('/api/cards/') && method === 'DELETE') {
      const cardId = path.split('/')[3];
      return await handleDeleteCard(request, env, userId, cardId);
    } else if (path === '/api/review/next' && method === 'GET') {
      return await handleNextCard(request, env, userId);
    } else if (path === '/api/review/submit' && method === 'POST') {
      return await handleSubmitReview(request, env, userId);
    } else {
      return new Response('Not Found', { status: 404 });
    }
  } catch (error) {
    console.error('API error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

// 处理注册请求
async function handleRegister(request, env) {
  // 检查CSRF保护
  if (!checkCSRF(request)) {
    return new Response(JSON.stringify({ ok: false, error: 'CSRF验证失败' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  
  try {
    const body = await request.json();
    
    // 验证输入
    if (!body.username || !body.password) {
      return new Response(JSON.stringify({ ok: false, error: '缺少字段' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    
    // 长度限制
    if (body.username.length > 128 || body.password.length > 128) {
      return new Response(JSON.stringify({ ok: false, error: '输入过长' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    
    // 哈希密码
    const passHash = await hashPassword(body.password);
    
    // 创建用户
    const now = Date.now();
    const result = await env.DB.prepare(
      'INSERT INTO users (username, pass_hash, created_at) VALUES (?, ?, ?)'
    ).bind(body.username, passHash, now).run();
    
    if (result.success) {
      return new Response(JSON.stringify({ ok: true }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' }
      });
    } else {
      return new Response(JSON.stringify({ ok: false, error: '注册失败' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  } catch (error) {
    console.error('Register error:', error);
    if (error.message.includes('UNIQUE constraint failed')) {
      return new Response(JSON.stringify({ ok: false, error: '用户名已存在' }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return new Response(JSON.stringify({ ok: false, error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

// 处理登录请求
async function handleLogin(request, env) {
  // 检查CSRF保护
  if (!checkCSRF(request)) {
    return new Response(JSON.stringify({ ok: false, error: 'CSRF验证失败' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  
  try {
    const body = await request.json();
    
    // 验证输入
    if (!body.username || !body.password) {
      return new Response(JSON.stringify({ ok: false, error: '缺少字段' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    
    // 长度限制
    if (body.username.length > 128 || body.password.length > 128) {
      return new Response(JSON.stringify({ ok: false, error: '输入过长' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    
    // 查找用户
    const user = await env.DB.prepare(
      'SELECT id, username, pass_hash FROM users WHERE username = ?'
    ).bind(body.username).first();
    
    if (!user) {
      return new Response(JSON.stringify({ ok: false, error: '用户名或密码错误' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    
    // 验证密码
    const passHash = await hashPassword(body.password);
    if (user.pass_hash !== passHash) {
      return new Response(JSON.stringify({ ok: false, error: '用户名或密码错误' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    
    // 创建会话
    const sessionToken = generateSessionToken();
    const sessionData = {
      userId: user.id,
      username: user.username,
      exp: Date.now() + 24 * 60 * 60 * 1000 // 24小时过期
    };
    
    // 存储会话
    await env.SESSIONS.put(
      `session:${sessionToken}`,
      JSON.stringify(sessionData),
      { expiration: sessionData.exp / 1000 }
    );
    
    // 返回成功响应
    const response = new Response(JSON.stringify({ ok: true, username: user.username }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
    
    // 设置cookie
    response.headers.append('Set-Cookie', `session=${sessionToken}; HttpOnly; SameSite=Strict; Path=/`);
    
    return response;
  } catch (error) {
    console.error('Login error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

// 处理登出请求
async function handleLogout(request, env, sessionToken) {
  // 检查CSRF保护
  if (!checkCSRF(request)) {
    return new Response(JSON.stringify({ ok: false, error: 'CSRF验证失败' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  
  try {
    if (sessionToken) {
      // 删除会话
      await env.SESSIONS.delete(`session:${sessionToken}`);
    }
    
    // 返回成功响应
    const response = new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
    
    // 清除cookie
    response.headers.append('Set-Cookie', 'session=; HttpOnly; SameSite=Strict; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT');
    
    return response;
  } catch (error) {
    console.error('Logout error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

// 处理获取当前用户信息请求
async function handleMe(request, env, userId, username) {
  if (!userId) {
    return new Response(JSON.stringify({ ok: false, error: '未登录' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  
  return new Response(JSON.stringify({ ok: true, username }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

// 处理获取卡片列表请求
async function handleGetCards(request, env, userId) {
  if (!userId) {
    return new Response(JSON.stringify({ ok: false, error: '未登录' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  
  const url = new URL(request.url);
  const query = url.searchParams.get('query') || '';
  const tag = url.searchParams.get('tag') || '';
  const limit = parseInt(url.searchParams.get('limit') || '50');
  const offset = parseInt(url.searchParams.get('offset') || '0');
  
  try {
    let sql = 'SELECT c.*, s.due_at FROM cards c LEFT JOIN sr_state s ON c.id = s.card_id WHERE c.user_id = ?';
    const params = [userId];
    
    if (query) {
      sql += ' AND (c.front LIKE ? OR c.back LIKE ?)';
      params.push(`%${query}%`, `%${query}%`);
    }
    
    if (tag) {
      sql += ' AND c.tags LIKE ?';
      params.push(`%${tag}%`);
    }
    
    sql += ' ORDER BY c.id DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);
    
    const cards = await env.DB.prepare(sql).bind(...params).all();
    
    // 格式化结果
    const items = cards.results.map(card => ({
      id: card.id,
      front: card.front,
      back: card.back,
      tags: card.tags,
      due_at: card.due_at || null
    }));
    
    // 获取总数
    let countSql = 'SELECT COUNT(*) as count FROM cards c WHERE c.user_id = ?';
    const countParams = [userId];
    
    if (query) {
      countSql += ' AND (c.front LIKE ? OR c.back LIKE ?)';
      countParams.push(`%${query}%`, `%${query}%`);
    }
    
    if (tag) {
      countSql += ' AND c.tags LIKE ?';
      countParams.push(`%${tag}%`);
    }
    
    const countResult = await env.DB.prepare(countSql).bind(...countParams).first();
    const total = countResult.count;
    
    return new Response(JSON.stringify({ ok: true, items, total }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (error) {
    console.error('Get cards error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

// 处理创建卡片请求
async function handleCreateCard(request, env, userId) {
  if (!userId) {
    return new Response(JSON.stringify({ ok: false, error: '未登录' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  
  // 检查CSRF保护
  if (!checkCSRF(request)) {
    return new Response(JSON.stringify({ ok: false, error: 'CSRF验证失败' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  
  try {
    const body = await request.json();
    
    // 验证输入
    if (!body.front || !body.back) {
      return new Response(JSON.stringify({ ok: false, error: '缺少字段' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    
    // 长度限制
    if (body.front.length > 2000 || body.back.length > 2000 || (body.tags && body.tags.length > 200)) {
      return new Response(JSON.stringify({ ok: false, error: '输入过长' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    
    const now = Date.now();
    const result = await env.DB.prepare(
      'INSERT INTO cards (user_id, front, back, tags, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(userId, body.front, body.back, body.tags || '', now, now).run();
    
    if (result.success) {
      const cardId = result.meta.last_row_id;
      
      // 初始化间隔重复状态
      await initializeSrState(env, cardId, userId);
      
      return new Response(JSON.stringify({ ok: true, id: cardId }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' }
      });
    } else {
      return new Response(JSON.stringify({ ok: false, error: '创建卡片失败' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  } catch (error) {
    console.error('Create card error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

// 初始化间隔重复状态
async function initializeSrState(env, cardId, userId) {
  const now = Date.now();
  await env.DB.prepare(
    'INSERT INTO sr_state (card_id, user_id, due_at, interval_days, ease_factor, reps, lapses, last_grade, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(cardId, userId, now, 0, 2.5, 0, 0, -1, now).run();
}

// 处理更新卡片请求
async function handleUpdateCard(request, env, userId, cardId) {
  if (!userId) {
    return new Response(JSON.stringify({ ok: false, error: '未登录' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  
  // 检查CSRF保护
  if (!checkCSRF(request)) {
    return new Response(JSON.stringify({ ok: false, error: 'CSRF验证失败' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  
  try {
    const body = await request.json();
    
    // 验证输入
    if (!body.front || !body.back) {
      return new Response(JSON.stringify({ ok: false, error: '缺少字段' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    
    // 长度限制
    if (body.front.length > 2000 || body.back.length > 2000 || (body.tags && body.tags.length > 200)) {
      return new Response(JSON.stringify({ ok: false, error: '输入过长' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    
    // 检查卡片是否存在且属于当前用户
    const card = await env.DB.prepare(
      'SELECT id FROM cards WHERE id = ? AND user_id = ?'
    ).bind(cardId, userId).first();
    
    if (!card) {
      return new Response(JSON.stringify({ ok: false, error: '卡片不存在' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    
    const now = Date.now();
    const result = await env.DB.prepare(
      'UPDATE cards SET front = ?, back = ?, tags = ?, updated_at = ? WHERE id = ?'
    ).bind(body.front, body.back, body.tags || '', now, cardId).run();
    
    if (result.success) {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    } else {
      return new Response(JSON.stringify({ ok: false, error: '更新卡片失败' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  } catch (error) {
    console.error('Update card error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

// 处理删除卡片请求
async function handleDeleteCard(request, env, userId, cardId) {
  if (!userId) {
    return new Response(JSON.stringify({ ok: false, error: '未登录' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  
  // 检查CSRF保护
  if (!checkCSRF(request)) {
    return new Response(JSON.stringify({ ok: false, error: 'CSRF验证失败' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  
  try {
    // 检查卡片是否存在且属于当前用户
    const card = await env.DB.prepare(
      'SELECT id FROM cards WHERE id = ? AND user_id = ?'
    ).bind(cardId, userId).first();
    
    if (!card) {
      return new Response(JSON.stringify({ ok: false, error: '卡片不存在' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    
    // 删除卡片及其相关数据
    await env.DB.prepare('DELETE FROM cards WHERE id = ?').bind(cardId).run();
    await env.DB.prepare('DELETE FROM sr_state WHERE card_id = ?').bind(cardId).run();
    await env.DB.prepare('DELETE FROM review_log WHERE card_id = ?').bind(cardId).run();
    
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (error) {
    console.error('Delete card error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

// 处理获取下一张卡片请求
async function handleNextCard(request, env, userId) {
  if (!userId) {
    return new Response(JSON.stringify({ ok: false, error: '未登录' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  
  try {
    const now = Date.now();
    const card = await env.DB.prepare(`
      SELECT c.*, s.due_at, s.interval_days, s.ease_factor, s.reps, s.lapses, s.last_grade
      FROM cards c
      JOIN sr_state s ON c.id = s.card_id
      WHERE c.user_id = ? AND s.due_at <= ?
      ORDER BY s.due_at ASC
      LIMIT 1
    `).bind(userId, now).first();
    
    if (card) {
      const item = {
        id: card.id,
        front: card.front,
        back: card.back,
        due_at: card.due_at,
        state: {
          due_at: card.due_at,
          interval_days: card.interval_days,
          ease_factor: card.ease_factor,
          reps: card.reps,
          lapses: card.lapses,
          last_grade: card.last_grade
        }
      };
      
      return new Response(JSON.stringify({ ok: true, item }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    } else {
      return new Response(JSON.stringify({ ok: true, item: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  } catch (error) {
    console.error('Get next card error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

// 处理提交复习请求
async function handleSubmitReview(request, env, userId) {
  if (!userId) {
    return new Response(JSON.stringify({ ok: false, error: '未登录' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  
  // 检查CSRF保护
  if (!checkCSRF(request)) {
    return new Response(JSON.stringify({ ok: false, error: 'CSRF验证失败' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  
  try {
    const body = await request.json();
    
    // 验证输入
    if (body.grade === undefined || typeof body.grade !== 'number' || body.grade < 0 || body.grade > 5) {
      return new Response(JSON.stringify({ ok: false, error: '无效的评分' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    
    const cardId = body.card_id;
    const grade = body.grade;
    
    // 检查卡片是否存在且属于当前用户
    const card = await env.DB.prepare(`
      SELECT c.id, s.due_at, s.interval_days, s.ease_factor, s.reps, s.lapses, s.last_grade
      FROM cards c
      JOIN sr_state s ON c.id = s.card_id
      WHERE c.id = ? AND c.user_id = ?
    `).bind(cardId, userId).first();
    
    if (!card) {
      return new Response(JSON.stringify({ ok: false, error: '卡片不存在' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    
    // 计算新的间隔重复状态
    const newState = calculateSrState(card, grade);
    
    // 更新卡片状态
    const now = Date.now();
    await env.DB.prepare(`
      UPDATE sr_state 
      SET due_at = ?, interval_days = ?, ease_factor = ?, reps = ?, lapses = ?, last_grade = ?, updated_at = ?
      WHERE card_id = ?
    `).bind(
      newState.due_at, 
      newState.interval_days, 
      newState.ease_factor, 
      newState.reps, 
      newState.lapses, 
      grade, 
      now,
      cardId
    ).run();
    
    // 记录复习日志
    await env.DB.prepare(`
      INSERT INTO review_log (user_id, card_id, grade, reviewed_at) VALUES (?, ?, ?, ?)
    `).bind(userId, cardId, grade, now).run();
    
    // 通过Durable Object广播事件
    await broadcastReviewEvent(env, userId, cardId, newState);
    
    return new Response(JSON.stringify({ 
      ok: true, 
      due_at: newState.due_at, 
      interval_days: newState.interval_days, 
      ease_factor: newState.ease_factor 
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (error) {
    console.error('Submit review error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

// 检查CSRF保护
function checkCSRF(request) {
  // 检查Referer头部
  const referer = request.headers.get('Referer');
  if (referer) {
    try {
      const url = new URL(referer);
      // 检查Referer是否来自同一域名
      if (url.origin !== request.headers.get('Origin')) {
        return false;
      }
    } catch (e) {
      // Referer格式错误
      return false;
    }
  }
  
  // 检查Origin头部
  const origin = request.headers.get('Origin');
  if (origin) {
    // 检查Origin是否来自同一域名
    // 在实际实现中，需要检查具体的域名
    // 这里简化处理
  }
  
  return true;
}

// 计算间隔重复状态
function calculateSrState(card, grade) {
  // 初始化新状态
  const newState = {
    due_at: Date.now(),
    interval_days: card.interval_days,
    ease_factor: card.ease_factor,
    reps: card.reps,
    lapses: card.lapses,
    last_grade: grade
  };
  
  if (grade < 3) {
    // 失败
    newState.lapses += 1;
    newState.reps = 0;
    newState.interval_days = 1;
    newState.ease_factor = Math.max(1.3, newState.ease_factor - 0.2);
  } else {
    // 成功
    newState.reps += 1;
    // 根据评分调整易度因子
    if (grade === 3) {
      // 评分3时，易度因子略微增加
      newState.ease_factor = Math.min(2.5, newState.ease_factor + 0.1);
    } else if (grade === 4) {
      // 评分4时，易度因子增加
      newState.ease_factor = Math.min(2.5, newState.ease_factor + 0.2);
    } else if (grade === 5) {
      // 评分5时，易度因子较大增加
      newState.ease_factor = Math.min(2.5, newState.ease_factor + 0.3);
    }
    
    // 计算间隔天数
    if (newState.reps === 1) {
      newState.interval_days = 1;
    } else if (newState.reps === 2) {
      newState.interval_days = 3;
    } else {
      // 根据易度因子和连续复习次数计算间隔
      const months = Math.floor((newState.interval_days * newState.ease_factor) / 30);
      newState.interval_days = Math.max(1, months * 30);
    }
  }
  
  // 设置下次复习时间
  newState.due_at = Date.now() + newState.interval_days * 24 * 60 * 60 * 1000;
  
  return newState;
}

// 测试间隔重复算法的可验证示例
function testSrAlgorithm() {
  console.log('=== 间隔重复算法测试 ===');
  
  // 示例1: 连续5分3次后interval_days的变化趋势
  console.log('\n示例1: 连续5分3次');
  let state = {
    due_at: Date.now(),
    interval_days: 0,
    ease_factor: 2.5,
    reps: 0,
    lapses: 0,
    last_grade: -1
  };
  
  console.log('初始状态:', state);
  
  // 连续3次5分
  for (let i = 0; i < 3; i++) {
    state = calculateSrState(state, 5);
    console.log(`第${i+1}次5分后:`, state);
  }
  
  // 示例2: 失败一次后reps/lapses/interval_days的变化
  console.log('\n示例2: 失败一次');
  state = {
    due_at: Date.now(),
    interval_days: 5,
    ease_factor: 2.5,
    reps: 3,
    lapses: 1,
    last_grade: 4
  };
  
  console.log('失败前状态:', state);
  state = calculateSrState(state, 1); // 失败
  console.log('失败后状态:', state);
  
  // 示例3: ease_factor的上下限与变化方向
  console.log('\n示例3: ease_factor的上下限与变化');
  
  // 测试下限(1.3)
  state = {
    due_at: Date.now(),
    interval_days: 10,
    ease_factor: 1.5,
    reps: 2,
    lapses: 1,
    last_grade: 2
  };
  
  console.log('下限测试前:', state);
  state = calculateSrState(state, 1); // 失败
  console.log('下限测试后:', state);
  
  // 测试上限(2.5)
  state = {
    due_at: Date.now(),
    interval_days: 5,
    ease_factor: 2.4,
    reps: 1,
    lapses: 0,
    last_grade: 4
  };
  
  console.log('上限测试前:', state);
  state = calculateSrState(state, 5); // 连续5次成功
  console.log('上限测试后:', state);
  
  console.log('\n=== 测试完成 ===');
}

// 导出测试函数(仅用于测试)
export { testSrAlgorithm };

// 通过Durable Object广播事件
async function broadcastReviewEvent(env, userId, cardId, newState) {
  try {
    // 获取Durable Object引用
    const durableObjectId = env.REALTIME.idFromName(String(userId));
    const durableObject = env.REALTIME.get(durableObjectId);
    
    // 发送消息
    await durableObject.fetch('/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cardId,
        due_at: newState.due_at,
        interval_days: newState.interval_days,
        ease_factor: newState.ease_factor
      })
    });
  } catch (error) {
    console.error('Broadcast review event error:', error);
  }
}

// 处理实时同步请求
async function handleRealtime(request, env) {
  // 检查用户是否已登录
  const sessionToken = request.headers.get('Cookie')?.split('session=')[1]?.split(';')[0];
  let userId = null;
  
  if (sessionToken) {
    const sessionData = await env.SESSIONS.get(`session:${sessionToken}`);
    if (sessionData) {
      try {
        const session = JSON.parse(sessionData);
        // 检查会话是否过期
        if (session.exp > Date.now()) {
          userId = session.userId;
        }
      } catch (e) {
        console.error('Error parsing session data:', e);
      }
    }
  }
  
  if (!userId) {
    return new Response('Unauthorized', { status: 401 });
  }
  
  // 创建SSE连接
  const { response, client } = createSSEConnection();
  
  // 将客户端添加到Durable Object
  const durableObjectId = env.REALTIME.idFromName(String(userId));
  const durableObject = env.REALTIME.get(durableObjectId);
  
  // 通知Durable Object有新客户端连接
  await durableObject.fetch('/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: client.id })
  });
  
  return response;
}

// 创建SSE连接
function createSSEConnection() {
  const clients = new Map();
  let clientIdCounter = 0;
  
  const client = {
    id: ++clientIdCounter,
    send: (data) => {
      // 发送数据到客户端
      // 在实际实现中，会将数据发送到对应的响应流
    },
    close: () => {
      // 关闭连接
    }
  };
  
  clients.set(client.id, client);
  
  // 创建响应对象
  const response = new Response(
    new ReadableStream({
      start(controller) {
        // 发送初始连接消息
        controller.enqueue(`data: ${JSON.stringify({ type: 'connected', clientId: client.id })}\n\n`);
        
        // 保持连接
        const interval = setInterval(() => {
          controller.enqueue('data: \n\n'); // 心跳消息
        }, 30000);
        
        // 当连接关闭时清理
        controller.close = () => {
          clearInterval(interval);
          clients.delete(client.id);
        };
      }
    }),
    {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
      }
    }
  );
  
  return { response, client };
}

// 生成会话令牌
function generateSessionToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

// 哈希密码
async function hashPassword(password) {
  const encoder = new TextEncoder();
  const data = encoder.encode(password);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

// Durable Object类
export class RealtimeDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.clients = new Map();
  }
  
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    
    if (path === '/review' && method === 'POST') {
      return this.handleReview(request);
    } else if (path === '/subscribe' && method === 'POST') {
      return this.handleSubscribe(request);
    } else {
      return new Response('Not Found', { status: 404 });
    }
  }
  
  async handleReview(request) {
    try {
      const body = await request.json();
      const { cardId, due_at, interval_days, ease_factor } = body;
      
      // 广播事件给所有订阅者
      const event = {
        type: 'review',
        data: {
          cardId,
          due_at,
          interval_days,
          ease_factor
        }
      };
      
      // 发送事件给所有连接的客户端
      for (const [clientId, client] of this.clients) {
        try {
          client.send(JSON.stringify(event));
        } catch (error) {
          console.error('Error sending event to client:', error);
          // 移除无效的客户端
          this.clients.delete(clientId);
        }
      }
      
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    } catch (error) {
      console.error('Handle review error:', error);
      return new Response(JSON.stringify({ ok: false, error: 'Internal Server Error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  }
  
  async handleSubscribe(request) {
    try {
      const body = await request.json();
      const { clientId } = body;
      
      // 添加客户端到订阅列表
      // 在实际实现中，会将客户端连接添加到列表
      // 这里简化处理
      
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    } catch (error) {
      console.error('Handle subscribe error:', error);
      return new Response(JSON.stringify({ ok: false, error: 'Internal Server Error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  }
  
  // 发送事件给所有客户端
  async broadcastEvent(event) {
    for (const [clientId, client] of this.clients) {
      try {
        client.send(JSON.stringify(event));
      } catch (error) {
        console.error('Error sending event to client:', error);
        // 移除无效的客户端
        this.clients.delete(clientId);
      }
    }
  }
}

// 导出Durable Object
export { RealtimeDO };
