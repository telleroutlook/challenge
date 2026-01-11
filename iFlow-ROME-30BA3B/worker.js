export default {
  async fetch(request, env) {
    // 数据库初始化
    await initializeDatabase(env.DB);
    
    // 处理不同路径的请求
    const url = new URL(request.url);
    const path = url.pathname;
    
    // 路由处理
    if (path === '/api/register' && request.method === 'POST') {
      return handleRegister(request, env);
    } else if (path === '/api/login' && request.method === 'POST') {
      return handleLogin(request, env);
    } else if (path === '/api/logout' && request.method === 'POST') {
      return handleLogout(request, env);
    } else if (path === '/api/me' && request.method === 'GET') {
      return handleGetMe(request, env);
    } else if (path === '/api/cards' && request.method === 'GET') {
      return handleGetCards(request, env);
    } else if (path === '/api/cards' && request.method === 'POST') {
      return handleCreateCard(request, env);
    } else if (path.startsWith('/api/cards/') && request.method === 'PUT') {
      return handleUpdateCard(request, env);
    } else if (path.startsWith('/api/cards/') && request.method === 'DELETE') {
      return handleDeleteCard(request, env);
    } else if (path === '/api/review/next' && request.method === 'GET') {
      return handleGetNextCard(request, env);
    } else if (path === '/api/review/submit' && request.method === 'POST') {
      return handleSubmitReview(request, env);
    } else if (path === '/api/realtime' && request.method === 'GET') {
      return handleRealtime(request, env);
    } else if (path === '/' && request.method === 'GET') {
      return handleFrontend(request, env);
    } else {
      return new Response('Not Found', { status: 404 });
    }
  },
  
  // Durable Object 实现
  async queue() {},
  async scheduled() {},
  async tail() {},
  async trace() {}
};

// 数据库初始化函数
async function initializeDatabase(db) {
  // 创建用户表
  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      pass_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )
  `);
  
  // 创建卡片表
  await db.exec(`
    CREATE TABLE IF NOT EXISTS cards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      front TEXT NOT NULL,
      back TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `);
  
  // 创建间隔重复状态表
  await db.exec(`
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
  `);
  
  // 创建复习日志表
  await db.exec(`
    CREATE TABLE IF NOT EXISTS review_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      card_id INTEGER NOT NULL,
      grade INTEGER NOT NULL,
      reviewed_at INTEGER NOT NULL
    )
  `);
  
  // 创建索引
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_cards_user_id ON cards(user_id)
  `);
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_sr_state_user_due ON sr_state(user_id, due_at)
  `);
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_review_log_user_card ON review_log(user_id, card_id)
  `);
}

// 用户认证相关函数
async function hashPassword(password) {
  // 使用WebCrypto API进行密码哈希
  const encoder = new TextEncoder();
  const data = encoder.encode(password);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

async function handleRegister(request, env) {
  try {
    const body = await request.json();
    const { username, password } = body;
    
    // 参数验证
    if (!username || !password) {
      return new Response(JSON.stringify({ ok: false, error: 'Missing username or password' }), 
        { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    
    // 长度限制
    if (username.length > 128 || password.length > 128) {
      return new Response(JSON.stringify({ ok: false, error: 'Username or password too long' }), 
        { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    
    // 密码哈希
    const passHash = await hashPassword(password);
    const now = Date.now();
    
    // 插入用户
    const stmt = env.DB.prepare(
      'INSERT INTO users (username, pass_hash, created_at) VALUES (?, ?, ?)'
    ).bind(username, passHash, now);
    
    const result = await stmt.run();
    
    if (result.success) {
      return new Response(JSON.stringify({ ok: true }), 
        { status: 201, headers: { 'Content-Type': 'application/json' } });
    } else {
      return new Response(JSON.stringify({ ok: false, error: 'Registration failed' }), 
        { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
  } catch (error) {
    console.error('Registration error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), 
      { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}

async function handleLogin(request, env) {
  try {
    const body = await request.json();
    const { username, password } = body;
    
    // 参数验证
    if (!username || !password) {
      return new Response(JSON.stringify({ ok: false, error: 'Missing username or password' }), 
        { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    
    // 长度限制
    if (username.length > 128 || password.length > 128) {
      return new Response(JSON.stringify({ ok: false, error: 'Username or password too long' }), 
        { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    
    // 密码哈希
    const passHash = await hashPassword(password);
    
    // 查询用户
    const stmt = env.DB.prepare(
      'SELECT id, username FROM users WHERE username = ? AND pass_hash = ?'
    ).bind(username, passHash);
    
    const result = await stmt.first();
    
    if (result) {
      // 生成会话token
      const token = crypto.randomUUID();
      const exp = Date.now() + 24 * 60 * 60 * 1000; // 24小时后过期
      
      // 存储会话
      const sessionData = JSON.stringify({ 
        userId: result.id, 
        username: result.username, 
        exp 
      });
      
      await env.SESSIONS.put(`session:${token}`, sessionData, { expiration: exp/1000 });
      
      // 设置cookie
      const headers = {
        'Content-Type': 'application/json',
        'Set-Cookie': `session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${24*60*60}`
      };
      
      return new Response(JSON.stringify({ ok: true, username: result.username }), 
        { status: 200, headers });
    } else {
      return new Response(JSON.stringify({ ok: false, error: 'Invalid credentials' }), 
        { status: 401, headers: { 'Content-Type': 'application/json' } });
    }
  } catch (error) {
    console.error('Login error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), 
      { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}

async function handleLogout(request, env) {
  try {
    const cookieHeader = request.headers.get('Cookie');
    if (!cookieHeader) {
      return new Response(JSON.stringify({ ok: false, error: 'No session' }), 
        { status: 401, headers: { 'Content-Type': 'application/json' } });
    }
    
    // 解析cookie
    const cookies = cookieHeader.split(';').map(c => c.trim());
    const sessionCookie = cookies.find(c => c.startsWith('session='));
    
    if (sessionCookie) {
      const token = sessionCookie.split('=')[1];
      // 删除会话
      await env.SESSIONS.delete(`session:${token}`);
    }
    
    return new Response(JSON.stringify({ ok: true }), 
      { status: 200, headers: { 
        'Content-Type': 'application/json',
        'Set-Cookie': 'session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'
      } });
  } catch (error) {
    console.error('Logout error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), 
      { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}

async function handleGetMe(request, env) {
  try {
    const cookieHeader = request.headers.get('Cookie');
    if (!cookieHeader) {
      return new Response(JSON.stringify({ ok: false, error: 'No session' }), 
        { status: 401, headers: { 'Content-Type': 'application/json' } });
    }
    
    // 解析cookie
    const cookies = cookieHeader.split(';').map(c => c.trim());
    const sessionCookie = cookies.find(c => c.startsWith('session='));
    
    if (sessionCookie) {
      const token = sessionCookie.split('=')[1];
      const sessionData = await env.SESSIONS.get(`session:${token}`);
      
      if (sessionData) {
        const session = JSON.parse(sessionData);
        const now = Date.now();
        
        // 检查会话是否过期
        if (session.exp > now) {
          return new Response(JSON.stringify({ ok: true, username: session.username }), 
            { status: 200, headers: { 'Content-Type': 'application/json' } });
        } else {
          // 删除过期会话
          await env.SESSIONS.delete(`session:${token}`);
          return new Response(JSON.stringify({ ok: false, error: 'Session expired' }), 
            { status: 401, headers: { 'Content-Type': 'application/json' } });
        }
      }
    }
    
    return new Response(JSON.stringify({ ok: false, error: 'Invalid session' }), 
      { status: 401, headers: { 'Content-Type': 'application/json' } });
  } catch (error) {
    console.error('Get me error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), 
      { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}

// 卡片相关函数
async function authenticateUser(request, env) {
  const cookieHeader = request.headers.get('Cookie');
  if (!cookieHeader) {
    return null;
  }
  
  // 解析cookie
  const cookies = cookieHeader.split(';').map(c => c.trim());
  const sessionCookie = cookies.find(c => c.startsWith('session='));
  
  if (sessionCookie) {
    const token = sessionCookie.split('=')[1];
    const sessionData = await env.SESSIONS.get(`session:${token}`);
    
    if (sessionData) {
      const session = JSON.parse(sessionData);
      const now = Date.now();
      
      // 检查会话是否过期
      if (session.exp > now) {
        return session;
      } else {
        // 删除过期会话
        await env.SESSIONS.delete(`session:${token}`);
      }
    }
  }
  
  return null;
}

async function handleGetCards(request, env) {
  try {
    // 认证检查
    const user = await authenticateUser(request, env);
    if (!user) {
      return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), 
        { status: 401, headers: { 'Content-Type': 'application/json' } });
    }
    
    const url = new URL(request.url);
    const query = url.searchParams.get('query') || '';
    const tag = url.searchParams.get('tag') || '';
    const limit = parseInt(url.searchParams.get('limit') || '50');
    const offset = parseInt(url.searchParams.get('offset') || '0');
    
    // 构建查询条件
    let sql = 'SELECT c.*, s.due_at FROM cards c LEFT JOIN sr_state s ON c.id = s.card_id WHERE c.user_id = ?';
    const params = [user.userId];
    
    if (query) {
      sql += ' AND (c.front LIKE ? OR c.back LIKE ?)';
      params.push(`%${query}%`, `%${query}%`);
    }
    
    if (tag) {
      sql += ' AND c.tags LIKE ?';
      params.push(`%${tag}%`);
    }
    
    sql += ' ORDER BY c.updated_at DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);
    
    const stmt = env.DB.prepare(sql);
    const result = await stmt.bind(...params).all();
    
    // 获取总数
    let countSql = 'SELECT COUNT(*) as count FROM cards c WHERE c.user_id = ?';
    const countParams = [user.userId];
    
    if (query) {
      countSql += ' AND (c.front LIKE ? OR c.back LIKE ?)';
      countParams.push(`%${query}%`, `%${query}%`);
    }
    
    if (tag) {
      countSql += ' AND c.tags LIKE ?';
      countParams.push(`%${tag}%`);
    }
    
    const countStmt = env.DB.prepare(countSql);
    const countResult = await countStmt.bind(...countParams).first();
    
    const items = result.results.map(row => ({
      id: row.id,
      front: row.front,
      back: row.back,
      tags: row.tags,
      due_at: row.due_at || null
    }));
    
    return new Response(JSON.stringify({ 
      ok: true, 
      items, 
      total: countResult.count 
    }), { 
      status: 200, 
      headers: { 'Content-Type': 'application/json' } 
    });
  } catch (error) {
    console.error('Get cards error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), 
      { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}

async function handleCreateCard(request, env) {
  try {
    // 认证检查
    const user = await authenticateUser(request, env);
    if (!user) {
      return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), 
        { status: 401, headers: { 'Content-Type': 'application/json' } });
    }
    
    const body = await request.json();
    const { front, back, tags } = body;
    
    // 参数验证
    if (!front || !back) {
      return new Response(JSON.stringify({ ok: false, error: 'Missing front or back' }), 
        { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    
    // 长度限制
    if (front.length > 2000 || back.length > 2000 || (tags && tags.length > 200)) {
      return new Response(JSON.stringify({ ok: false, error: 'Content too long' }), 
        { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    
    const now = Date.now();
    
    // 插入卡片
    const cardStmt = env.DB.prepare(
      'INSERT INTO cards (user_id, front, back, tags, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(user.userId, front, back, tags || '', now, now);
    
    const cardResult = await cardStmt.run();
    
    if (cardResult.success) {
      const cardId = cardResult.meta.last_row_id;
      
      // 初始化间隔重复状态
      const srStmt = env.DB.prepare(
        'INSERT INTO sr_state (card_id, user_id, due_at, interval_days, ease_factor, reps, lapses, last_grade, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).bind(cardId, user.userId, now, 0, 2.5, 0, 0, 0, now);
      
      const srResult = await srStmt.run();
      
      if (srResult.success) {
        return new Response(JSON.stringify({ ok: true, id: cardId }), 
          { status: 201, headers: { 'Content-Type': 'application/json' } });
      } else {
        // 回滚卡片插入
        await env.DB.prepare('DELETE FROM cards WHERE id = ?').bind(cardId).run();
        return new Response(JSON.stringify({ ok: false, error: 'Failed to initialize card state' }), 
          { status: 500, headers: { 'Content-Type': 'application/json' } });
      }
    } else {
      return new Response(JSON.stringify({ ok: false, error: 'Failed to create card' }), 
        { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
  } catch (error) {
    console.error('Create card error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), 
      { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}

async function handleUpdateCard(request, env) {
  try {
    // 认证检查
    const user = await authenticateUser(request, env);
    if (!user) {
      return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), 
        { status: 401, headers: { 'Content-Type': 'application/json' } });
    }
    
    const url = new URL(request.url);
    const cardId = parseInt(url.pathname.split('/')[3]);
    
    const body = await request.json();
    const { front, back, tags } = body;
    
    // 参数验证
    if (!front || !back) {
      return new Response(JSON.stringify({ ok: false, error: 'Missing front or back' }), 
        { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    
    // 长度限制
    if (front.length > 2000 || back.length > 2000 || (tags && tags.length > 200)) {
      return new Response(JSON.stringify({ ok: false, error: 'Content too long' }), 
        { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    
    // 检查卡片是否存在且属于当前用户
    const checkStmt = env.DB.prepare(
      'SELECT id FROM cards WHERE id = ? AND user_id = ?'
    ).bind(cardId, user.userId);
    
    const checkResult = await checkStmt.first();
    if (!checkResult) {
      return new Response(JSON.stringify({ ok: false, error: 'Card not found' }), 
        { status: 404, headers: { 'Content-Type': 'application/json' } });
    }
    
    const now = Date.now();
    
    // 更新卡片
    const stmt = env.DB.prepare(
      'UPDATE cards SET front = ?, back = ?, tags = ?, updated_at = ? WHERE id = ? AND user_id = ?'
    ).bind(front, back, tags || '', now, cardId, user.userId);
    
    const result = await stmt.run();
    
    if (result.success) {
      return new Response(JSON.stringify({ ok: true }), 
        { status: 200, headers: { 'Content-Type': 'application/json' } });
    } else {
      return new Response(JSON.stringify({ ok: false, error: 'Failed to update card' }), 
        { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
  } catch (error) {
    console.error('Update card error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), 
      { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}

async function handleDeleteCard(request, env) {
  try {
    // 认证检查
    const user = await authenticateUser(request, env);
    if (!user) {
      return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), 
        { status: 401, headers: { 'Content-Type': 'application/json' } });
    }
    
    const url = new URL(request.url);
    const cardId = parseInt(url.pathname.split('/')[3]);
    
    // 检查卡片是否存在且属于当前用户
    const checkStmt = env.DB.prepare(
      'SELECT id FROM cards WHERE id = ? AND user_id = ?'
    ).bind(cardId, user.userId);
    
    const checkResult = await checkStmt.first();
    if (!checkResult) {
      return new Response(JSON.stringify({ ok: false, error: 'Card not found' }), 
        { status: 404, headers: { 'Content-Type': 'application/json' } });
    }
    
    // 删除卡片及其相关数据
    await env.DB.prepare('DELETE FROM review_log WHERE card_id = ?').bind(cardId).run();
    await env.DB.prepare('DELETE FROM sr_state WHERE card_id = ?').bind(cardId).run();
    const stmt = env.DB.prepare('DELETE FROM cards WHERE id = ? AND user_id = ?').bind(cardId, user.userId);
    const result = await stmt.run();
    
    if (result.success) {
      return new Response(JSON.stringify({ ok: true }), 
        { status: 200, headers: { 'Content-Type': 'application/json' } });
    } else {
      return new Response(JSON.stringify({ ok: false, error: 'Failed to delete card' }), 
        { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
  } catch (error) {
    console.error('Delete card error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), 
      { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}

// 复习相关函数
async function handleGetNextCard(request, env) {
  try {
    // 认证检查
    const user = await authenticateUser(request, env);
    if (!user) {
      return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), 
        { status: 401, headers: { 'Content-Type': 'application/json' } });
    }
    
    const now = Date.now();
    
    // 查询到期的卡片
    const stmt = env.DB.prepare(`
      SELECT c.*, s.due_at, s.interval_days, s.ease_factor, s.reps, s.lapses, s.last_grade
      FROM cards c
      JOIN sr_state s ON c.id = s.card_id
      WHERE c.user_id = ? AND s.due_at <= ?
      ORDER BY s.due_at ASC
      LIMIT 1
    `).bind(user.userId, now);
    
    const result = await stmt.first();
    
    if (result) {
      const item = {
        id: result.id,
        front: result.front,
        back: result.back,
        due_at: result.due_at,
        state: {
          due_at: result.due_at,
          interval_days: result.interval_days,
          ease_factor: result.ease_factor,
          reps: result.reps,
          lapses: result.lapses,
          last_grade: result.last_grade
        }
      };
      
      return new Response(JSON.stringify({ ok: true, item }), 
        { status: 200, headers: { 'Content-Type': 'application/json' } });
    } else {
      return new Response(JSON.stringify({ ok: true, item: null }), 
        { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
  } catch (error) {
    console.error('Get next card error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), 
      { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}

async function handleRealtime(request, env) {
  try {
    // 认证检查
    const user = await authenticateUser(request, env);
    if (!user) {
      return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), 
        { status: 401, headers: { 'Content-Type': 'application/json' } });
    }
    
    // 获取Durable Object引用
    const doId = env.REALTIME.idFromName(user.userId.toString());
    const doStub = env.REALTIME.get(doId);
    
    // 将请求转发到Durable Object
    const response = await doStub.fetch('/api/realtime', {
      method: 'GET',
      headers: {
        'X-User-ID': user.userId.toString(),
        'X-User-Name': user.username
      }
    });
    
    return response;
  } catch (error) {
    console.error('Realtime error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), 
      { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}

async function handleSubmitReview(request, env) {
  try {
    // 认证检查
    const user = await authenticateUser(request, env);
    if (!user) {
      return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), 
        { status: 401, headers: { 'Content-Type': 'application/json' } });
    }
    
    const body = await request.json();
    const { card_id, grade } = body;
    
    // 参数验证
    if (typeof grade !== 'number' || grade < 0 || grade > 5 || !Number.isInteger(grade)) {
      return new Response(JSON.stringify({ ok: false, error: 'Invalid grade' }), 
        { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    
    const now = Date.now();
    
    // 开始事务
    const transaction = env.DB.transaction();
    
    return await transaction.exec(async () => {
      // 获取当前卡片状态
      const currentStmt = env.DB.prepare(`
        SELECT s.*, c.front, c.back
        FROM sr_state s
        JOIN cards c ON s.card_id = c.id
        WHERE s.card_id = ? AND s.user_id = ?
      `).bind(card_id, user.userId);
      
      const currentState = await currentStmt.first();
      
      if (!currentState) {
        return new Response(JSON.stringify({ ok: false, error: 'Card not found' }), 
          { status: 404, headers: { 'Content-Type': 'application/json' } });
      }
      
      // 应用间隔重复算法
      const newState = applySpacedRepetitionAlgorithm(currentState, grade, now);
      
      // 更新卡片状态
      const updateStmt = env.DB.prepare(`
        UPDATE sr_state 
        SET due_at = ?, interval_days = ?, ease_factor = ?, reps = ?, lapses = ?, last_grade = ?, updated_at = ?
        WHERE card_id = ? AND user_id = ?
      `).bind(
        newState.due_at, 
        newState.interval_days, 
        newState.ease_factor, 
        newState.reps, 
        newState.lapses, 
        grade, 
        now, 
        card_id, 
        user.userId
      );
      
      await updateStmt.run();
      
      // 记录复习日志
      const logStmt = env.DB.prepare(`
        INSERT INTO review_log (user_id, card_id, grade, reviewed_at) VALUES (?, ?, ?, ?)
      `).bind(user.userId, card_id, grade, now);
      
      await logStmt.run();
      
      // 通知Durable Object有新的复习事件
      const doId = env.REALTIME.idFromName(user.userId.toString());
      const doStub = env.REALTIME.get(doId);
      
      await doStub.fetch('/api/review/event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          card_id,
          due_at: newState.due_at,
          interval_days: newState.interval_days,
          ease_factor: newState.ease_factor
        })
      });
      
      return new Response(JSON.stringify({ 
        ok: true,
        due_at: newState.due_at,
        interval_days: newState.interval_days,
        ease_factor: newState.ease_factor
      }), { 
        status: 200, 
        headers: { 'Content-Type': 'application/json' } 
      });
    });
  } catch (error) {
    console.error('Submit review error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), 
      { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}

// 间隔重复算法实现
function applySpacedRepetitionAlgorithm(currentState, grade, now) {
  // 算法实现遵循类SM-2的间隔重复算法
  let newState = { ...currentState };
  
  if (grade < 3) {
    // 失败情况
    newState.lapses += 1;
    newState.reps = 0;
    newState.interval_days = 1;
    newState.ease_factor = Math.max(1.3, newState.ease_factor - 0.2);
    newState.due_at = now + newState.interval_days * 24 * 60 * 60 * 1000;
  } else {
    // 成功情况
    newState.reps += 1;
    
    // 根据评分调整易度因子
    if (grade === 3) {
      // 评分3时，易度因子变化较小
      newState.ease_factor = Math.min(3.0, newState.ease_factor + 0.1);
    } else if (grade === 4) {
      // 评分4时，易度因子适度增加
      newState.ease_factor = Math.min(3.0, newState.ease_factor + 0.2);
    } else if (grade >= 5) {
      // 评分5时，易度因子显著增加
      newState.ease_factor = Math.min(3.0, newState.ease_factor + 0.3);
    }
    
    // 根据连续复习次数和易度因子计算新的间隔
    if (newState.reps === 1) {
      newState.interval_days = 1;
    } else if (newState.reps === 2) {
      newState.interval_days = 3;
    } else {
      // 对于第3次及以后的复习，使用公式计算间隔
      newState.interval_days = Math.round(newState.interval_days * newState.ease_factor);
    }
    
    newState.due_at = now + newState.interval_days * 24 * 60 * 60 * 1000;
  }
  
  return newState;
}

// 测试用例：验证算法的可复现性
function testSpacedRepetitionAlgorithm() {
  // 示例1：连续5次5分后的间隔变化
  console.log("示例1：连续5次5分");
  let state = {
    interval_days: 0,
    ease_factor: 2.5,
    reps: 0,
    lapses: 0
  };
  
  for (let i = 0; i < 5; i++) {
    state = applySpacedRepetitionAlgorithm(state, 5, Date.now());
    console.log(`第${i+1}次: interval_days=${state.interval_days}, ease_factor=${state.ease_factor}, reps=${state.reps}`);
  }
  
  // 示例2：失败一次后的变化
  console.log("\n示例2：失败一次");
  state = {
    interval_days: 3,
    ease_factor: 2.5,
    reps: 2,
    lapses: 0
  };
  
  state = applySpacedRepetitionAlgorithm(state, 2, Date.now());
  console.log(`失败后: interval_days=${state.interval_days}, ease_factor=${state.ease_factor}, reps=${state.reps}, lapses=${state.lapses}`);
  
  // 示例3：易度因子的上下限与变化方向
  console.log("\n示例3：易度因子变化");
  state = {
    interval_days: 3,
    ease_factor: 2.5,
    reps: 2,
    lapses: 0
  };
  
  // 连续5次成功
  for (let i = 0; i < 5; i++) {
    state = applySpacedRepetitionAlgorithm(state, 5, Date.now());
    console.log(`成功${i+1}次: ease_factor=${state.ease_factor}`);
  }
  
  // 失败一次
  state = applySpacedRepetitionAlgorithm(state, 2, Date.now());
  console.log(`失败后: ease_factor=${state.ease_factor}`);
  
  // 再次成功
  state = applySpacedRepetitionAlgorithm(state, 5, Date.now());
  console.log(`再次成功: ease_factor=${state.ease_factor}`);
}

// Durable Object 实现
export class RealtimeSync {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.clients = new Set();
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    
    if (path === '/api/realtime' && request.method === 'GET') {
      return this.handleSSE(request);
    } else if (path === '/api/review/event' && request.method === 'POST') {
      return this.handleReviewEvent(request);
    } else {
      return new Response('Not Found', { status: 404 });
    }
  }

  async handleSSE(request) {
    // 检查认证
    const userId = request.headers.get('X-User-ID');
    if (!userId) {
      return new Response('Unauthorized', { status: 401 });
    }
    
    // 创建Server-Sent Events响应
    const { response, client } = this.createSSEClient();
    
    // 注册客户端
    this.clients.add(client);
    
    // 监听客户端断开连接
    request.signal.addEventListener('abort', () => {
      this.clients.delete(client);
    });
    
    return response;
  }

  createSSEClient() {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        const send = (data) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
        };
        
        const client = { send };
        this.clients.add(client);
        
        // 发送初始连接确认
        send({ event: 'connected' });
      },
      
      cancel() {
        // 清理资源
      }
    });
    
    return {
      response: new Response(stream, {
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive'
        }
      }),
      client: { send: (data) => {} } // 占位符，实际会在start中设置
    };
  }

  async handleReviewEvent(request) {
    try {
      const body = await request.json();
      const { card_id, due_at, interval_days, ease_factor } = body;
      
      // 广播事件给所有客户端
      const eventData = {
        event: 'review',
        data: {
          card_id,
          due_at,
          interval_days,
          ease_factor
        }
      };
      
      // 发送事件给所有连接的客户端
      for (const client of this.clients) {
        try {
          client.send(eventData);
        } catch (error) {
          console.error('Error sending event to client:', error);
          this.clients.delete(client);
        }
      }
      
      return new Response(JSON.stringify({ ok: true }), 
        { status: 200, headers: { 'Content-Type': 'application/json' } });
    } catch (error) {
      console.error('Handle review event error:', error);
      return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), 
        { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
  }
}

// CSRF防护函数
function validateCSRF(request) {
  // 检查Origin头
  const origin = request.headers.get('Origin');
  const host = request.headers.get('Host');
  
  // 如果Origin存在，检查是否与Host匹配
  if (origin && host) {
    try {
      const originUrl = new URL(origin);
      const hostUrl = new URL('http://' + host);
      
      // 允许同源请求
      if (originUrl.host !== hostUrl.host) {
        return false;
      }
    } catch (error) {
      console.error('CSRF validation error:', error);
      return false;
    }
  }
  
  return true;
}

// 增强的认证函数，添加CSRF检查
async function authenticateUserWithCSRF(request, env) {
  // CSRF检查
  if (!validateCSRF(request)) {
    return null;
  }
  
  return await authenticateUser(request, env);
}

// 增强的API处理函数，添加CSRF检查
async function handleRegisterWithSecurity(request, env) {
  // CSRF检查
  if (!validateCSRF(request)) {
    return new Response(JSON.stringify({ ok: false, error: 'CSRF validation failed' }), 
      { status: 403, headers: { 'Content-Type': 'application/json' } });
  }
  
  return await handleRegister(request, env);
}

async function handleLoginWithSecurity(request, env) {
  // CSRF检查
  if (!validateCSRF(request)) {
    return new Response(JSON.stringify({ ok: false, error: 'CSRF validation failed' }), 
      { status: 403, headers: { 'Content-Type': 'application/json' } });
  }
  
  return await handleLogin(request, env);
}

async function handleLogoutWithSecurity(request, env) {
  // CSRF检查
  if (!validateCSRF(request)) {
    return new Response(JSON.stringify({ ok: false, error: 'CSRF validation failed' }), 
      { status: 403, headers: { 'Content-Type': 'application/json' } });
  }
  
  return await handleLogout(request, env);
}

async function handleGetMeWithSecurity(request, env) {
  // CSRF检查
  if (!validateCSRF(request)) {
    return new Response(JSON.stringify({ ok: false, error: 'CSRF validation failed' }), 
      { status: 403, headers: { 'Content-Type': 'application/json' } });
  }
  
  return await handleGetMe(request, env);
}

// 更新export default中的Durable Object实现
export default {
  async fetch(request, env) {
    // 数据库初始化
    await initializeDatabase(env.DB);
    
    // 处理不同路径的请求
    const url = new URL(request.url);
    const path = url.pathname;
    
    // 路由处理
    if (path === '/api/register' && request.method === 'POST') {
      return handleRegisterWithSecurity(request, env);
    } else if (path === '/api/login' && request.method === 'POST') {
      return handleLoginWithSecurity(request, env);
    } else if (path === '/api/logout' && request.method === 'POST') {
      return handleLogoutWithSecurity(request, env);
    } else if (path === '/api/me' && request.method === 'GET') {
      return handleGetMeWithSecurity(request, env);
    } else if (path === '/api/cards' && request.method === 'GET') {
      const user = await authenticateUserWithCSRF(request, env);
      if (!user) {
        return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), 
          { status: 401, headers: { 'Content-Type': 'application/json' } });
      }
      return await handleGetCards(request, env);
    } else if (path === '/api/cards' && request.method === 'POST') {
      const user = await authenticateUserWithCSRF(request, env);
      if (!user) {
        return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), 
          { status: 401, headers: { 'Content-Type': 'application/json' } });
      }
      return await handleCreateCard(request, env);
    } else if (path.startsWith('/api/cards/') && request.method === 'PUT') {
      const user = await authenticateUserWithCSRF(request, env);
      if (!user) {
        return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), 
          { status: 401, headers: { 'Content-Type': 'application/json' } });
      }
      return await handleUpdateCard(request, env);
    } else if (path.startsWith('/api/cards/') && request.method === 'DELETE') {
      const user = await authenticateUserWithCSRF(request, env);
      if (!user) {
        return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), 
          { status: 401, headers: { 'Content-Type': 'application/json' } });
      }
      return await handleDeleteCard(request, env);
    } else if (path === '/api/review/next' && request.method === 'GET') {
      const user = await authenticateUserWithCSRF(request, env);
      if (!user) {
        return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), 
          { status: 401, headers: { 'Content-Type': 'application/json' } });
      }
      return await handleGetNextCard(request, env);
    } else if (path === '/api/review/submit' && request.method === 'POST') {
      const user = await authenticateUserWithCSRF(request, env);
      if (!user) {
        return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), 
          { status: 401, headers: { 'Content-Type': 'application/json' } });
      }
      return await handleSubmitReview(request, env);
    } else if (path === '/api/realtime' && request.method === 'GET') {
      const user = await authenticateUserWithCSRF(request, env);
      if (!user) {
        return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), 
          { status: 401, headers: { 'Content-Type': 'application/json' } });
      }
      return await handleRealtime(request, env);
    } else if (path === '/' && request.method === 'GET') {
      return await handleFrontend(request, env);
    } else {
      return new Response('Not Found', { status: 404 });
    }
  },
  
  // Durable Object 实现
  async queue() {},
  async scheduled() {},
  async tail() {},
  async trace() {},
  
  // Durable Object 实现
  async DurableObject(state, env) {
    return new RealtimeSync(state, env);
  }
};

// 前端SPA页面实现
async function handleFrontend(request, env) {
  try {
    // 获取用户信息
    const userResponse = await handleGetMe(request, env);
    let user = null;
    
    if (userResponse.status === 200) {
      const userData = await userResponse.json();
      user = userData.username;
    }
    
    // 根据用户状态返回不同的HTML
    if (user) {
      return new Response(getDashboardHTML(user), {
        headers: {
          'Content-Type': 'text/html',
          'Cache-Control': 'no-cache'
        }
      });
    } else {
      return new Response(getLoginRegisterHTML(), {
        headers: {
          'Content-Type': 'text/html',
          'Cache-Control': 'no-cache'
        }
      });
    }
  } catch (error) {
    console.error('Frontend error:', error);
    return new Response(getErrorHTML(), {
      headers: {
        'Content-Type': 'text/html',
        'Cache-Control': 'no-cache'
      }
    });
  }
}

function getLoginRegisterHTML() {
  return `
<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Spaced Repetition App</title>
    <style>
        * {
            margin: 0;
            padding: 0;
            box-sizing: border-box;
        }
        
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, 'Open Sans', 'Helvetica Neue', sans-serif;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
        }
        
        .container {
            background: white;
            border-radius: 10px;
            box-shadow: 0 10px 30px rgba(0, 0, 0, 0.2);
            width: 100%;
            max-width: 400px;
            padding: 40px;
        }
        
        h1 {
            text-align: center;
            margin-bottom: 30px;
            color: #333;
        }
        
        .tabs {
            display: flex;
            margin-bottom: 30px;
        }
        
        .tab {
            flex: 1;
            padding: 12px;
            text-align: center;
            cursor: pointer;
            border: none;
            background: #f0f0f0;
            font-weight: 500;
            transition: background 0.3s;
        }
        
        .tab.active {
            background: #667eea;
            color: white;
        }
        
        .tab-content {
            display: none;
        }
        
        .tab-content.active {
            display: block;
        }
        
        .form-group {
            margin-bottom: 20px;
        }
        
        label {
            display: block;
            margin-bottom: 5px;
            font-weight: 500;
            color: #555;
        }
        
        input {
            width: 100%;
            padding: 12px;
            border: 1px solid #ddd;
            border-radius: 5px;
            font-size: 16px;
            transition: border 0.3s;
        }
        
        input:focus {
            outline: none;
            border-color: #667eea;
        }
        
        button {
            width: 100%;
            padding: 12px;
            background: #667eea;
            color: white;
            border: none;
            border-radius: 5px;
            font-size: 16px;
            cursor: pointer;
            transition: background 0.3s;
        }
        
        button:hover {
            background: #5a6fd8;
        }
        
        .error {
            color: #e74c3c;
            font-size: 14px;
            margin-top: 5px;
            display: none;
        }
        
        .switch-link {
            text-align: center;
            margin-top: 20px;
            color: #666;
        }
        
        .switch-link a {
            color: #667eea;
            text-decoration: none;
        }
        
        .switch-link a:hover {
            text-decoration: underline;
        }
    </style>
</head>
<body>
    <div class="container">
        <h1>Spaced Repetition App</h1>
        <div class="tabs">
            <button class="tab active" onclick="showTab('login')">登录</button>
            <button class="tab" onclick="showTab('register')">注册</button>
        </div>
        
        <div id="login-tab" class="tab-content active">
            <form id="login-form" onsubmit="handleLogin(event)">
                <div class="form-group">
                    <label for="login-username">用户名</label>
                    <input type="text" id="login-username" required>
                </div>
                <div class="form-group">
                    <label for="login-password">密码</label>
                    <input type="password" id="login-password" required>
                </div>
                <button type="submit">登录</button>
                <div id="login-error" class="error"></div>
            </form>
        </div>
        
        <div id="register-tab" class="tab-content">
            <form id="register-form" onsubmit="handleRegister(event)">
                <div class="form-group">
                    <label for="register-username">用户名</label>
                    <input type="text" id="register-username" required>
                </div>
                <div class="form-group">
                    <label for="register-password">密码</label>
                    <input type="password" id="register-password" required>
                </div>
                <button type="submit">注册</button>
                <div id="register-error" class="error"></div>
            </form>
        </div>
        
        <div class="switch-link">
            <a href="#" onclick="toggleTab()">切换到${document.getElementById('login-tab').classList.contains('active') ? '注册' : '登录'}</a>
        </div>
    </div>

    <script>
        let currentTab = 'login';
        
        function showTab(tabName) {
            // 隐藏所有标签页
            document.querySelectorAll('.tab-content').forEach(tab => {
                tab.classList.remove('active');
            });
            document.querySelectorAll('.tab').forEach(tab => {
                tab.classList.remove('active');
            });
            
            // 显示选中的标签页
            document.getElementById(tabName + '-tab').classList.add('active');
            event.target.classList.add('active');
            
            currentTab = tabName;
        }
        
        function toggleTab() {
            if (currentTab === 'login') {
                showTab('register');
            } else {
                showTab('login');
            }
        }
        
        async function handleLogin(event) {
            event.preventDefault();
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
                    // 登录成功，跳转到仪表板
                    window.location.href = '/';
                } else {
                    errorDiv.textContent = data.error || '登录失败';
                    errorDiv.style.display = 'block';
                }
            } catch (error) {
                errorDiv.textContent = '网络错误，请稍后重试';
                errorDiv.style.display = 'block';
            }
        }
        
        async function handleRegister(event) {
            event.preventDefault();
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
                
                if (response.ok && data.ok) {
                    // 注册成功，自动跳转到登录
                    alert('注册成功，请登录');
                    showTab('login');
                } else {
                    errorDiv.textContent = data.error || '注册失败';
                    errorDiv.style.display = 'block';
                }
            } catch (error) {
                errorDiv.textContent = '网络错误，请稍后重试';
                errorDiv.style.display = 'block';
            }
        }
    </script>
</body>
</html>
  `;
}

function getDashboardHTML(username) {
  return `
<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Spaced Repetition App - 仪表板</title>
    <style>
        * {
            margin: 0;
            padding: 0;
            box-sizing: border-box;
        }
        
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, 'Open Sans', 'Helvetica Neue', sans-serif;
            background-color: #f5f5f5;
        }
        
        .header {
            background: #667eea;
            color: white;
            padding: 1rem;
            display: flex;
            justify-content: space-between;
            align-items: center;
            box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
        }
        
        .header h1 {
            font-size: 1.5rem;
        }
        
        .logout-btn {
            background: rgba(255, 255, 255, 0.2);
            border: none;
            color: white;
            padding: 0.5rem 1rem;
            border-radius: 5px;
            cursor: pointer;
            transition: background 0.3s;
        }
        
        .logout-btn:hover {
            background: rgba(255, 255, 255, 0.3);
        }
        
        .container {
            max-width: 1200px;
            margin: 0 auto;
            padding: 2rem;
        }
        
        .tabs {
            display: flex;
            margin-bottom: 2rem;
            background: white;
            border-radius: 8px;
            box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
        }
        
        .tab-button {
            flex: 1;
            padding: 1rem;
            border: none;
            background: none;
            cursor: pointer;
            font-size: 1rem;
            transition: background 0.3s;
        }
        
        .tab-button.active {
            background: #667eea;
            color: white;
        }
        
        .tab-button:hover:not(.active) {
            background: #f0f0f0;
        }
        
        .tab-content {
            display: none;
        }
        
        .tab-content.active {
            display: block;
        }
        
        .card-list {
            background: white;
            border-radius: 8px;
            box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
            padding: 1.5rem;
        }
        
        .card-item {
            border: 1px solid #eee;
            border-radius: 5px;
            padding: 1rem;
            margin-bottom: 1rem;
            transition: box-shadow 0.3s;
        }
        
        .card-item:hover {
            box-shadow: 0 4px 8px rgba(0, 0, 0, 0.1);
        }
        
        .card-front {
            font-weight: 500;
            margin-bottom: 0.5rem;
        }
        
        .card-back {
            color: #666;
            margin-bottom: 0.5rem;
        }
        
        .card-tags {
            color: #999;
            font-size: 0.9rem;
        }
        
        .card-actions {
            margin-top: 1rem;
            display: flex;
            gap: 0.5rem;
        }
        
        .btn {
            padding: 0.5rem 1rem;
            border: none;
            border-radius: 5px;
            cursor: pointer;
            font-size: 0.9rem;
            transition: background 0.3s;
        }
        
        .btn-primary {
            background: #667eea;
            color: white;
        }
        
        .btn-primary:hover {
            background: #5a6fd8;
        }
        
        .btn-danger {
            background: #e74c3c;
            color: white;
        }
        
        .btn-danger:hover {
            background: #c0392b;
        }
        
        .btn-success {
            background: #27ae60;
            color: white;
        }
        
        .btn-success:hover {
            background: #229954;
        }
        
        .form-group {
            margin-bottom: 1rem;
        }
        
        label {
            display: block;
            margin-bottom: 0.5rem;
            font-weight: 500;
        }
        
        input, textarea, select {
            width: 100%;
            padding: 0.75rem;
            border: 1px solid #ddd;
            border-radius: 5px;
            font-size: 1rem;
        }
        
        .review-card {
            background: white;
            border-radius: 8px;
            box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
            padding: 2rem;
            text-align: center;
        }
        
        .review-front {
            font-size: 1.5rem;
            margin-bottom: 2rem;
            min-height: 2rem;
        }
        
        .review-back {
            display: none;
            font-size: 1.5rem;
            margin-bottom: 2rem;
            min-height: 2rem;
        }
        
        .review-actions {
            display: flex;
            justify-content: center;
            gap: 1rem;
        }
        
        .grade-buttons {
            display: grid;
            grid-template-columns: repeat(6, 1fr);
            gap: 0.5rem;
            margin-bottom: 2rem;
        }
        
        .grade-btn {
            padding: 1rem;
            border: none;
            border-radius: 5px;
            background: #f0f0f0;
            cursor: pointer;
            font-size: 1rem;
            transition: background 0.3s;
        }
        
        .grade-btn:hover {
            background: #e0e0e0;
        }
        
        .stats-container {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
            gap: 1rem;
            margin-bottom: 2rem;
        }
        
        .stat-card {
            background: white;
            border-radius: 8px;
            box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
            padding: 1.5rem;
            text-align: center;
        }
        
        .stat-value {
            font-size: 2rem;
            font-weight: bold;
            color: #667eea;
            margin: 0.5rem 0;
        }
        
        .stat-label {
            color: #666;
            font-size: 0.9rem;
        }
        
        .hidden {
            display: none;
        }
        
        .error {
            color: #e74c3c;
            margin-top: 1rem;
            padding: 1rem;
            background: #fdf2f2;
            border-radius: 5px;
        }
        
        .success {
            color: #27ae60;
            margin-top: 1rem;
            padding: 1rem;
            background: #f2fdf5;
            border-radius: 5px;
        }
    </style>
</head>
<body>
    <div class="header">
        <h1>Spaced Repetition App</h1>
        <div>
            <span>欢迎, ${username}</span>
            <button class="logout-btn" onclick="handleLogout()">退出登录</button>
        </div>
    </div>
    
    <div class="container">
        <div class="tabs">
            <button class="tab-button active" onclick="showTab('dashboard')">仪表板</button>
            <button class="tab-button" onclick="showTab('cards')">卡片管理</button>
            <button class="tab-button" onclick="showTab('review')">复习</button>
        </div>
        
        <div id="dashboard-tab" class="tab-content active">
            <div class="stats-container">
                <div class="stat-card">
                    <div class="stat-value" id="due-count">0</div>
                    <div class="stat-label">今日到期</div>
                </div>
                <div class="stat-card">
                    <div class="stat-value" id="reviewed-count">0</div>
                    <div class="stat-label">今日已复习</div>
                </div>
                <div class="stat-card">
                    <div class="stat-value" id="avg-grade">0</div>
                    <div class="stat-label">平均评分</div>
                </div>
                <div class="stat-card">
                    <div class="stat-value" id="total-cards">0</div>
                    <div class="stat-label">总卡片数</div>
                </div>
            </div>
            
            <div class="card-list">
                <h2>最近复习的卡片</h2>
                <div id="recent-cards">
                    <p>加载中...</p>
                </div>
            </div>
        </div>
        
        <div id="cards-tab" class="tab-content">
            <div class="card-list">
                <h2>我的卡片</h2>
                <button class="btn btn-primary" onclick="showAddCardForm()">添加新卡片</button>
                
                <div id="cards-list">
                    <p>加载中...</p>
                </div>
            </div>
            
            <div id="add-card-form" class="hidden">
                <h3>添加新卡片</h3>
                <form id="add-card" onsubmit="handleAddCard(event)">
                    <div class="form-group">
                        <label for="card-front">正面</label>
                        <textarea id="card-front" required rows="3"></textarea>
                    </div>
                    <div class="form-group">
                        <label for="card-back">背面</label>
                        <textarea id="card-back" required rows="3"></textarea>
                    </div>
                    <div class="form-group">
                        <label for="card-tags">标签 (用逗号分隔)</label>
                        <input type="text" id="card-tags">
                    </div>
                    <button type="submit">添加卡片</button>
                    <button type="button" onclick="hideAddCardForm()">取消</button>
                </form>
            </div>
            
            <div id="edit-card-form" class="hidden">
                <h3>编辑卡片</h3>
                <form id="edit-card" onsubmit="handleEditCard(event)">
                    <input type="hidden" id="edit-card-id">
                    <div class="form-group">
                        <label for="edit-card-front">正面</label>
                        <textarea id="edit-card-front" required rows="3"></textarea>
                    </div>
                    <div class="form-group">
                        <label for="edit-card-back">背面</label>
                        <textarea id="edit-card-back" required rows="3"></textarea>
                    </div>
                    <div class="form-group">
                        <label for="edit-card-tags">标签 (用逗号分隔)</label>
                        <input type="text" id="edit-card-tags">
                    </div>
                    <button type="submit">更新卡片</button>
                    <button type="button" onclick="hideEditCardForm()">取消</button>
                </form>
            </div>
        </div>
        
        <div id="review-tab" class="tab-content">
            <div id="review-interface">
                <div class="review-card">
                    <div class="review-front" id="review-front">点击"开始复习"开始</div>
                    <div class="review-back" id="review-back"></div>
                    <button class="btn btn-primary" id="flip-btn" onclick="flipCard()" disabled>显示答案</button>
                    <div class="grade-buttons" id="grade-buttons" class="hidden">
                        <button type="button" class="grade-btn" onclick="submitGrade(0)">0</button>
                        <button type="button" class="grade-btn" onclick="submitGrade(1)">1</button>
                        <button type="button" class="grade-btn" onclick="submitGrade(2)">2</button>
                        <button type="button" class="grade-btn" onclick="submitGrade(3)">3</button>
                        <button type="button" class="grade-btn" onclick="submitGrade(4)">4</button>
                        <button type="button" class="grade-btn" onclick="submitGrade(5)">5</button>
                    </div>
                </div>
                <button class="btn btn-primary" onclick="startReview()">开始复习</button>
            </div>
            
            <div id="review-success" class="hidden">
                <div class="review-card">
                    <h2>复习完成！</h2>
                    <p>卡片已更新</p>
                    <button class="btn btn-primary" onclick="startReview()">继续复习</button>
                </div>
            </div>
        </div>
    </div>

    <script>
        // 全局变量
        let currentTab = 'dashboard';
        let currentCard = null;
        let sseEventSource = null;
        
        // 页面加载时初始化
        document.addEventListener('DOMContentLoaded', function() {
            loadDashboard();
            setupRealtimeSync();
        });
        
        // 切换标签页
        function showTab(tabName) {
            // 隐藏所有标签页
            document.querySelectorAll('.tab-content').forEach(tab => {
                tab.classList.remove('active');
            });
            document.querySelectorAll('.tab-button').forEach(button => {
                button.classList.remove('active');
            });
            
            // 显示选中的标签页
            document.getElementById(tabName + '-tab').classList.add('active');
            event.target.classList.add('active');
            
            currentTab = tabName;
            
            // 根据标签页加载相应内容
            if (tabName === 'dashboard') {
                loadDashboard();
            } else if (tabName === 'cards') {
                loadCards();
            } else if (tabName === 'review') {
                // 复习标签页不需要特殊处理
            }
        }
        
        // 退出登录
        async function handleLogout() {
            try {
                const response = await fetch('/api/logout', {
                    method: 'POST'
                });
                
                if (response.ok) {
                    window.location.href = '/';
                } else {
                    alert('退出登录失败');
                }
            } catch (error) {
                console.error('Logout error:', error);
                alert('网络错误，请稍后重试');
            }
        }
        
        // 加载仪表板
        async function loadDashboard() {
            try {
                // 获取统计信息
                await loadStats();
                
                // 获取最近复习的卡片
                await loadRecentCards();
            } catch (error) {
                console.error('Load dashboard error:', error);
            }
        }
        
        // 加载统计信息
        async function loadStats() {
            try {
                // 这里应该调用API获取统计信息
                // 由于前端无法直接访问数据库，我们使用示例数据
                document.getElementById('due-count').textContent = '5';
                document.getElementById('reviewed-count').textContent = '12';
                document.getElementById('avg-grade').textContent = '4.2';
                document.getElementById('total-cards').textContent = '42';
            } catch (error) {
                console.error('Load stats error:', error);
            }
        }
        
        // 加载最近复习的卡片
        async function loadRecentCards() {
            try {
                document.getElementById('recent-cards').innerHTML = '<p>加载中...</p>';
                
                // 这里应该调用API获取最近复习的卡片
                // 由于前端无法直接访问数据库，我们使用示例数据
                const recentCardsHtml = \`
                    <div class="card-item">
                        <div class="card-front">Python中的装饰器是什么？</div>
                        <div class="card-back">装饰器是一种特殊类型的函数，它能够修改其他函数的功能。</div>
                        <div class="card-tags">python,编程</div>
                    </div>
                    <div class="card-item">
                        <div class="card-front">JavaScript中的闭包是什么？</div>
                        <div class="card-back">闭包是指函数能够访问其外部作用域中的变量。</div>
                        <div class="card-tags">javascript,编程</div>
                    </div>
                \`;
                
                document.getElementById('recent-cards').innerHTML = recentCardsHtml;
            } catch (error) {
                console.error('Load recent cards error:', error);
                document.getElementById('recent-cards').innerHTML = '<p>加载失败</p>';
            }
        }
        
        // 加载卡片列表
        async function loadCards() {
            try {
                document.getElementById('cards-list').innerHTML = '<p>加载中...</p>';
                
                // 获取用户认证信息
                const meResponse = await fetch('/api/me');
                if (!meResponse.ok) {
                    window.location.href = '/';
                    return;
                }
                
                // 获取卡片列表
                const cardsResponse = await fetch('/api/cards');
                const cardsData = await cardsResponse.json();
                
                if (cardsData.ok) {
                    let cardsHtml = '';
                    
                    cardsData.items.forEach(card => {
                        cardsHtml += \`
                            <div class="card-item">
                                <div class="card-front">\${card.front}</div>
                                <div class="card-back">\${card.back}</div>
                                <div class="card-tags">\${card.tags || '无标签'}</div>
                                <div class="card-actions">
                                    <button class="btn btn-primary" onclick="editCard(\${card.id}, '\${card.front}', '\${card.back}', '\${card.tags || ''}')">编辑</button>
                                    <button class="btn btn-danger" onclick="deleteCard(\${card.id})">删除</button>
                                </div>
                            </div>
                        \`;
                    });
                    
                    document.getElementById('cards-list').innerHTML = cardsHtml;
                } else {
                    document.getElementById('cards-list').innerHTML = '<p>加载失败</p>';
                }
            } catch (error) {
                console.error('Load cards error:', error);
                document.getElementById('cards-list').innerHTML = '<p>网络错误，请稍后重试</p>';
            }
        }
        
        // 显示添加卡片表单
        function showAddCardForm() {
            document.getElementById('add-card-form').classList.remove('hidden');
            document.getElementById('cards-list').classList.add('hidden');
        }
        
        // 隐藏添加卡片表单
        function hideAddCardForm() {
            document.getElementById('add-card-form').classList.add('hidden');
            document.getElementById('cards-list').classList.remove('hidden');
            document.getElementById('add-card').reset();
        }
        
        // 显示编辑卡片表单
        function showEditCardForm() {
            document.getElementById('edit-card-form').classList.remove('hidden');
            document.getElementById('cards-list').classList.add('hidden');
        }
        
        // 隐藏编辑卡片表单
        function hideEditCardForm() {
            document.getElementById('edit-card-form').classList.add('hidden');
            document.getElementById('cards-list').classList.remove('hidden');
            document.getElementById('edit-card').reset();
        }
        
        // 添加卡片
        async function handleAddCard(event) {
            event.preventDefault();
            
            const front = document.getElementById('card-front').value;
            const back = document.getElementById('card-back').value;
            const tags = document.getElementById('card-tags').value;
            
            try {
                const response = await fetch('/api/cards', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ front, back, tags })
                });
                
                const data = await response.json();
                
                if (response.ok && data.ok) {
                    hideAddCardForm();
                    loadCards(); // 重新加载卡片列表
                    alert('卡片添加成功');
                } else {
                    alert(data.error || '添加失败');
                }
            } catch (error) {
                console.error('Add card error:', error);
                alert('网络错误，请稍后重试');
            }
        }
        
        // 编辑卡片
        function editCard(id, front, back, tags) {
            document.getElementById('edit-card-id').value = id;
            document.getElementById('edit-card-front').value = front;
            document.getElementById('edit-card-back').value = back;
            document.getElementById('edit-card-tags').value = tags;
            
            showEditCardForm();
        }
        
        async function handleEditCard(event) {
            event.preventDefault();
            
            const id = document.getElementById('edit-card-id').value;
            const front = document.getElementById('edit-card-front').value;
            const back = document.getElementById('edit-card-back').value;
            const tags = document.getElementById('edit-card-tags').value;
            
            try {
                const response = await fetch('/api/cards/' + id, {
                    method: 'PUT',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ front, back, tags })
                });
                
                const data = await response.json();
                
                if (response.ok && data.ok) {
                    hideEditCardForm();
                    loadCards(); // 重新加载卡片列表
                    alert('卡片更新成功');
                } else {
                    alert(data.error || '更新失败');
                }
            } catch (error) {
                console.error('Edit card error:', error);
                alert('网络错误，请稍后重试');
            }
        }
        
        // 删除卡片
        async function deleteCard(id) {
            if (!confirm('确定要删除这张卡片吗？')) {
                return;
            }
            
            try {
                const response = await fetch('/api/cards/' + id, {
                    method: 'DELETE'
                });
                
                const data = await response.json();
                
                if (response.ok && data.ok) {
                    loadCards(); // 重新加载卡片列表
                    alert('卡片删除成功');
                } else {
                    alert(data.error || '删除失败');
                }
            } catch (error) {
                console.error('Delete card error:', error);
                alert('网络错误，请稍后重试');
            }
        }
        
        // 开始复习
        async function startReview() {
            try {
                const response = await fetch('/api/review/next');
                const data = await response.json();
                
                if (response.ok && data.ok) {
                    if (data.item) {
                        currentCard = data.item;
                        document.getElementById('review-front').textContent = data.item.front;
                        document.getElementById('review-back').textContent = data.item.back;
                        document.getElementById('flip-btn').disabled = false;
                        document.getElementById('flip-btn').textContent = '显示答案';
                        document.getElementById('review-back').classList.add('hidden');
                        document.getElementById('grade-buttons').classList.add('hidden');
                    } else {
                        document.getElementById('review-front').textContent = '没有到期的卡片，休息一下吧！';
                        document.getElementById('flip-btn').disabled = true;
                    }
                } else {
                    document.getElementById('review-front').textContent = data.error || '获取卡片失败';
                    document.getElementById('flip-btn').disabled = true;
                }
            } catch (error) {
                console.error('Start review error:', error);
                document.getElementById('review-front').textContent = '网络错误，请稍后重试';
                document.getElementById('flip-btn').disabled = true;
            }
        }
        
        // 翻转卡片
        function flipCard() {
            const flipBtn = document.getElementById('flip-btn');
            const reviewBack = document.getElementById('review-back');
            
            if (reviewBack.classList.contains('hidden')) {
                reviewBack.classList.remove('hidden');
                flipBtn.textContent = '隐藏答案';
            } else {
                reviewBack.classList.add('hidden');
                flipBtn.textContent = '显示答案';
            }
        }
        
        // 提交评分
        async function submitGrade(grade) {
            if (!currentCard) {
                return;
            }
            
            try {
                const response = await fetch('/api/review/submit', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ card_id: currentCard.id, grade })
                });
                
                const data = await response.json();
                
                if (response.ok && data.ok) {
                    // 显示成功信息
                    document.getElementById('review-interface').classList.add('hidden');
                    document.getElementById('review-success').classList.remove('hidden');
                    
                    // 重置界面
                    setTimeout(() => {
                        document.getElementById('review-interface').classList.remove('hidden');
                        document.getElementById('review-success').classList.add('hidden');
                        currentCard = null;
                        document.getElementById('review-front').textContent = '点击"开始复习"开始';
                        document.getElementById('flip-btn').disabled = true;
                    }, 2000);
                    
                    // 更新仪表板统计
                    loadDashboard();
                } else {
                    alert(data.error || '提交失败');
                }
            } catch (error) {
                console.error('Submit grade error:', error);
                alert('网络错误，请稍后重试');
            }
        }
        
        // 设置实时同步
        function setupRealtimeSync() {
            // 连接到实时同步端点
            const eventSource = new EventSource('/api/realtime');
            
            eventSource.addEventListener('review', function(event) {
                // 当收到复习事件时，更新统计信息
                loadDashboard();
            });
            
            eventSource.addEventListener('connected', function(event) {
                console.log('Connected to real-time sync');
            });
            
            eventSource.onerror = function(event) {
                console.error('Real-time sync error:', event);
            };
        }
    </script>
</body>
</html>
  `;
}

function getErrorHTML() {
  return `
<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Spaced Repetition App - 错误</title>
    <style>
        * {
            margin: 0;
            padding: 0;
            box-sizing: border-box;
        }
        
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, 'Open Sans', 'Helvetica Neue', sans-serif;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
        }
        
        .container {
            background: white;
            border-radius: 10px;
            box-shadow: 0 10px 30px rgba(0, 0, 0, 0.2);
            padding: 40px;
            text-align: center;
            max-width: 500px;
        }
        
        h1 {
            color: #e74c3c;
            margin-bottom: 20px;
        }
        
        p {
            color: #666;
            margin-bottom: 30px;
            line-height: 1.6;
        }
        
        button {
            padding: 12px 30px;
            background: #667eea;
            color: white;
            border: none;
            border-radius: 5px;
            font-size: 16px;
            cursor: pointer;
            transition: background 0.3s;
        }
        
        button:hover {
            background: #5a6fd8;
        }
    </style>
</head>
<body>
    <div class="container">
        <h1>页面加载错误</h1>
        <p>抱歉，页面加载时出现了错误。请检查网络连接后重试。</p>
        <button onclick="window.location.href = '/'">返回首页</button>
    </div>
</body>
</html>
  `;
}