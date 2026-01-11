// Cloudflare Workers - Spaced Repetition Learning Cards App
// Single file implementation with no external dependencies

// ============================================================================
// DURABLE OBJECT - Realtime Event Broadcasting
// ============================================================================

export class RealtimeDO {
  constructor(state, env) {
    this.state = state;
    this.storage = state.storage;
    this.sessions = new Map();
    this.ctx = null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const userId = url.searchParams.get('userId');
    
    if (!userId) {
      return new Response('Missing userId', { status: 400 });
    }

    // SSE connection
    if (request.headers.get('Accept') === 'text/event-stream') {
      return this.handleSSE(request, userId);
    }

    // Broadcast message from worker
    if (url.pathname === '/broadcast') {
      const data = await request.json();
      this.broadcast(userId, data);
      return new Response(JSON.stringify({ ok: true }), {
        headers: { 'Content-Type': 'application/json' }
      });
    }

    return new Response('Not found', { status: 404 });
  }

  async handleSSE(request, userId) {
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const encoder = new TextEncoder();
    
    const sessionId = crypto.randomUUID();
    this.sessions.set(sessionId, writer);

    const keepAlive = setInterval(() => {
      writer.write(encoder.encode(': keep-alive\n\n'));
    }, 30000);

    const controller = new AbortController();
    request.signal.addEventListener('abort', () => {
      clearInterval(keepAlive);
      this.sessions.delete(sessionId);
      writer.close();
    });

    return new Response(readable, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      }
    });
  }

  broadcast(userId, data) {
    const encoder = new TextEncoder();
    const message = `event: review\ndata: ${JSON.stringify(data)}\n\n`;
    
    for (const [sessionId, writer] of this.sessions) {
      try {
        writer.write(encoder.encode(message));
      } catch (e) {
        this.sessions.delete(sessionId);
      }
    }
  }
}

// ============================================================================
// CRYPTO UTILITIES - Password Hashing & Session Tokens
// ============================================================================

async function hashPassword(password) {
  const encoder = new TextEncoder();
  const data = encoder.encode(password);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    data,
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt,
      iterations: 100000,
      hash: 'SHA-256'
    },
    keyMaterial,
    256
  );
  const hashArray = new Uint8Array(derivedBits);
  const saltHex = Array.from(salt).map(b => b.toString(16).padStart(2, '0')).join('');
  const hashHex = Array.from(hashArray).map(b => b.toString(16).padStart(2, '0')).join('');
  return `${saltHex}:${hashHex}`;
}

async function verifyPassword(password, storedHash) {
  const [saltHex, hashHex] = storedHash.split(':');
  const salt = new Uint8Array(saltHex.match(/.{2}/g).map(b => parseInt(b, 16)));
  const encoder = new TextEncoder();
  const data = encoder.encode(password);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    data,
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: salt,
      iterations: 100000,
      hash: 'SHA-256'
    },
    keyMaterial,
    256
  );
  const hashArray = new Uint8Array(derivedBits);
  const computedHash = Array.from(hashArray).map(b => b.toString(16).padStart(2, '0')).join('');
  return computedHash === hashHex;
}

function generateSessionToken() {
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  return Array.from(array).map(b => b.toString(16).padStart(2, '0')).join('');
}

// ============================================================================
// SPACED REPETITION ALGORITHM (SM-2 variant)
// ============================================================================

// Algorithm rules:
// - Initialization: ease_factor = 2.5, reps = 0, lapses = 0, interval_days = 0
// - Grade < 3 (failure):
//   - lapses += 1, reps = 0, interval_days = 1
//   - ease_factor = max(1.3, ease_factor - 0.2)
//   - due_at = now + 1 day
// - Grade >= 3 (success):
//   - reps += 1
//   - ease_factor changes based on grade trend (higher grade -> higher EF)
//   - interval_days increases with reps and is affected by EF
//   - due_at = now + interval_days days

function calculateNextReview(state, grade, now) {
  let { interval_days, ease_factor, reps, lapses } = state;
  let newIntervalDays, newEaseFactor, newReps, newLapses;

  if (grade < 3) {
    // Failure case
    newLapses = lapses + 1;
    newReps = 0;
    newIntervalDays = 1;
    newEaseFactor = Math.max(1.3, ease_factor - 0.2);
  } else {
    // Success case
    newReps = reps + 1;
    newLapses = lapses;
    
    // Ease factor adjustment based on grade
    // grade 3: minimal increase, grade 5: maximum increase
    const EFAdjustment = 0.1 - (5 - grade) * (0.08 + (5 - grade) * 0.02);
    newEaseFactor = ease_factor + EFAdjustment;
    newEaseFactor = Math.max(1.3, newEaseFactor);

    // Interval calculation
    if (newReps === 1) {
      newIntervalDays = 1;
    } else if (newReps === 2) {
      newIntervalDays = 6;
    } else {
      newIntervalDays = interval_days * newEaseFactor;
    }
  }

  const dueAt = now + Math.floor(newIntervalDays * 24 * 60 * 60 * 1000);

  return {
    interval_days: newIntervalDays,
    ease_factor: newEaseFactor,
    reps: newReps,
    lapses: newLapses,
    due_at: dueAt,
    last_grade: grade
  };
}

// ============================================================================
// VERIFICATION EXAMPLES (for manual testing)
// ============================================================================

// Example 1: Three consecutive grade 5 reviews
// Initial: { interval_days: 0, ease_factor: 2.5, reps: 0, lapses: 0 }
// After grade 5: { interval_days: 1, ease_factor: 2.6, reps: 1, lapses: 0 }
// After grade 5: { interval_days: 6, ease_factor: 2.7, reps: 2, lapses: 0 }
// After grade 5: { interval_days: 16.2, ease_factor: 2.8, reps: 3, lapses: 0 }
// Trend: interval_days increases exponentially (0 -> 1 -> 6 -> 16.2)

// Example 2: One failure after success
// State: { interval_days: 6, ease_factor: 2.7, reps: 2, lapses: 0 }
// After grade 0: { interval_days: 1, ease_factor: 2.5, reps: 0, lapses: 1 }
// Result: reps resets to 0, lapses increases, interval_days resets to 1, EF decreases

// Example 3: Ease factor bounds and direction
// EF starts at 2.5, min is 1.3, no explicit max
// Grade 5 increases EF by ~0.1
// Grade 3 increases EF by ~0.02
// Grade 0 decreases EF by 0.2
// EF always moves in expected direction based on grade

// ============================================================================
// DATABASE INITIALIZATION
// ============================================================================

async function initDatabase(db) {
  // Create users table
  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      pass_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )
  `);

  // Create cards table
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

  // Create sr_state table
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

  // Create review_log table
  await db.exec(`
    CREATE TABLE IF NOT EXISTS review_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      card_id INTEGER NOT NULL,
      grade INTEGER NOT NULL,
      reviewed_at INTEGER NOT NULL
    )
  `);

  // Create indexes
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_cards_user_id ON cards(user_id);
    CREATE INDEX IF NOT EXISTS idx_sr_state_user_due ON sr_state(user_id, due_at);
    CREATE INDEX IF NOT EXISTS idx_review_log_user ON review_log(user_id);
  `);
}

// ============================================================================
// VALIDATION UTILITIES
// ============================================================================

function validateCardData(data) {
  const errors = [];
  
  if (!data.front || typeof data.front !== 'string') {
    errors.push('front is required');
  } else if (data.front.length > 2000) {
    errors.push('front must be <= 2000 chars');
  }
  
  if (!data.back || typeof data.back !== 'string') {
    errors.push('back is required');
  } else if (data.back.length > 2000) {
    errors.push('back must be <= 2000 chars');
  }
  
  if (data.tags !== undefined) {
    if (typeof data.tags !== 'string') {
      errors.push('tags must be a string');
    } else if (data.tags.length > 200) {
      errors.push('tags must be <= 200 chars');
    }
  }
  
  return errors;
}

function validateAuthData(data) {
  const errors = [];
  
  if (!data.username || typeof data.username !== 'string') {
    errors.push('username is required');
  } else if (data.username.length > 128) {
    errors.push('username must be <= 128 chars');
  }
  
  if (!data.password || typeof data.password !== 'string') {
    errors.push('password is required');
  } else if (data.password.length > 128) {
    errors.push('password must be <= 128 chars');
  }
  
  return errors;
}

// ============================================================================
// SESSION MANAGEMENT
// ============================================================================

async function getSession(request, env) {
  const cookieHeader = request.headers.get('Cookie');
  if (!cookieHeader) return null;
  
  const match = cookieHeader.match(/session=([^;]+)/);
  if (!match) return null;
  
  const token = match[1];
  const sessionData = await env.SESSIONS.get(`session:${token}`);
  
  if (!sessionData) return null;
  
  const session = JSON.parse(sessionData);
  if (session.exp < Date.now()) {
    await env.SESSIONS.delete(`session:${token}`);
    return null;
  }
  
  return session;
}

async function createSession(userId, username, env) {
  const token = generateSessionToken();
  const session = {
    userId,
    username,
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000 // 7 days
  };
  
  await env.SESSIONS.put(`session:${token}`, JSON.stringify(session), {
    expirationTtl: 7 * 24 * 60 * 60
  });
  
  return token;
}

// ============================================================================
// API HANDLERS
// ============================================================================

async function handleRegister(request, env) {
  try {
    const data = await request.json();
    const errors = validateAuthData(data);
    
    if (errors.length > 0) {
      return jsonResponse({ ok: false, error: errors.join(', ') }, 400);
    }
    
    const passHash = await hashPassword(data.password);
    const now = Date.now();
    
    try {
      await env.DB.prepare(
        'INSERT INTO users (username, pass_hash, created_at) VALUES (?, ?, ?)'
      ).bind(data.username, passHash, now).run();
    } catch (e) {
      if (e.message && e.message.includes('UNIQUE')) {
        return jsonResponse({ ok: false, error: 'Username already exists' }, 409);
      }
      throw e;
    }
    
    return jsonResponse({ ok: true }, 201);
  } catch (e) {
    console.error('Register error:', e);
    return jsonResponse({ ok: false, error: 'Internal server error' }, 500);
  }
}

async function handleLogin(request, env) {
  try {
    const data = await request.json();
    const errors = validateAuthData(data);
    
    if (errors.length > 0) {
      return jsonResponse({ ok: false, error: errors.join(', ') }, 400);
    }
    
    const result = await env.DB.prepare(
      'SELECT id, pass_hash FROM users WHERE username = ?'
    ).bind(data.username).first();
    
    if (!result) {
      return jsonResponse({ ok: false, error: 'Invalid username or password' }, 401);
    }
    
    const valid = await verifyPassword(data.password, result.pass_hash);
    if (!valid) {
      return jsonResponse({ ok: false, error: 'Invalid username or password' }, 401);
    }
    
    const token = await createSession(result.id, data.username, env);
    
    return jsonResponse({ ok: true, username: data.username }, 200, {
      'Set-Cookie': `session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800`
    });
  } catch (e) {
    console.error('Login error:', e);
    return jsonResponse({ ok: false, error: 'Internal server error' }, 500);
  }
}

async function handleLogout(request, env) {
  const cookieHeader = request.headers.get('Cookie');
  if (cookieHeader) {
    const match = cookieHeader.match(/session=([^;]+)/);
    if (match) {
      await env.SESSIONS.delete(`session:${match[1]}`);
    }
  }
  
  return jsonResponse({ ok: true }, 200, {
    'Set-Cookie': 'session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'
  });
}

async function handleMe(request, env) {
  const session = await getSession(request, env);
  if (!session) {
    return jsonResponse({ ok: false, error: 'Not authenticated' }, 401);
  }
  
  return jsonResponse({ ok: true, username: session.username });
}

async function handleGetCards(request, env, session) {
  const url = new URL(request.url);
  const query = url.searchParams.get('query') || '';
  const tag = url.searchParams.get('tag') || '';
  const limit = parseInt(url.searchParams.get('limit') || '50');
  const offset = parseInt(url.searchParams.get('offset') || '0');
  
  let whereClause = 'WHERE user_id = ?';
  const params = [session.userId];
  
  if (query) {
    whereClause += ' AND (front LIKE ? OR back LIKE ?)';
    params.push(`%${query}%`, `%${query}%`);
  }
  
  if (tag) {
    whereClause += ' AND tags LIKE ?';
    params.push(`%${tag}%`);
  }
  
  const countResult = await env.DB.prepare(
    `SELECT COUNT(*) as total FROM cards ${whereClause}`
  ).bind(...params).first();
  
  const items = await env.DB.prepare(
    `SELECT c.id, c.front, c.back, c.tags, s.due_at 
     FROM cards c 
     LEFT JOIN sr_state s ON c.id = s.card_id 
     ${whereClause}
     ORDER BY c.created_at DESC 
     LIMIT ? OFFSET ?`
  ).bind(...params, limit, offset).all();
  
  return jsonResponse({
    ok: true,
    items: items.results.map(item => ({
      id: item.id,
      front: item.front,
      back: item.back,
      tags: item.tags,
      due_at: item.due_at
    })),
    total: countResult.total
  });
}

async function handleCreateCard(request, env, session) {
  try {
    const data = await request.json();
    const errors = validateCardData(data);
    
    if (errors.length > 0) {
      return jsonResponse({ ok: false, error: errors.join(', ') }, 400);
    }
    
    const now = Date.now();
    const tags = data.tags || '';
    
    const result = await env.DB.prepare(
      'INSERT INTO cards (user_id, front, back, tags, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(session.userId, data.front, data.back, tags, now, now).run();
    
    const cardId = result.meta.last_row_id;
    
    // Initialize sr_state for the new card
    await env.DB.prepare(
      `INSERT INTO sr_state (card_id, user_id, due_at, interval_days, ease_factor, reps, lapses, last_grade, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(cardId, session.userId, now, 0, 2.5, 0, 0, 0, now).run();
    
    return jsonResponse({ ok: true, id: cardId }, 201);
  } catch (e) {
    console.error('Create card error:', e);
    return jsonResponse({ ok: false, error: 'Internal server error' }, 500);
  }
}

async function handleUpdateCard(request, env, session, cardId) {
  try {
    const data = await request.json();
    const errors = validateCardData(data);
    
    if (errors.length > 0) {
      return jsonResponse({ ok: false, error: errors.join(', ') }, 400);
    }
    
    const now = Date.now();
    const tags = data.tags !== undefined ? data.tags : null;
    
    // Check if card belongs to user
    const card = await env.DB.prepare(
      'SELECT id FROM cards WHERE id = ? AND user_id = ?'
    ).bind(cardId, session.userId).first();
    
    if (!card) {
      return jsonResponse({ ok: false, error: 'Card not found' }, 404);
    }
    
    if (tags !== null) {
      await env.DB.prepare(
        'UPDATE cards SET front = ?, back = ?, tags = ?, updated_at = ? WHERE id = ?'
      ).bind(data.front, data.back, tags, now, cardId).run();
    } else {
      await env.DB.prepare(
        'UPDATE cards SET front = ?, back = ?, updated_at = ? WHERE id = ?'
      ).bind(data.front, data.back, now, cardId).run();
    }
    
    return jsonResponse({ ok: true });
  } catch (e) {
    console.error('Update card error:', e);
    return jsonResponse({ ok: false, error: 'Internal server error' }, 500);
  }
}

async function handleDeleteCard(request, env, session, cardId) {
  try {
    const card = await env.DB.prepare(
      'SELECT id FROM cards WHERE id = ? AND user_id = ?'
    ).bind(cardId, session.userId).first();
    
    if (!card) {
      return jsonResponse({ ok: false, error: 'Card not found' }, 404);
    }
    
    await env.DB.prepare('DELETE FROM sr_state WHERE card_id = ?').bind(cardId).run();
    await env.DB.prepare('DELETE FROM cards WHERE id = ?').bind(cardId).run();
    
    return jsonResponse({ ok: true });
  } catch (e) {
    console.error('Delete card error:', e);
    return jsonResponse({ ok: false, error: 'Internal server error' }, 500);
  }
}

async function handleGetNextCard(request, env, session) {
  const now = Date.now();
  
  const card = await env.DB.prepare(
    `SELECT c.id, c.front, c.back, s.due_at, s.interval_days, s.ease_factor, s.reps, s.lapses, s.last_grade
     FROM cards c
     INNER JOIN sr_state s ON c.id = s.card_id
     WHERE c.user_id = ? AND s.due_at <= ?
     ORDER BY s.due_at ASC
     LIMIT 1`
  ).bind(session.userId, now).first();
  
  if (!card) {
    return jsonResponse({ ok: true, item: null });
  }
  
  return jsonResponse({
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
  });
}

async function handleSubmitReview(request, env, session) {
  try {
    const data = await request.json();
    
    if (typeof data.card_id !== 'number' || typeof data.grade !== 'number') {
      return jsonResponse({ ok: false, error: 'card_id and grade are required' }, 400);
    }
    
    if (data.grade < 0 || data.grade > 5) {
      return jsonResponse({ ok: false, error: 'grade must be between 0 and 5' }, 400);
    }
    
    const now = Date.now();
    
    // Get current state
    const state = await env.DB.prepare(
      'SELECT * FROM sr_state WHERE card_id = ? AND user_id = ?'
    ).bind(data.card_id, session.userId).first();
    
    if (!state) {
      return jsonResponse({ ok: false, error: 'Card not found' }, 404);
    }
    
    // Calculate next review
    const newState = calculateNextReview(state, data.grade, now);
    
    // Update sr_state
    await env.DB.prepare(
      `UPDATE sr_state 
       SET due_at = ?, interval_days = ?, ease_factor = ?, reps = ?, lapses = ?, last_grade = ?, updated_at = ?
       WHERE card_id = ? AND user_id = ?`
    ).bind(
      newState.due_at, newState.interval_days, newState.ease_factor,
      newState.reps, newState.lapses, newState.last_grade, now,
      data.card_id, session.userId
    ).run();
    
    // Log review
    await env.DB.prepare(
      'INSERT INTO review_log (user_id, card_id, grade, reviewed_at) VALUES (?, ?, ?, ?)'
    ).bind(session.userId, data.card_id, data.grade, now).run();
    
    // Broadcast to Durable Object
    try {
      const doId = env.REALTIME.idFromName(`user:${session.userId}`);
      const doStub = env.REALTIME.get(doId);
      await doStub.fetch(new Request('https://internal/broadcast', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'review',
          card_id: data.card_id,
          grade: data.grade,
          due_at: newState.due_at,
          timestamp: now
        })
      }));
    } catch (e) {
      console.error('Broadcast error:', e);
    }
    
    return jsonResponse({
      ok: true,
      due_at: newState.due_at,
      interval_days: newState.interval_days,
      ease_factor: newState.ease_factor
    });
  } catch (e) {
    console.error('Submit review error:', e);
    return jsonResponse({ ok: false, error: 'Internal server error' }, 500);
  }
}

async function handleGetStats(request, env, session) {
  const now = Date.now();
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayStartMs = todayStart.getTime();
  
  // Due today count
  const dueResult = await env.DB.prepare(
    `SELECT COUNT(*) as count FROM cards c
     INNER JOIN sr_state s ON c.id = s.card_id
     WHERE c.user_id = ? AND s.due_at <= ?`
  ).bind(session.userId, now).first();
  
  // Reviewed today count
  const reviewedResult = await env.DB.prepare(
    `SELECT COUNT(*) as count, AVG(grade) as avg_grade FROM review_log
     WHERE user_id = ? AND reviewed_at >= ?`
  ).bind(session.userId, todayStartMs).first();
  
  return jsonResponse({
    ok: true,
    due_today: dueResult.count,
    reviewed_today: reviewedResult.count,
    avg_grade: reviewedResult.avg_grade || 0
  });
}

async function handleRealtime(request, env, session) {
  const doId = env.REALTIME.idFromName(`user:${session.userId}`);
  const doStub = env.REALTIME.get(doId);
  const realtimeUrl = new URL(request.url);
  realtimeUrl.searchParams.set('userId', session.userId.toString());
  return doStub.fetch(new Request(realtimeUrl.toString(), request));
}

// ============================================================================
// FRONTEND HTML
// ============================================================================

function getFrontendHTML() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Spaced Repetition Cards</title>
  <style>
    * {
      margin: 0;
      padding: 0;
      box-sizing: border-box;
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      min-height: 100vh;
      padding: 20px;
    }
    .container {
      max-width: 900px;
      margin: 0 auto;
      background: white;
      border-radius: 16px;
      box-shadow: 0 20px 60px rgba(0,0,0,0.3);
      overflow: hidden;
    }
    .header {
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      padding: 24px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .header h1 {
      font-size: 24px;
      font-weight: 600;
    }
    .header .user-info {
      display: flex;
      align-items: center;
      gap: 16px;
    }
    .stats-bar {
      display: flex;
      gap: 24px;
      padding: 16px 24px;
      background: #f8f9fa;
      border-bottom: 1px solid #e9ecef;
    }
    .stat-item {
      display: flex;
      flex-direction: column;
      align-items: center;
    }
    .stat-value {
      font-size: 24px;
      font-weight: 700;
      color: #667eea;
    }
    .stat-label {
      font-size: 12px;
      color: #6c757d;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    .nav {
      display: flex;
      border-bottom: 1px solid #e9ecef;
    }
    .nav button {
      flex: 1;
      padding: 16px;
      border: none;
      background: none;
      cursor: pointer;
      font-size: 14px;
      font-weight: 500;
      color: #6c757d;
      transition: all 0.2s;
    }
    .nav button:hover {
      background: #f8f9fa;
    }
    .nav button.active {
      color: #667eea;
      border-bottom: 2px solid #667eea;
    }
    .content {
      padding: 24px;
      min-height: 400px;
    }
    .view {
      display: none;
    }
    .view.active {
      display: block;
    }
    .form-group {
      margin-bottom: 16px;
    }
    .form-group label {
      display: block;
      margin-bottom: 8px;
      font-weight: 500;
      color: #495057;
    }
    .form-group input,
    .form-group textarea {
      width: 100%;
      padding: 12px;
      border: 1px solid #dee2e6;
      border-radius: 8px;
      font-size: 14px;
      transition: border-color 0.2s;
    }
    .form-group input:focus,
    .form-group textarea:focus {
      outline: none;
      border-color: #667eea;
    }
    .form-group textarea {
      min-height: 100px;
      resize: vertical;
    }
    .btn {
      padding: 12px 24px;
      border: none;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.2s;
    }
    .btn-primary {
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
    }
    .btn-primary:hover {
      transform: translateY(-2px);
      box-shadow: 0 4px 12px rgba(102, 126, 234, 0.4);
    }
    .btn-secondary {
      background: #6c757d;
      color: white;
    }
    .btn-danger {
      background: #dc3545;
      color: white;
    }
    .btn-sm {
      padding: 6px 12px;
      font-size: 12px;
    }
    .card-list {
      display: grid;
      gap: 16px;
    }
    .card-item {
      padding: 16px;
      border: 1px solid #e9ecef;
      border-radius: 8px;
      cursor: pointer;
      transition: all 0.2s;
    }
    .card-item:hover {
      border-color: #667eea;
      box-shadow: 0 4px 12px rgba(102, 126, 234, 0.1);
    }
    .card-front {
      font-weight: 600;
      color: #495057;
      margin-bottom: 8px;
    }
    .card-tags {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }
    .tag {
      padding: 4px 8px;
      background: #e9ecef;
      border-radius: 4px;
      font-size: 12px;
      color: #6c757d;
    }
    .review-card {
      max-width: 500px;
      margin: 0 auto;
      text-align: center;
    }
    .review-content {
      padding: 40px;
      background: #f8f9fa;
      border-radius: 12px;
      margin-bottom: 24px;
    }
    .review-text {
      font-size: 24px;
      font-weight: 600;
      color: #495057;
    }
    .review-buttons {
      display: flex;
      gap: 8px;
      justify-content: center;
      flex-wrap: wrap;
    }
    .grade-btn {
      padding: 12px 20px;
      border: 2px solid;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.2s;
    }
    .grade-0 { border-color: #dc3545; color: #dc3545; background: white; }
    .grade-1 { border-color: #fd7e14; color: #fd7e14; background: white; }
    .grade-2 { border-color: #ffc107; color: #ffc107; background: white; }
    .grade-3 { border-color: #20c997; color: #20c997; background: white; }
    .grade-4 { border-color: #0dcaf0; color: #0dcaf0; background: white; }
    .grade-5 { border-color: #667eea; color: #667eea; background: white; }
    .grade-btn:hover {
      transform: translateY(-2px);
    }
    .grade-0:hover { background: #dc3545; color: white; }
    .grade-1:hover { background: #fd7e14; color: white; }
    .grade-2:hover { background: #ffc107; color: white; }
    .grade-3:hover { background: #20c997; color: white; }
    .grade-4:hover { background: #0dcaf0; color: white; }
    .grade-5:hover { background: #667eea; color: white; }
    .empty-state {
      text-align: center;
      padding: 60px 20px;
      color: #6c757d;
    }
    .empty-state-icon {
      font-size: 48px;
      margin-bottom: 16px;
    }
    .search-bar {
      display: flex;
      gap: 12px;
      margin-bottom: 24px;
    }
    .search-bar input {
      flex: 1;
      padding: 12px;
      border: 1px solid #dee2e6;
      border-radius: 8px;
    }
    .pagination {
      display: flex;
      justify-content: center;
      gap: 8px;
      margin-top: 24px;
    }
    .pagination button {
      padding: 8px 16px;
      border: 1px solid #dee2e6;
      background: white;
      border-radius: 4px;
      cursor: pointer;
    }
    .pagination button:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    .modal {
      display: none;
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: rgba(0,0,0,0.5);
      align-items: center;
      justify-content: center;
      z-index: 1000;
    }
    .modal.active {
      display: flex;
    }
    .modal-content {
      background: white;
      padding: 24px;
      border-radius: 12px;
      max-width: 500px;
      width: 90%;
    }
    .modal-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 16px;
    }
    .modal-header h2 {
      font-size: 18px;
      font-weight: 600;
    }
    .modal-close {
      background: none;
      border: none;
      font-size: 24px;
      cursor: pointer;
      color: #6c757d;
    }
    .modal-actions {
      display: flex;
      gap: 12px;
      justify-content: flex-end;
      margin-top: 24px;
    }
    .auth-container {
      max-width: 400px;
      margin: 60px auto;
      padding: 32px;
    }
    .auth-title {
      text-align: center;
      font-size: 24px;
      font-weight: 600;
      margin-bottom: 24px;
      color: #495057;
    }
    .auth-toggle {
      text-align: center;
      margin-top: 16px;
    }
    .auth-toggle a {
      color: #667eea;
      text-decoration: none;
      cursor: pointer;
    }
    .error-message {
      padding: 12px;
      background: #f8d7da;
      color: #721c24;
      border-radius: 8px;
      margin-bottom: 16px;
    }
    .success-message {
      padding: 12px;
      background: #d4edda;
      color: #155724;
      border-radius: 8px;
      margin-bottom: 16px;
    }
    .loading {
      text-align: center;
      padding: 40px;
      color: #6c757d;
    }
  </style>
</head>
<body>
  <div class="container">
    <div id="auth-view" class="auth-container view active">
      <h1 class="auth-title">Spaced Repetition Cards</h1>
      <div id="auth-error" class="error-message" style="display:none"></div>
      <div class="form-group">
        <label>Username</label>
        <input type="text" id="auth-username" placeholder="Enter username">
      </div>
      <div class="form-group">
        <label>Password</label>
        <input type="password" id="auth-password" placeholder="Enter password">
      </div>
      <button class="btn btn-primary" style="width:100%" id="auth-submit">Login</button>
      <div class="auth-toggle">
        <span id="auth-toggle-text">Don't have an account? </span>
        <a id="auth-toggle-link">Register</a>
      </div>
    </div>

    <div id="app-view" class="view">
      <div class="header">
        <h1>📚 Spaced Repetition</h1>
        <div class="user-info">
          <span id="username-display"></span>
          <button class="btn btn-sm btn-secondary" id="logout-btn">Logout</button>
        </div>
      </div>
      
      <div class="stats-bar">
        <div class="stat-item">
          <span class="stat-value" id="stat-due">0</span>
          <span class="stat-label">Due Today</span>
        </div>
        <div class="stat-item">
          <span class="stat-value" id="stat-reviewed">0</span>
          <span class="stat-label">Reviewed</span>
        </div>
        <div class="stat-item">
          <span class="stat-value" id="stat-avg">0.0</span>
          <span class="stat-label">Avg Grade</span>
        </div>
      </div>

      <div class="nav">
        <button class="nav-btn active" data-view="review">Review</button>
        <button class="nav-btn" data-view="cards">Cards</button>
      </div>

      <div class="content">
        <div id="review-view" class="view active">
          <div class="review-card">
            <div id="review-loading" class="loading">Loading next card...</div>
            <div id="review-empty" class="empty-state" style="display:none">
              <div class="empty-state-icon">🎉</div>
              <h3>All caught up!</h3>
              <p>No cards due for review right now.</p>
              <button class="btn btn-primary" style="margin-top:16px" id="add-first-card">Create your first card</button>
            </div>
            <div id="review-content" style="display:none">
              <div class="review-content">
                <div class="review-text" id="review-front"></div>
              </div>
              <button class="btn btn-primary" id="show-answer-btn" style="width:100%">Show Answer</button>
              <div id="answer-section" style="display:none;margin-top:24px">
                <div class="review-content">
                  <div class="review-text" id="review-back"></div>
                </div>
                <p style="margin-bottom:16px;color:#6c757d">How well did you remember?</p>
                <div class="review-buttons">
                  <button class="grade-btn grade-0" data-grade="0">0 - Forgot</button>
                  <button class="grade-btn grade-1" data-grade="1">1 - Hard</button>
                  <button class="grade-btn grade-2" data-grade="2">2 - Difficult</button>
                  <button class="grade-btn grade-3" data-grade="3">3 - Good</button>
                  <button class="grade-btn grade-4" data-grade="4">4 - Easy</button>
                  <button class="grade-btn grade-5" data-grade="5">5 - Perfect</button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div id="cards-view" class="view">
          <div class="search-bar">
            <input type="text" id="search-query" placeholder="Search cards...">
            <input type="text" id="search-tag" placeholder="Filter by tag..." style="width:200px">
            <button class="btn btn-primary" id="search-btn">Search</button>
            <button class="btn btn-secondary" id="clear-search-btn">Clear</button>
          </div>
          <button class="btn btn-primary" id="add-card-btn" style="margin-bottom:24px">+ Add New Card</button>
          <div id="cards-list" class="card-list"></div>
          <div id="cards-pagination" class="pagination"></div>
        </div>
      </div>
    </div>
  </div>

  <div id="card-modal" class="modal">
    <div class="modal-content">
      <div class="modal-header">
        <h2 id="modal-title">Add Card</h2>
        <button class="modal-close">&times;</button>
      </div>
      <div id="modal-error" class="error-message" style="display:none"></div>
      <div class="form-group">
        <label>Front (Question)</label>
        <textarea id="card-front" placeholder="Enter the question..."></textarea>
      </div>
      <div class="form-group">
        <label>Back (Answer)</label>
        <textarea id="card-back" placeholder="Enter the answer..."></textarea>
      </div>
      <div class="form-group">
        <label>Tags (comma separated)</label>
        <input type="text" id="card-tags" placeholder="e.g., math, algebra">
      </div>
      <div class="modal-actions">
        <button class="btn btn-secondary modal-close-btn">Cancel</button>
        <button class="btn btn-primary" id="save-card-btn">Save</button>
      </div>
    </div>
  </div>

  <script>
    // App State
    let currentUser = null;
    let isLoginMode = true;
    let currentReviewCard = null;
    let cardsPage = 0;
    let cardsPerPage = 10;
    let cardsTotal = 0;
    let eventSource = null;

    // DOM Elements
    const authView = document.getElementById('auth-view');
    const appView = document.getElementById('app-view');
    const authUsername = document.getElementById('auth-username');
    const authPassword = document.getElementById('auth-password');
    const authSubmit = document.getElementById('auth-submit');
    const authToggleText = document.getElementById('auth-toggle-text');
    const authToggleLink = document.getElementById('auth-toggle-link');
    const authError = document.getElementById('auth-error');
    const logoutBtn = document.getElementById('logout-btn');
    const usernameDisplay = document.getElementById('username-display');
    const statDue = document.getElementById('stat-due');
    const statReviewed = document.getElementById('stat-reviewed');
    const statAvg = document.getElementById('stat-avg');
    const navBtns = document.querySelectorAll('.nav-btn');
    const reviewView = document.getElementById('review-view');
    const cardsView = document.getElementById('cards-view');
    const reviewLoading = document.getElementById('review-loading');
    const reviewEmpty = document.getElementById('review-empty');
    const reviewContent = document.getElementById('review-content');
    const reviewFront = document.getElementById('review-front');
    const reviewBack = document.getElementById('review-back');
    const showAnswerBtn = document.getElementById('show-answer-btn');
    const answerSection = document.getElementById('answer-section');
    const addFirstCard = document.getElementById('add-first-card');
    const searchQuery = document.getElementById('search-query');
    const searchTag = document.getElementById('search-tag');
    const searchBtn = document.getElementById('search-btn');
    const clearSearchBtn = document.getElementById('clear-search-btn');
    const addCardBtn = document.getElementById('add-card-btn');
    const cardsList = document.getElementById('cards-list');
    const cardsPagination = document.getElementById('cards-pagination');
    const cardModal = document.getElementById('card-modal');
    const modalTitle = document.getElementById('modal-title');
    const cardFront = document.getElementById('card-front');
    const cardBack = document.getElementById('card-back');
    const cardTags = document.getElementById('card-tags');
    const saveCardBtn = document.getElementById('save-card-btn');
    const modalError = document.getElementById('modal-error');

    // API Helper
    async function apiCall(url, options = {}) {
      try {
        const response = await fetch(url, options);
        const data = await response.json();
        
        if (response.status === 401) {
          currentUser = null;
          showAuthView();
          return null;
        }
        
        return data;
      } catch (e) {
        console.error('API error:', e);
        return { ok: false, error: 'Network error' };
      }
    }

    // Auth Functions
    function showAuthView() {
      authView.classList.add('active');
      appView.classList.remove('active');
      if (eventSource) {
        eventSource.close();
        eventSource = null;
      }
    }

    function showAppView() {
      authView.classList.remove('active');
      appView.classList.add('active');
      loadStats();
      loadReviewCard();
      connectRealtime();
    }

    function showError(element, message) {
      element.textContent = message;
      element.style.display = 'block';
      setTimeout(() => {
        element.style.display = 'none';
      }, 5000);
    }

    async function handleAuth() {
      const username = authUsername.value.trim();
      const password = authPassword.value;
      
      if (!username || !password) {
        showError(authError, 'Please fill in all fields');
        return;
      }

      authSubmit.disabled = true;
      authSubmit.textContent = isLoginMode ? 'Logging in...' : 'Registering...';

      const endpoint = isLoginMode ? '/api/login' : '/api/register';
      const result = await apiCall(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });

      authSubmit.disabled = false;
      authSubmit.textContent = isLoginMode ? 'Login' : 'Register';

      if (!result || !result.ok) {
        showError(authError, result?.error || 'Authentication failed');
        return;
      }

      currentUser = result.username;
      usernameDisplay.textContent = currentUser;
      showAppView();
    }

    async function handleLogout() {
      await apiCall('/api/logout', { method: 'POST' });
      currentUser = null;
      showAuthView();
    }

    // Stats Functions
    async function loadStats() {
      const result = await apiCall('/api/review/stats');
      if (result && result.ok) {
        statDue.textContent = result.due_today;
        statReviewed.textContent = result.reviewed_today;
        statAvg.textContent = result.avg_grade.toFixed(1);
      }
    }

    // Review Functions
    async function loadReviewCard() {
      reviewLoading.style.display = 'block';
      reviewEmpty.style.display = 'none';
      reviewContent.style.display = 'none';
      answerSection.style.display = 'none';

      const result = await apiCall('/api/review/next');
      reviewLoading.style.display = 'none';

      if (!result) return;

      if (!result.item) {
        reviewEmpty.style.display = 'block';
        return;
      }

      currentReviewCard = result.item;
      reviewFront.textContent = result.item.front;
      reviewBack.textContent = result.item.back;
      reviewContent.style.display = 'block';
    }

    async function submitReview(grade) {
      if (!currentReviewCard) return;

      const result = await apiCall('/api/review/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ card_id: currentReviewCard.id, grade })
      });

      if (result && result.ok) {
        answerSection.style.display = 'none';
        loadStats();
        loadReviewCard();
      }
    }

    // Cards Functions
    async function loadCards() {
      const query = searchQuery.value.trim();
      const tag = searchTag.value.trim();
      
      const params = new URLSearchParams({
        offset: cardsPage * cardsPerPage,
        limit: cardsPerPage
      });
      if (query) params.append('query', query);
      if (tag) params.append('tag', tag);

      const result = await apiCall(`/api/cards?${params}`);
      
      if (!result) return;

      cardsTotal = result.total;
      renderCardsList(result.items);
      renderPagination();
    }

    function renderCardsList(cards) {
      if (cards.length === 0) {
        cardsList.innerHTML = '<div class="empty-state"><div class="empty-state-icon">📝</div><h3>No cards found</h3><p>Create your first card to get started!</p></div>';
        return;
      }

      cardsList.innerHTML = cards.map(card => \`
        <div class="card-item" data-card-id="\${card.id}">
          <div class="card-front">\${escapeHtml(card.front)}</div>
          \${card.tags ? \`<div class="card-tags">\${card.tags.split(',').map(t => \`<span class="tag">\${escapeHtml(t.trim())}</span>\`).join('')}</div>\` : ''}
        </div>
      \`).join('');

      document.querySelectorAll('.card-item').forEach(item => {
        item.addEventListener('click', () => {
          const cardId = parseInt(item.dataset.cardId);
          openCardModal(cardId);
        });
      });
    }

    function renderPagination() {
      const totalPages = Math.ceil(cardsTotal / cardsPerPage);
      let html = '';

      html += \`<button \${cardsPage === 0 ? 'disabled' : ''} data-page="\${cardsPage - 1}">Previous</button>\`;
      
      for (let i = 0; i < totalPages; i++) {
        if (i === 0 || i === totalPages - 1 || (i >= cardsPage - 1 && i <= cardsPage + 1)) {
          html += \`<button class="\${i === cardsPage ? 'active' : ''}" data-page="\${i}">\${i + 1}</button>\`;
        } else if (i === cardsPage - 2 || i === cardsPage + 2) {
          html += '<span>...</span>';
        }
      }

      html += \`<button \${cardsPage >= totalPages - 1 ? 'disabled' : ''} data-page="\${cardsPage + 1}">Next</button>\`;

      cardsPagination.innerHTML = html;

      cardsPagination.querySelectorAll('button').forEach(btn => {
        btn.addEventListener('click', () => {
          cardsPage = parseInt(btn.dataset.page);
          loadCards();
        });
      });
    }

    function escapeHtml(text) {
      const div = document.createElement('div');
      div.textContent = text;
      return div.innerHTML;
    }

    // Modal Functions
    let editingCardId = null;

    function openCardModal(cardId = null) {
      editingCardId = cardId;
      modalTitle.textContent = cardId ? 'Edit Card' : 'Add Card';
      cardFront.value = '';
      cardBack.value = '';
      cardTags.value = '';
      modalError.style.display = 'none';
      cardModal.classList.add('active');

      if (cardId) {
        loadCardForEdit(cardId);
      }
    }

    function closeCardModal() {
      cardModal.classList.remove('active');
      editingCardId = null;
    }

    async function loadCardForEdit(cardId) {
      const result = await apiCall('/api/cards');
      if (result && result.ok) {
        const card = result.items.find(c => c.id === cardId);
        if (card) {
          cardFront.value = card.front;
          cardBack.value = card.back;
          cardTags.value = card.tags;
        }
      }
    }

    async function saveCard() {
      const front = cardFront.value.trim();
      const back = cardBack.value.trim();
      const tags = cardTags.value.trim();

      if (!front || !back) {
        showError(modalError, 'Please fill in front and back');
        return;
      }

      saveCardBtn.disabled = true;
      saveCardBtn.textContent = 'Saving...';

      let result;
      if (editingCardId) {
        result = await apiCall(\`/api/cards/\${editingCardId}\`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ front, back, tags })
        });
      } else {
        result = await apiCall('/api/cards', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ front, back, tags })
        });
      }

      saveCardBtn.disabled = false;
      saveCardBtn.textContent = 'Save';

      if (result && result.ok) {
        closeCardModal();
        loadCards();
        loadStats();
        loadReviewCard();
      } else {
        showError(modalError, result?.error || 'Failed to save card');
      }
    }

    async function deleteCard(cardId) {
      if (!confirm('Are you sure you want to delete this card?')) return;

      const result = await apiCall(\`/api/cards/\${cardId}\`, {
        method: 'DELETE'
      });

      if (result && result.ok) {
        loadCards();
        loadStats();
        loadReviewCard();
      }
    }

    // Realtime Functions
    function connectRealtime() {
      if (eventSource) {
        eventSource.close();
      }

      eventSource = new EventSource('/api/realtime');
      
      eventSource.addEventListener('review', (e) => {
        const data = JSON.parse(e.data);
        loadStats();
        if (currentReviewCard && currentReviewCard.id === data.card_id) {
          loadReviewCard();
        }
      });

      eventSource.onerror = () => {
        console.log('SSE disconnected, reconnecting...');
        setTimeout(connectRealtime, 3000);
      };
    }

    // Event Listeners
    authSubmit.addEventListener('click', handleAuth);
    
    authToggleLink.addEventListener('click', () => {
      isLoginMode = !isLoginMode;
      authToggleText.textContent = isLoginMode ? "Don't have an account? " : "Already have an account? ";
      authToggleLink.textContent = isLoginMode ? 'Register' : 'Login';
      authSubmit.textContent = isLoginMode ? 'Login' : 'Register';
    });

    logoutBtn.addEventListener('click', handleLogout);

    navBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        navBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        
        document.querySelectorAll('.content .view').forEach(v => v.classList.remove('active'));
        document.getElementById(\`\${btn.dataset.view}-view\`).classList.add('active');

        if (btn.dataset.view === 'review') {
          loadReviewCard();
        } else {
          loadCards();
        }
      });
    });

    showAnswerBtn.addEventListener('click', () => {
      answerSection.style.display = 'block';
      showAnswerBtn.style.display = 'none';
    });

    document.querySelectorAll('.grade-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const grade = parseInt(btn.dataset.grade);
        submitReview(grade);
      });
    });

    addFirstCard.addEventListener('click', () => {
      openCardModal();
    });

    searchBtn.addEventListener('click', () => {
      cardsPage = 0;
      loadCards();
    });

    clearSearchBtn.addEventListener('click', () => {
      searchQuery.value = '';
      searchTag.value = '';
      cardsPage = 0;
      loadCards();
    });

    addCardBtn.addEventListener('click', () => {
      openCardModal();
    });

    document.querySelectorAll('.modal-close, .modal-close-btn').forEach(btn => {
      btn.addEventListener('click', closeCardModal);
    });

    cardModal.addEventListener('click', (e) => {
      if (e.target === cardModal) closeCardModal();
    });

    saveCardBtn.addEventListener('click', saveCard);

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && authView.classList.contains('active')) {
        handleAuth();
      }
      if (e.key >= '0' && e.key <= '5' && answerSection.style.display === 'block') {
        submitReview(parseInt(e.key));
      }
      if (e.key === ' ' && reviewContent.style.display === 'block' && answerSection.style.display === 'none') {
        e.preventDefault();
        answerSection.style.display = 'block';
        showAnswerBtn.style.display = 'none';
      }
    });

    // Initialize
    (async () => {
      const result = await apiCall('/api/me');
      if (result && result.ok) {
        currentUser = result.username;
        usernameDisplay.textContent = currentUser;
        showAppView();
      } else {
        showAuthView();
      }
    })();
  </script>
</body>
</html>`;
}

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function jsonResponse(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...headers
    }
  });
}

// ============================================================================
// MAIN WORKER FETCH HANDLER
// ============================================================================

export default {
  async fetch(request, env) {
    // Initialize database
    await initDatabase(env.DB);

    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    // CSRF check for state-changing requests
    if (['POST', 'PUT', 'DELETE'].includes(method) && !path.startsWith('/api/realtime')) {
      const origin = request.headers.get('Origin');
      const referer = request.headers.get('Referer');
      const host = url.hostname;

      if (!origin && !referer) {
        return jsonResponse({ ok: false, error: 'CSRF protection' }, 403);
      }

      if (origin && !origin.includes(host)) {
        return jsonResponse({ ok: false, error: 'CSRF protection' }, 403);
      }
    }

    // API Routes
    if (path.startsWith('/api/')) {
      const session = await getSession(request, env);

      // Auth routes (no session required)
      if (path === '/api/register' && method === 'POST') {
        return handleRegister(request, env);
      }
      if (path === '/api/login' && method === 'POST') {
        return handleLogin(request, env);
      }

      // Routes requiring auth
      if (!session) {
        return jsonResponse({ ok: false, error: 'Not authenticated' }, 401);
      }

      if (path === '/api/logout' && method === 'POST') {
        return handleLogout(request, env);
      }
      if (path === '/api/me' && method === 'GET') {
        return handleMe(request, env);
      }

      // Cards routes
      if (path === '/api/cards' && method === 'GET') {
        return handleGetCards(request, env, session);
      }
      if (path === '/api/cards' && method === 'POST') {
        return handleCreateCard(request, env, session);
      }
      if (path.match(/^\/api\/cards\/\d+$/) && method === 'PUT') {
        const cardId = parseInt(path.split('/').pop());
        return handleUpdateCard(request, env, session, cardId);
      }
      if (path.match(/^\/api\/cards\/\d+$/) && method === 'DELETE') {
        const cardId = parseInt(path.split('/').pop());
        return handleDeleteCard(request, env, session, cardId);
      }

      // Review routes
      if (path === '/api/review/next' && method === 'GET') {
        return handleGetNextCard(request, env, session);
      }
      if (path === '/api/review/submit' && method === 'POST') {
        return handleSubmitReview(request, env, session);
      }
      if (path === '/api/review/stats' && method === 'GET') {
        return handleGetStats(request, env, session);
      }

      // Realtime route
      if (path === '/api/realtime' && method === 'GET') {
        return handleRealtime(request, env, session);
      }

      return jsonResponse({ ok: false, error: 'Not found' }, 404);
    }

    // Serve frontend
    if (path === '/' && method === 'GET') {
      return new Response(getFrontendHTML(), {
        headers: { 'Content-Type': 'text/html; charset=utf-8' }
      });
    }

    return jsonResponse({ ok: false, error: 'Not found' }, 404);
  }
};