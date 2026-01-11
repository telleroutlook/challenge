export default {
  async fetch(request, env) {
    // 解析请求路径和方法
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    
    // 设置CORS头
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    };
    
    // 处理OPTIONS预检请求
    if (method === 'OPTIONS') {
      return new Response(null, { headers });
    }
    
    try {
      // 数据库初始化
      await initDB(env.DB);
      
      // 路由处理
      if (path === '/api/register' && method === 'POST') {
        return handleRegister(request, env);
      } else if (path === '/api/login' && method === 'POST') {
        return handleLogin(request, env);
      } else if (path === '/api/logout' && method === 'POST') {
        return handleLogout(request, env);
      } else if (path === '/api/me' && method === 'GET') {
        return handleMe(request, env);
      } else if (path === '/api/stats' && method === 'GET') {
        return handleStats(request, env);
      } else if (path === '/api/cards' && method === 'GET') {
        return handleGetCards(request, env);
      } else if (path === '/api/cards' && method === 'POST') {
        return handleCreateCard(request, env);
      } else if (path === '/api/cards' && method === 'PUT') {
        return handleUpdateCard(request, env);
      } else if (path === '/api/cards' && method === 'DELETE') {
        return handleDeleteCard(request, env);
      } else if (path === '/api/review/next' && method === 'GET') {
        return handleNextReview(request, env);
      } else if (path === '/api/review/submit' && method === 'POST') {
        return handleSubmitReview(request, env);
      } else if (path === '/api/realtime' && method === 'GET') {
        return handleRealtime(request, env);
      } else if (path === '/' && method === 'GET') {
        return handleFrontend(request, env);
      } else {
        return new Response('Not Found', { status: 404, headers });
      }
    } catch (error) {
      console.error('Error:', error);
      return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), {
        status: 500,
        headers: { ...headers, 'Content-Type': 'application/json' }
      });
    }
  }
};

// 初始化数据库表
async function initDB(db) {
  // 创建users表
  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      pass_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )
  `);
  
  // 创建cards表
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
  
  // 创建sr_state表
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
  
  // 创建review_log表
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
    CREATE INDEX IF NOT EXISTS idx_review_log_user_id ON review_log(user_id)
  `);
}

// 用户注册
async function handleRegister(request, env) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  
  try {
    const body = await request.json();
    const { username, password } = body;
    
    // 输入验证
    if (!username || !password) {
      return new Response(JSON.stringify({ ok: false, error: 'Missing required fields' }), {
        status: 400,
        headers
      });
    }
    
    if (username.length > 128 || password.length > 128) {
      return new Response(JSON.stringify({ ok: false, error: 'Username or password too long' }), {
        status: 400,
        headers
      });
    }
    
    // 密码哈希
    const encoder = new TextEncoder();
    const data = encoder.encode(password);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const pass_hash = Array.from(new Uint8Array(hashBuffer))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
    
    // 创建用户
    const now = Date.now();
    const result = await env.DB.run(
      'INSERT INTO users (username, pass_hash, created_at) VALUES (?, ?, ?)',
      [username, pass_hash, now]
    );
    
    if (result.meta.last_row_id) {
      return new Response(JSON.stringify({ ok: true }), {
        status: 201,
        headers
      });
    } else {
      return new Response(JSON.stringify({ ok: false, error: 'Registration failed' }), {
        status: 500,
        headers
      });
    }
  } catch (error) {
    console.error('Register error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), {
      status: 500,
      headers
    });
  }
}

// 用户登录
async function handleLogin(request, env) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  
  try {
    const body = await request.json();
    const { username, password } = body;
    
    // 输入验证
    if (!username || !password) {
      return new Response(JSON.stringify({ ok: false, error: 'Missing required fields' }), {
        status: 400,
        headers
      });
    }
    
    // 密码哈希
    const encoder = new TextEncoder();
    const data = encoder.encode(password);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const pass_hash = Array.from(new Uint8Array(hashBuffer))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
    
    // 查询用户
    const user = await env.DB.get(
      'SELECT id, username FROM users WHERE username = ? AND pass_hash = ?',
      [username, pass_hash]
    );
    
    if (user) {
      // 生成会话token
      const token = crypto.randomUUID();
      const exp = Date.now() + 24 * 60 * 60 * 1000; // 24小时后过期
      
      // 存储会话
      const sessionData = JSON.stringify({
        userId: user.id,
        username: user.username,
        exp
      });
      
      await env.SESSIONS.put(`session:${token}`, sessionData, { expiration: Math.floor(exp / 1000) });
      
      // 设置cookie
      const cookieHeader = `session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${24 * 60 * 60}`;
      
      return new Response(JSON.stringify({ ok: true, username: user.username }), {
        status: 200,
        headers: {
          ...headers,
          'Set-Cookie': cookieHeader
        }
      });
    } else {
      return new Response(JSON.stringify({ ok: false, error: 'Invalid credentials' }), {
        status: 401,
        headers
      });
    }
  } catch (error) {
    console.error('Login error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), {
      status: 500,
      headers
    });
  }
}

// 用户登出
async function handleLogout(request, env) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  
  try {
    const cookieHeader = request.headers.get('Cookie');
    if (!cookieHeader) {
      return new Response(JSON.stringify({ ok: false, error: 'Not logged in' }), {
        status: 401,
        headers
      });
    }
    
    // 提取session token
    const sessionMatch = cookieHeader.match(/session=([^;]+)/);
    if (!sessionMatch) {
      return new Response(JSON.stringify({ ok: false, error: 'Not logged in' }), {
        status: 401,
        headers
      });
    }
    
    const token = sessionMatch[1];
    
    // 删除会话
    await env.SESSIONS.delete(`session:${token}`);
    
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: {
        ...headers,
        'Set-Cookie': 'session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'
      }
    });
  } catch (error) {
    console.error('Logout error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), {
      status: 500,
      headers
    });
  }
}

// 获取当前用户信息
async function handleMe(request, env) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  
  try {
    const cookieHeader = request.headers.get('Cookie');
    if (!cookieHeader) {
      return new Response(JSON.stringify({ ok: false, error: 'Not logged in' }), {
        status: 401,
        headers
      });
    }
    
    // 提取session token
    const sessionMatch = cookieHeader.match(/session=([^;]+)/);
    if (!sessionMatch) {
      return new Response(JSON.stringify({ ok: false, error: 'Not logged in' }), {
        status: 401,
        headers
      });
    }
    
    const token = sessionMatch[1];
    
    // 获取会话数据
    const sessionData = await env.SESSIONS.get(`session:${token}`);
    if (!sessionData) {
      return new Response(JSON.stringify({ ok: false, error: 'Not logged in' }), {
        status: 401,
        headers
      });
    }
    
    const session = JSON.parse(sessionData);
    
    // 检查是否过期
    if (session.exp < Date.now()) {
      await env.SESSIONS.delete(`session:${token}`);
      return new Response(JSON.stringify({ ok: false, error: 'Session expired' }), {
        status: 401,
        headers
      });
    }
    
    return new Response(JSON.stringify({ ok: true, username: session.username }), {
      status: 200,
      headers
    });
  } catch (error) {
    console.error('Me error:', error);
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), {
      status: 500,
      headers
    });
  }
}

// 获取用户会话ID
async function getUserIdFromSession(request, env) {
  const cookieHeader = request.headers.get('Cookie');
  if (!cookieHeader) {
    throw new Error('Not logged in');
  }
  
  const sessionMatch = cookieHeader.match(/session=([^;]+)/);
  if (!sessionMatch) {
    throw new Error('Not logged in');
  }
  
  const token = sessionMatch[1];
  const sessionData = await env.SESSIONS.get(`session:${token}`);
  if (!sessionData) {
    throw new Error('Not logged in');
  }
  
  const session = JSON.parse(sessionData);
  if (session.exp < Date.now()) {
    await env.SESSIONS.delete(`session:${token}`);
    throw new Error('Session expired');
  }
  
  return session.userId;
}

// 获取卡片列表
async function handleGetCards(request, env) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  
  try {
    const userId = await getUserIdFromSession(request, env);
    const url = new URL(request.url);
    const query = url.searchParams.get('query') || '';
    const tag = url.searchParams.get('tag') || '';
    const limit = parseInt(url.searchParams.get('limit') || '10');
    const offset = parseInt(url.searchParams.get('offset') || '0');
    
    // 构建查询条件
    let whereClause = 'c.user_id = ?';
    const params = [userId];
    
    if (query) {
      whereClause += ' AND (c.front LIKE ? OR c.back LIKE ?)';
      params.push(`%${query}%`, `%${query}%`);
    }
    
    if (tag) {
      whereClause += ' AND c.tags LIKE ?';
      params.push(`%${tag}%`);
    }
    
    // 获取卡片总数
    const countResult = await env.DB.get(
      `SELECT COUNT(*) as count FROM cards c WHERE ${whereClause}`,
      params
    );
    const total = countResult.count;
    
    // 获取卡片列表
    const cards = await env.DB.all(
      `SELECT c.*, s.due_at FROM cards c 
       LEFT JOIN sr_state s ON c.id = s.card_id 
       WHERE ${whereClause} 
       ORDER BY c.updated_at DESC 
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );
    
    return new Response(JSON.stringify({ 
      ok: true, 
      items: cards.map(card => ({
        id: card.id,
        front: card.front,
        back: card.back,
        tags: card.tags,
        due_at: card.due_at || null
      })),
      total 
    }), {
      status: 200,
      headers
    });
  } catch (error) {
    console.error('Get cards error:', error);
    if (error.message === 'Not logged in' || error.message === 'Session expired') {
      return new Response(JSON.stringify({ ok: false, error: error.message }), {
        status: 401,
        headers
      });
    }
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), {
      status: 500,
      headers
    });
  }
}

// 创建卡片
async function handleCreateCard(request, env) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  
  try {
    const userId = await getUserIdFromSession(request, env);
    const body = await request.json();
    const { front, back, tags } = body;
    
    // 输入验证
    if (!front || !back) {
      return new Response(JSON.stringify({ ok: false, error: 'Front and back are required' }), {
        status: 400,
        headers
      });
    }
    
    if (front.length > 2000 || back.length > 2000) {
      return new Response(JSON.stringify({ ok: false, error: 'Front or back too long' }), {
        status: 400,
        headers
      });
    }
    
    if (tags && tags.length > 200) {
      return new Response(JSON.stringify({ ok: false, error: 'Tags too long' }), {
        status: 400,
        headers
      });
    }
    
    const now = Date.now();
    
    // 创建卡片
    const result = await env.DB.run(
      'INSERT INTO cards (user_id, front, back, tags, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      [userId, front, back, tags || '', now, now]
    );
    
    const cardId = result.meta.last_row_id;
    
    // 初始化sr_state
    await env.DB.run(
      'INSERT INTO sr_state (card_id, user_id, due_at, interval_days, ease_factor, reps, lapses, last_grade, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [cardId, userId, now, 0, 2.5, 0, 0, -1, now]
    );
    
    return new Response(JSON.stringify({ ok: true, id: cardId }), {
      status: 201,
      headers
    });
  } catch (error) {
    console.error('Create card error:', error);
    if (error.message === 'Not logged in' || error.message === 'Session expired') {
      return new Response(JSON.stringify({ ok: false, error: error.message }), {
        status: 401,
        headers
      });
    }
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), {
      status: 500,
      headers
    });
  }
}

// 更新卡片
async function handleUpdateCard(request, env) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  
  try {
    const userId = await getUserIdFromSession(request, env);
    const url = new URL(request.url);
    const cardId = parseInt(url.pathname.split('/')[3]);
    const body = await request.json();
    const { front, back, tags } = body;
    
    // 输入验证
    if (!front || !back) {
      return new Response(JSON.stringify({ ok: false, error: 'Front and back are required' }), {
        status: 400,
        headers
      });
    }
    
    if (front.length > 2000 || back.length > 2000) {
      return new Response(JSON.stringify({ ok: false, error: 'Front or back too long' }), {
        status: 400,
        headers
      });
    }
    
    if (tags && tags.length > 200) {
      return new Response(JSON.stringify({ ok: false, error: 'Tags too long' }), {
        status: 400,
        headers
      });
    }
    
    // 检查卡片是否存在且属于当前用户
    const card = await env.DB.get(
      'SELECT id FROM cards WHERE id = ? AND user_id = ?',
      [cardId, userId]
    );
    
    if (!card) {
      return new Response(JSON.stringify({ ok: false, error: 'Card not found' }), {
        status: 404,
        headers
      });
    }
    
    const now = Date.now();
    
    // 更新卡片
    await env.DB.run(
      'UPDATE cards SET front = ?, back = ?, tags = ?, updated_at = ? WHERE id = ?',
      [front, back, tags || '', now, cardId]
    );
    
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers
    });
  } catch (error) {
    console.error('Update card error:', error);
    if (error.message === 'Not logged in' || error.message === 'Session expired') {
      return new Response(JSON.stringify({ ok: false, error: error.message }), {
        status: 401,
        headers
      });
    }
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), {
      status: 500,
      headers
    });
  }
}

// 删除卡片
async function handleDeleteCard(request, env) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  
  try {
    const userId = await getUserIdFromSession(request, env);
    const url = new URL(request.url);
    const cardId = parseInt(url.pathname.split('/')[3]);
    
    // 检查卡片是否存在且属于当前用户
    const card = await env.DB.get(
      'SELECT id FROM cards WHERE id = ? AND user_id = ?',
      [cardId, userId]
    );
    
    if (!card) {
      return new Response(JSON.stringify({ ok: false, error: 'Card not found' }), {
        status: 404,
        headers
      });
    }
    
    // 删除卡片及其相关数据
    await env.DB.run('DELETE FROM cards WHERE id = ?', [cardId]);
    await env.DB.run('DELETE FROM sr_state WHERE card_id = ?', [cardId]);
    await env.DB.run('DELETE FROM review_log WHERE card_id = ?', [cardId]);
    
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers
    });
  } catch (error) {
    console.error('Delete card error:', error);
    if (error.message === 'Not logged in' || error.message === 'Session expired') {
      return new Response(JSON.stringify({ ok: false, error: error.message }), {
        status: 401,
        headers
      });
    }
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), {
      status: 500,
      headers
    });
  }
}

// 获取下一张复习卡片
async function handleNextReview(request, env) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  
  try {
    const userId = await getUserIdFromSession(request, env);
    const now = Date.now();
    
    // 获取下一张到期的卡片
    const card = await env.DB.get(
      `SELECT c.*, s.due_at, s.interval_days, s.ease_factor, s.reps, s.lapses, s.last_grade
       FROM cards c
       JOIN sr_state s ON c.id = s.card_id
       WHERE c.user_id = ? AND s.due_at <= ?
       ORDER BY s.due_at ASC
       LIMIT 1`,
      [userId, now]
    );
    
    if (!card) {
      return new Response(JSON.stringify({ ok: true, item: null }), {
        status: 200,
        headers
      });
    }
    
    return new Response(JSON.stringify({
      ok: true,
      item: {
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
      }
    }), {
      status: 200,
      headers
    });
  } catch (error) {
    console.error('Next review error:', error);
    if (error.message === 'Not logged in' || error.message === 'Session expired') {
      return new Response(JSON.stringify({ ok: false, error: error.message }), {
        status: 401,
        headers
      });
    }
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), {
      status: 500,
      headers
    });
  }
}

// 提交复习结果
async function handleSubmitReview(request, env) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  
  try {
    const userId = await getUserIdFromSession(request, env);
    const body = await request.json();
    const { card_id, grade } = body;
    
    // 输入验证
    if (grade === undefined || grade < 0 || grade > 5 || !Number.isInteger(grade)) {
      return new Response(JSON.stringify({ ok: false, error: 'Invalid grade' }), {
        status: 400,
        headers
      });
    }
    
    // 获取卡片信息
    const card = await env.DB.get(
      'SELECT c.id, c.user_id, s.due_at, s.interval_days, s.ease_factor, s.reps, s.lapses, s.last_grade, s.updated_at FROM cards c JOIN sr_state s ON c.id = s.card_id WHERE c.id = ? AND c.user_id = ?',
      [card_id, userId]
    );
    
    if (!card) {
      return new Response(JSON.stringify({ ok: false, error: 'Card not found' }), {
        status: 404,
        headers
      });
    }
    
    // 应用间隔重复算法
    const newState = calculateNewState(card, grade);
    
    // 更新sr_state
    await env.DB.run(
      `UPDATE sr_state SET 
       due_at = ?, interval_days = ?, ease_factor = ?, reps = ?, 
       lapses = ?, last_grade = ?, updated_at = ?
       WHERE card_id = ?`,
      [
        newState.due_at, 
        newState.interval_days, 
        newState.ease_factor, 
        newState.reps, 
        newState.lapses, 
        newState.last_grade, 
        Date.now(),
        card_id
      ]
    );
    
    // 记录复习日志
    await env.DB.run(
      'INSERT INTO review_log (user_id, card_id, grade, reviewed_at) VALUES (?, ?, ?, ?)',
      [userId, card_id, grade, Date.now()]
    );
    
    // 通知Durable Object
    const sessionDO = env.REALTIME.idFromName(userId.toString());
    await sessionDO.fetch('/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        event: 'review',
        data: {
          card_id,
          due_at: newState.due_at,
          interval_days: newState.interval_days,
          ease_factor: newState.ease_factor
        }
      })
    });
    
    return new Response(JSON.stringify({
      ok: true,
      due_at: newState.due_at,
      interval_days: newState.interval_days,
      ease_factor: newState.ease_factor
    }), {
      status: 200,
      headers
    });
  } catch (error) {
    console.error('Submit review error:', error);
    if (error.message === 'Not logged in' || error.message === 'Session expired') {
      return new Response(JSON.stringify({ ok: false, error: error.message }), {
        status: 401,
        headers
      });
    }
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), {
      status: 500,
      headers
    });
  }
}

// 间隔重复算法实现
function calculateNewState(card, grade) {
  const now = Date.now();
  let newInterval = card.interval_days;
  let newEaseFactor = card.ease_factor;
  let newReps = card.reps;
  let newLapses = card.lapses;
  
  // 根据grade更新状态
  if (grade < 3) {
    // 失败
    newLapses += 1;
    newReps = 0;
    newInterval = 1;
    newEaseFactor = Math.max(1.3, newEaseFactor - 0.2);
  } else {
    // 成功
    newReps += 1;
    
    // 根据grade调整ease_factor
    if (grade === 3) {
      newEaseFactor = newEaseFactor;
    } else if (grade === 4) {
      newEaseFactor = newEaseFactor + 0.1;
    } else if (grade === 5) {
      newEaseFactor = newEaseFactor + 0.2;
    }
    
    // 计算新的间隔
    if (newReps === 1) {
      newInterval = 1;
    } else if (newReps === 2) {
      newInterval = 3;
    } else {
      newInterval = Math.round(card.interval_days * card.ease_factor);
    }
  }
  
  // 计算新的到期时间
  const newDueAt = now + (newInterval * 24 * 60 * 60 * 1000);
  
  return {
    due_at: newDueAt,
    interval_days: newInterval,
    ease_factor: newEaseFactor,
    reps: newReps,
    lapses: newLapses,
    last_grade: grade
  };
}

// 验证间隔重复算法的示例
function testSpacedRepetition() {
  console.log('=== 间隔重复算法验证示例 ===');
  
  // 示例1: 连续5分3次后 interval_days 的变化趋势
  console.log('\\n示例1: 连续5分3次');
  let card = {
    interval_days: 0,
    ease_factor: 2.5,
    reps: 0,
    lapses: 0,
    last_grade: -1
  };
  
  console.log('初始状态:', card);
  for (let i = 0; i < 3; i++) {
    card = calculateNewState(card, 5);
    console.log(\`第\${i+1}次5分后: interval_days=\${card.interval_days}, ease_factor=\${card.ease_factor}, reps=\${card.reps}\`);
  }
  
  // 示例2: 失败一次后 reps/lapses/interval_days 的变化
  console.log('\\n示例2: 失败一次');
  card = {
    interval_days: 3,
    ease_factor: 2.5,
    reps: 2,
    lapses: 1,
    last_grade: 4
  };
  
  console.log('失败前状态:', card);
  card = calculateNewState(card, 1); // 失败
  console.log('失败后状态:', card);
  
  // 示例3: ease_factor 的上下限与变化方向
  console.log('\\n示例3: ease_factor 的上下限与变化');
  card = {
    interval_days: 3,
    ease_factor: 2.5,
    reps: 2,
    lapses: 1,
    last_grade: 4
  };
  
  console.log('初始状态:', card);
  
  // 测试不同grade对ease_factor的影响
  for (let grade = 0; grade <= 5; grade++) {
    const newState = calculateNewState(card, grade);
    console.log(\`grade=\${grade}时: ease_factor=\${newState.ease_factor}\`);
  }
  
  // 测试ease_factor下限
  card.ease_factor = 1.3; // 设置到下限
  console.log('\\n测试ease_factor下限:', card);
  const newState = calculateNewState(card, 1); // 失败
  console.log('失败后状态:', newState);
}

// 处理实时同步请求
async function handleRealtime(request, env) {
  const headers = {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  
  try {
    const userId = await getUserIdFromSession(request, env);
    
    // 将请求转发到Durable Object
    const sessionDO = env.REALTIME.idFromName(userId.toString());
    const response = await sessionDO.fetch('/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 
        requestId: crypto.randomUUID(),
        timestamp: Date.now()
      })
    });
    
    return new Response(response.body, { headers });
  } catch (error) {
    console.error('Realtime error:', error);
    if (error.message === 'Not logged in' || error.message === 'Session expired') {
      return new Response(JSON.stringify({ ok: false, error: error.message }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return new Response('Internal Server Error', { status: 500 });
  }
}

// Durable Object类
export class SessionDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.clients = new Set();
  }
  
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    
    if (path === '/subscribe' && method === 'POST') {
      return this.handleSubscribe(request);
    } else if (path === '/broadcast' && method === 'POST') {
      return this.handleBroadcast(request);
    } else {
      return new Response('Not Found', { status: 404 });
    }
  }
  
  async handleSubscribe(request) {
    // 创建SSE响应
    const { sendEvents, stream } = this.createSSEStream();
    
    // 添加客户端
    this.clients.add(sendEvents);
    
    // 监听客户端断开连接
    request.signal.addEventListener('abort', () => {
      this.clients.delete(sendEvents);
    });
    
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      }
    });
  }
  
  async handleBroadcast(request) {
    try {
      const body = await request.json();
      const { event, data } = body;
      
      // 广播事件给所有客户端
      const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
      for (const send of this.clients) {
        send(message);
      }
      
      return new Response(JSON.stringify({ ok: true }), {
        headers: { 'Content-Type': 'application/json' }
      });
    } catch (error) {
      console.error('Broadcast error:', error);
      return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  }
  
  createSSEStream() {
    const encoder = new TextEncoder();
    let isClosed = false;
    
    const stream = new ReadableStream({
      start(controller) {
        const send = (data) => {
          if (!isClosed) {
            controller.enqueue(encoder.encode(data));
          }
        };
        
        // 发送ping消息
        const pingInterval = setInterval(() => {
          if (!isClosed) {
            send('event: ping\ndata: \n\n');
          }
        }, 30000);
        
        // 清理函数
        this.cleanup = () => {
          if (!isClosed) {
            clearInterval(pingInterval);
            isClosed = true;
            controller.close();
          }
        };
      },
      cancel() {
        this.cleanup && this.cleanup();
      }
    });
    
    return { sendEvents: (data) => { /* send function */ }, stream };
  }
}

// 导出Durable Object
export { SessionDO };

// 处理前端页面
async function handleFrontend(request, env) {
  const headers = {
    'Content-Type': 'text/html',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  
  try {
    // 检查用户登录状态
    let user = null;
    try {
      user = await handleMe(request, env);
      if (user.status === 200) {
        const userData = await user.json();
        user = userData.username;
      } else {
        user = null;
      }
    } catch (e) {
      user = null;
    }
    
    // 返回SPA页面
    const html = generateSPA(user);
    return new Response(html, {
      status: 200,
      headers
    });
  } catch (error) {
    console.error('Frontend error:', error);
    return new Response('Internal Server Error', { status: 500 });
  }
}

// 获取统计信息
async function handleStats(request, env) {
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  
  try {
    const userId = await getUserIdFromSession(request, env);
    const now = Date.now();
    const todayStart = new Date(now).setHours(0, 0, 0, 0);
    
    // 获取今日到期卡片数
    const dueCountResult = await env.DB.get(
      `SELECT COUNT(*) as count FROM cards c 
       JOIN sr_state s ON c.id = s.card_id 
       WHERE c.user_id = ? AND s.due_at <= ? AND s.due_at >= ?`,
      [userId, now, todayStart]
    );
    const dueCount = dueCountResult.count;
    
    // 获取今日已复习卡片数
    const reviewedCountResult = await env.DB.get(
      `SELECT COUNT(DISTINCT card_id) as count FROM review_log 
       WHERE user_id = ? AND reviewed_at >= ?`,
      [userId, todayStart]
    );
    const reviewedCount = reviewedCountResult.count;
    
    // 获取平均评分
    const averageGradeResult = await env.DB.get(
      `SELECT AVG(grade) as avg_grade FROM review_log 
       WHERE user_id = ?`,
      [userId]
    );
    const averageGrade = averageGradeResult.avg_grade || 0;
    
    return new Response(JSON.stringify({ 
      ok: true, 
      dueCount, 
      reviewedCount, 
      averageGrade 
    }), {
      status: 200,
      headers
    });
  } catch (error) {
    console.error('Stats error:', error);
    if (error.message === 'Not logged in' || error.message === 'Session expired') {
      return new Response(JSON.stringify({ ok: false, error: error.message }), {
        status: 401,
        headers
      });
    }
    return new Response(JSON.stringify({ ok: false, error: 'Internal server error' }), {
      status: 500,
      headers
    });
  }
}

// 生成SPA页面
function generateSPA(user) {
  const username = user || '';
  
  return `
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Spaced Repetition学习卡</title>
  <style>
    * {
      margin: 0;
      padding: 0;
      box-sizing: border-box;
    }
    
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      line-height: 1.6;
      color: #333;
      background-color: #f5f5f5;
    }
    
    .container {
      max-width: 1200px;
      margin: 0 auto;
      padding: 20px;
    }
    
    header {
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      padding: 1rem;
      border-radius: 8px;
      margin-bottom: 2rem;
      box-shadow: 0 2px 10px rgba(0,0,0,0.1);
    }
    
    header h1 {
      font-size: 2rem;
      margin-bottom: 0.5rem;
    }
    
    .user-info {
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    
    .nav {
      display: flex;
      gap: 1rem;
      margin-bottom: 2rem;
    }
    
    .nav button {
      padding: 0.5rem 1rem;
      border: none;
      border-radius: 4px;
      background: #667eea;
      color: white;
      cursor: pointer;
      transition: background 0.3s;
    }
    
    .nav button:hover {
      background: #5a67d8;
    }
    
    .nav button.active {
      background: #764ba2;
    }
    
    .content {
      background: white;
      padding: 2rem;
      border-radius: 8px;
      box-shadow: 0 2px 10px rgba(0,0,0,0.1);
    }
    
    .hidden {
      display: none;
    }
    
    .form-group {
      margin-bottom: 1rem;
    }
    
    .form-group label {
      display: block;
      margin-bottom: 0.5rem;
      font-weight: bold;
    }
    
    .form-group input,
    .form-group textarea,
    .form-group select {
      width: 100%;
      padding: 0.5rem;
      border: 1px solid #ddd;
      border-radius: 4px;
      font-size: 1rem;
    }
    
    .form-group textarea {
      min-height: 100px;
      resize: vertical;
    }
    
    .btn {
      padding: 0.5rem 1rem;
      border: none;
      border-radius: 4px;
      background: #667eea;
      color: white;
      cursor: pointer;
      font-size: 1rem;
      transition: background 0.3s;
    }
    
    .btn:hover {
      background: #5a67d8;
    }
    
    .btn-danger {
      background: #e53e3e;
    }
    
    .btn-danger:hover {
      background: #c53030;
    }
    
    .btn-success {
      background: #38a169;
    }
    
    .btn-success:hover {
      background: #2f855a;
    }
    
    .card-list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
      gap: 1rem;
      margin-top: 1rem;
    }
    
    .card-item {
      border: 1px solid #ddd;
      border-radius: 8px;
      padding: 1rem;
      background: white;
      box-shadow: 0 2px 4px rgba(0,0,0,0.1);
    }
    
    .card-front {
      font-weight: bold;
      margin-bottom: 0.5rem;
    }
    
    .card-back {
      color: #666;
      margin-bottom: 0.5rem;
    }
    
    .card-tags {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      margin-bottom: 0.5rem;
    }
    
    .tag {
      background: #e2e8f0;
      padding: 0.25rem 0.5rem;
      border-radius: 4px;
      font-size: 0.875rem;
    }
    
    .card-stats {
      display: flex;
      justify-content: space-between;
      font-size: 0.875rem;
      color: #666;
    }
    
    .review-card {
      text-align: center;
      max-width: 600px;
      margin: 0 auto;
    }
    
    .review-question {
      font-size: 1.5rem;
      margin-bottom: 2rem;
      padding: 2rem;
      background: #f7fafc;
      border-radius: 8px;
      min-height: 150px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    
    .review-answer {
      display: none;
      font-size: 1.5rem;
      margin-bottom: 2rem;
      padding: 2rem;
      background: #f7fafc;
      border-radius: 8px;
      min-height: 150px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    
    .review-buttons {
      display: grid;
      grid-template-columns: repeat(6, 1fr);
      gap: 0.5rem;
    }
    
    .review-btn {
      padding: 0.75rem;
      border: none;
      border-radius: 4px;
      background: #e2e8f0;
      color: #2d3746;
      cursor: pointer;
      font-size: 1rem;
      transition: all 0.3s;
    }
    
    .review-btn:hover {
      background: #cbd5e0;
    }
    
    .review-btn:nth-child(1) {
      background: #e53e3e;
      color: white;
    }
    
    .review-btn:nth-child(1):hover {
      background: #c53030;
    }
    
    .review-btn:nth-child(2) {
      background: #dd6b20;
      color: white;
    }
    
    .review-btn:nth-child(2):hover {
      background: #c05621;
    }
    
    .review-btn:nth-child(3) {
      background: #d69e2e;
      color: white;
    }
    
    .review-btn:nth-child(3):hover {
      background: #b78123;
    }
    
    .review-btn:nth-child(4) {
      background: #38a169;
      color: white;
    }
    
    .review-btn:nth-child(4):hover {
      background: #2f855a;
    }
    
    .review-btn:nth-child(5) {
      background: #3182ce;
      color: white;
    }
    
    .review-btn:nth-child(5):hover {
      background: #2b6cb0;
    }
    
    .review-btn:nth-child(6) {
      background: #805ad5;
      color: white;
    }
    
    .review-btn:nth-child(6):hover {
      background: #6b46c1;
    }
    
    .stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 1rem;
      margin-top: 2rem;
    }
    
    .stat-card {
      background: white;
      padding: 1.5rem;
      border-radius: 8px;
      box-shadow: 0 2px 4px rgba(0,0,0,0.1);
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
      font-size: 0.875rem;
    }
    
    .search-bar {
      display: flex;
      gap: 0.5rem;
      margin-bottom: 1rem;
    }
    
    .search-bar input {
      flex: 1;
      padding: 0.5rem;
      border: 1px solid #ddd;
      border-radius: 4px;
    }
    
    .search-bar button {
      padding: 0.5rem 1rem;
      background: #667eea;
      color: white;
      border: none;
      border-radius: 4px;
      cursor: pointer;
    }
    
    .pagination {
      display: flex;
      justify-content: center;
      gap: 0.5rem;
      margin-top: 1rem;
    }
    
    .pagination button {
      padding: 0.5rem 1rem;
      border: 1px solid #ddd;
      background: white;
      cursor: pointer;
      border-radius: 4px;
    }
    
    .pagination button.active {
      background: #667eea;
      color: white;
      border-color: #667eea;
    }
    
    .pagination button:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    
    .alert {
      padding: 1rem;
      margin-bottom: 1rem;
      border-radius: 4px;
    }
    
    .alert-success {
      background: #c6f6d5;
      color: #22543d;
      border: 1px solid #9ae6b4;
    }
    
    .alert-error {
      background: #fed7d7;
      color: #742a2a;
      border: 1px solid #feb2b2;
    }
    
    .login-form {
      max-width: 400px;
      margin: 2rem auto;
      padding: 2rem;
      background: white;
      border-radius: 8px;
      box-shadow: 0 2px 10px rgba(0,0,0,0.1);
    }
    
    .login-form h2 {
      text-align: center;
      margin-bottom: 1.5rem;
      color: #333;
    }
    
    .login-form .form-group {
      margin-bottom: 1rem;
    }
    
    .login-form .btn {
      width: 100%;
      padding: 0.75rem;
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>Spaced Repetition学习卡</h1>
      <div class="user-info">
        <div>欢迎, <span id="username">${username || '访客'}</span>!</div>
        <button id="logout-btn" class="btn ${username ? '' : 'hidden'}">登出</button>
      </div>
    </header>
    
    <div class="nav ${username ? '' : 'hidden'}">
      <button id="dashboard-btn" class="active">仪表板</button>
      <button id="cards-btn">卡片</button>
      <button id="review-btn">复习</button>
    </div>
    
    <div id="alert-container"></div>
    
    <div id="content" class="content">
      <!-- 内容将通过JavaScript动态加载 -->
    </div>
  </div>
  
  <script>
    // 全局变量
    let currentUser = '${username}';
    let currentView = 'dashboard';
    let currentCard = null;
    let eventSource = null;
    
    // DOM元素
    const usernameEl = document.getElementById('username');
    const logoutBtn = document.getElementById('logout-btn');
    const dashboardBtn = document.getElementById('dashboard-btn');
    const cardsBtn = document.getElementById('cards-btn');
    const reviewBtn = document.getElementById('review-btn');
    const contentEl = document.getElementById('content');
    const alertContainer = document.getElementById('alert-container');
    
    // 初始化
    document.addEventListener('DOMContentLoaded', function() {
      // 绑定事件
      logoutBtn.addEventListener('click', handleLogout);
      dashboardBtn.addEventListener('click', () => showView('dashboard'));
      cardsBtn.addEventListener('click', () => showView('cards'));
      reviewBtn.addEventListener('click', () => showView('review'));
      
      // 显示仪表板
      showView('dashboard');
      
      // 如果用户已登录，启动实时连接
      if (currentUser) {
        startRealtimeConnection();
      }
    });
    
    // 显示视图
    function showView(view) {
      currentView = view;
      
      // 更新导航按钮状态
      dashboardBtn.classList.toggle('active', view === 'dashboard');
      cardsBtn.classList.toggle('active', view === 'cards');
      reviewBtn.classList.toggle('active', view === 'review');
      
      // 显示对应视图内容
      switch(view) {
        case 'dashboard':
          showDashboard();
          break;
        case 'cards':
          showCards();
          break;
        case 'review':
          showReview();
          break;
      }
    }
    
    // 显示仪表板
    async function showDashboard() {
      try {
        const meResponse = await fetch('/api/me');
        if (!meResponse.ok) {
          showLoginView(true);
          return;
        }
        
        const meData = await meResponse.json();
        currentUser = meData.username;
        usernameEl.textContent = currentUser;
        showLoginView(false);
        
        // 获取统计信息
        const statsResponse = await fetch('/api/stats');
        const stats = statsResponse.ok ? await statsResponse.json() : null;
        
        contentEl.innerHTML = \`
          <h2>仪表板</h2>
          \${stats && stats.ok ? \`
            <div class="stats">
              <div class="stat-card">
                <div class="stat-value">\${stats.dueCount || 0}</div>
                <div class="stat-label">今日到期</div>
              </div>
              <div class="stat-card">
                <div class="stat-value">\${stats.reviewedCount || 0}</div>
                <div class="stat-label">今日已复习</div>
              </div>
              <div class="stat-card">
                <div class="stat-value">\${stats.averageGrade ? (stats.averageGrade).toFixed(1) : '0.0'}</div>
                <div class="stat-label">平均评分</div>
              </div>
            </div>
          \` : \`
            <div class="stats">
              <div class="stat-card">
                <div class="stat-value">0</div>
                <div class="stat-label">今日到期</div>
              </div>
              <div class="stat-card">
                <div class="stat-value">0</div>
                <div class="stat-label">今日已复习</div>
              </div>
              <div class="stat-card">
                <div class="stat-value">0.0</div>
                <div class="stat-label">平均评分</div>
              </div>
            </div>
          \`}
        \`;
      } catch (error) {
        showAlert('获取仪表板数据失败', 'error');
      }
    }
    
    // 显示卡片管理页面
    async function showCards() {
      try {
        const response = await fetch('/api/me');
        if (!response.ok) {
          showLoginView(true);
          return;
        }
        
        // 获取卡片列表
        const cardsResponse = await fetch('/api/cards');
        const cardsData = await cardsResponse.json();
        
        contentEl.innerHTML = \`
          <h2>卡片管理</h2>
          <div class="search-bar">
            <input type="text" id="search-input" placeholder="搜索卡片...">
            <button id="search-btn">搜索</button>
            <button id="add-card-btn">新建卡片</button>
          </div>
          <div class="card-list" id="card-list">
            \${cardsData.items.map(card => \`
              <div class="card-item" data-id="\${card.id}">
                <div class="card-front">\${card.front}</div>
                <div class="card-back">\${card.back}</div>
                <div class="card-tags">\${card.tags ? card.tags.split(',').map(tag => '<span class="tag">' + tag + '</span>').join('') : ''}</div>
                <div class="card-stats">
                  <span>到期: \${card.due_at ? new Date(card.due_at).toLocaleDateString() : '立即'}</span>
                </div>
                <div style="margin-top: 1rem;">
                  <button class="btn edit-card" data-id="\${card.id}">编辑</button>
                  <button class="btn btn-danger delete-card" data-id="\${card.id}">删除</button>
                </div>
              </div>
            \`).join('')}
          </div>
        \`;
        
        // 绑定事件
        document.getElementById('search-btn').addEventListener('click', searchCards);
        document.getElementById('add-card-btn').addEventListener('click', () => showAddCardForm());
        document.querySelectorAll('.edit-card').forEach(btn => {
          btn.addEventListener('click', () => showEditCardForm(btn.dataset.id));
        });
        document.querySelectorAll('.delete-card').forEach(btn => {
          btn.addEventListener('click', () => deleteCard(btn.dataset.id));
        });
      } catch (error) {
        showAlert('获取卡片列表失败', 'error');
      }
    }
    
    // 显示复习页面
    async function showReview() {
      try {
        const response = await fetch('/api/me');
        if (!response.ok) {
          showLoginView(true);
          return;
        }
        
        // 获取下一张卡片
        const nextResponse = await fetch('/api/review/next');
        const nextData = await nextResponse.json();
        
        if (nextData.item) {
          currentCard = nextData.item;
          contentEl.innerHTML = \`
            <h2>复习卡片</h2>
            <div class="review-card">
              <div class="review-question" id="question">\${currentCard.front}</div>
              <div class="review-answer" id="answer">\${currentCard.back}</div>
              <button class="btn" id="show-answer-btn">显示答案</button>
              <div class="review-buttons" id="review-buttons" style="display: none;">
                <button class="review-btn" data-grade="0">0</button>
                <button class="review-btn" data-grade="1">1</button>
                <button class="review-btn" data-grade="2">2</button>
                <button class="review-btn" data-grade="3">3</button>
                <button class="review-btn" data-grade="4">4</button>
                <button class="review-btn" data-grade="5">5</button>
              </div>
            </div>
          \`;
          
          // 绑定事件
          document.getElementById('show-answer-btn').addEventListener('click', () => {
            document.getElementById('question').style.display = 'none';
            document.getElementById('answer').style.display = 'flex';
            document.getElementById('show-answer-btn').style.display = 'none';
            document.getElementById('review-buttons').style.display = 'grid';
          });
          
          document.querySelectorAll('.review-btn').forEach(btn => {
            btn.addEventListener('click', () => submitReview(parseInt(btn.dataset.grade)));
          });
        } else {
          contentEl.innerHTML = \`
            <h2>复习卡片</h2>
            <div style="text-align: center; padding: 2rem;">
              <h3>没有需要复习的卡片</h3>
              <p>恭喜你！今天已经完成了所有卡片的复习。</p>
            </div>
          \`;
        }
      } catch (error) {
        showAlert('获取复习卡片失败', 'error');
      }
    }
    
    // 显示登录页面
    function showLoginView(show) {
      const loginForm = \`
        <div class="login-form">
          <h2>登录</h2>
          <div class="form-group">
            <label for="login-username">用户名</label>
            <input type="text" id="login-username" required>
          </div>
          <div class="form-group">
            <label for="login-password">密码</label>
            <input type="password" id="login-password" required>
          </div>
          <button class="btn" id="login-submit">登录</button>
          <p style="text-align: center; margin-top: 1rem;">还没有账户？<a href="#" id="show-register">注册</a></p>
        </div>
      \`;
      
      const registerForm = \`
        <div class="login-form">
          <h2>注册</h2>
          <div class="form-group">
            <label for="register-username">用户名</label>
            <input type="text" id="register-username" required>
          </div>
          <div class="form-group">
            <label for="register-password">密码</label>
            <input type="password" id="register-password" required>
          </div>
          <button class="btn" id="register-submit">注册</button>
          <p style="text-align: center; margin-top: 1rem;">已有账户？<a href="#" id="show-login">登录</a></p>
        </div>
      \`;
      
      if (show) {
        contentEl.innerHTML = registerForm;
        
        // 绑定事件
        document.getElementById('show-login').addEventListener('click', (e) => {
          e.preventDefault();
          contentEl.innerHTML = loginForm;
          bindLoginEvents();
        });
        bindRegisterEvents();
      } else {
        contentEl.innerHTML = loginForm;
        bindLoginEvents();
      }
    }
    
    // 绑定登录事件
    function bindLoginEvents() {
      document.getElementById('login-submit').addEventListener('click', handleLogin);
      document.getElementById('show-register').addEventListener('click', (e) => {
        e.preventDefault();
        showLoginView(true);
      });
    }
    
    // 绑定注册事件
    function bindRegisterEvents() {
      document.getElementById('register-submit').addEventListener('click', handleRegister);
      document.getElementById('show-login').addEventListener('click', (e) => {
        e.preventDefault();
        showLoginView(false);
      });
    }
    
    // 处理登录
    async function handleLogin() {
      const username = document.getElementById('login-username').value;
      const password = document.getElementById('login-password').value;
      
      if (!username || !password) {
        showAlert('请填写用户名和密码', 'error');
        return;
      }
      
      try {
        const response = await fetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password })
        });
        
        if (response.ok) {
          const data = await response.json();
          currentUser = data.username;
          usernameEl.textContent = currentUser;
          document.getElementById('logout-btn').classList.remove('hidden');
          showView('dashboard');
          startRealtimeConnection();
        } else {
          const errorData = await response.json();
          showAlert(errorData.error || '登录失败', 'error');
        }
      } catch (error) {
        showAlert('登录请求失败', 'error');
      }
    }
    
    // 处理注册
    async function handleRegister() {
      const username = document.getElementById('register-username').value;
      const password = document.getElementById('register-password').value;
      
      if (!username || !password) {
        showAlert('请填写用户名和密码', 'error');
        return;
      }
      
      try {
        const response = await fetch('/api/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password })
        });
        
        if (response.ok) {
          showAlert('注册成功，请登录', 'success');
          showLoginView(false);
        } else {
          const errorData = await response.json();
          showAlert(errorData.error || '注册失败', 'error');
        }
      } catch (error) {
        showAlert('注册请求失败', 'error');
      }
    }
    
    // 处理登出
    async function handleLogout() {
      try {
        const response = await fetch('/api/logout', {
          method: 'POST'
        });
        
        if (response.ok) {
          currentUser = null;
          usernameEl.textContent = '访客';
          document.getElementById('logout-btn').classList.add('hidden');
          showView('dashboard');
          stopRealtimeConnection();
        } else {
          showAlert('登出失败', 'error');
        }
      } catch (error) {
        showAlert('登出请求失败', 'error');
      }
    }
    
    // 显示添加卡片表单
    function showAddCardForm() {
      const form = \`
        <div class="login-form">
          <h2>新建卡片</h2>
          <div class="form-group">
            <label for="card-front">正面</label>
            <textarea id="card-front" required></textarea>
          </div>
          <div class="form-group">
            <label for="card-back">背面</label>
            <textarea id="card-back" required></textarea>
          </div>
          <div class="form-group">
            <label for="card-tags">标签 (用逗号分隔)</label>
            <input type="text" id="card-tags">
          </div>
          <button class="btn" id="save-card">保存</button>
          <button class="btn btn-danger" id="cancel-card">取消</button>
        </div>
      \`;
      
      contentEl.innerHTML = form;
      
      // 绑定事件
      document.getElementById('save-card').addEventListener('click', saveCard);
      document.getElementById('cancel-card').addEventListener('click', () => showCards());
    }
    
    // 保存卡片
    async function saveCard() {
      const front = document.getElementById('card-front').value;
      const back = document.getElementById('card-back').value;
      const tags = document.getElementById('card-tags').value;
      
      if (!front || !back) {
        showAlert('请填写正面和背面', 'error');
        return;
      }
      
      try {
        const response = await fetch('/api/cards', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ front, back, tags })
        });
        
        if (response.ok) {
          showAlert('卡片保存成功', 'success');
          showCards();
        } else {
          const errorData = await response.json();
          showAlert(errorData.error || '保存失败', 'error');
        }
      } catch (error) {
        showAlert('保存请求失败', 'error');
      }
    }
    
    // 删除卡片
    async function deleteCard(cardId) {
      if (!confirm('确定要删除这张卡片吗？')) {
        return;
      }
      
      try {
        const response = await fetch('/api/cards/' + cardId, {
          method: 'DELETE'
        });
        
        if (response.ok) {
          showAlert('卡片删除成功', 'success');
          showCards();
        } else {
          const errorData = await response.json();
          showAlert(errorData.error || '删除失败', 'error');
        }
      } catch (error) {
        showAlert('删除请求失败', 'error');
      }
    }
    
    // 提交复习结果
    async function submitReview(grade) {
      if (!currentCard) {
        showAlert('没有可提交的卡片', 'error');
        return;
      }
      
      try {
        const response = await fetch('/api/review/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ card_id: currentCard.id, grade })
        });
        
        if (response.ok) {
          const data = await response.json();
          showAlert('评分已提交', 'success');
          
          // 更新实时统计
          if (eventSource) {
            // 实时连接会自动更新
          }
          
          // 重新加载复习页面
          showReview();
        } else {
          const errorData = await response.json();
          showAlert(errorData.error || '提交失败', 'error');
        }
      } catch (error) {
        showAlert('提交请求失败', 'error');
      }
    }
    
    // 显示搜索卡片
    async function searchCards() {
      const query = document.getElementById('search-input').value;
      // 这里可以实现搜索功能
      showAlert('搜索功能待实现', 'info');
    }
    
    // 显示消息
    function showAlert(message, type) {
      const alert = document.createElement('div');
      alert.className = \`alert alert-\${type}\`;
      alert.textContent = message;
      alertContainer.appendChild(alert);
      
      // 3秒后自动移除
      setTimeout(() => {
        alert.remove();
      }, 3000);
    }
    
    // 启动实时连接
    function startRealtimeConnection() {
      if ('EventSource' in window) {
        eventSource = new EventSource('/api/realtime');
        
        eventSource.addEventListener('review', function(event) {
          // 当收到复习事件时，刷新统计信息
          if (currentView === 'dashboard') {
            showDashboard();
          }
        });
        
        eventSource.onerror = function(event) {
          console.error('SSE error:', event);
        };
      }
    }
    
    // 停止实时连接
    function stopRealtimeConnection() {
      if (eventSource) {
        eventSource.close();
        eventSource = null;
      }
    }
  </script>
</body>
</html>
  `;
}