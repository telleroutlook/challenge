// ============================================================
// Cloudflare Workers - Spaced Repetition Learning Cards App
// Single-file implementation with D1, KV, Durable Objects, SSE
// ============================================================

// ===== Durable Object: Realtime Event Broadcaster =====
export class RealtimeBroadcaster {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.clients = new Map(); // Map<clientId, Response>
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === '/connect') {
      // SSE connection
      const clientId = crypto.randomUUID();
      const { readable, writable } = new TransformStream();
      const writer = writable.getWriter();
      const encoder = new TextEncoder();

      // Store client connection
      this.clients.set(clientId, writer);

      // Send initial connection message
      await writer.write(encoder.encode(': connected\n\n'));

      // Cleanup on disconnect
      request.signal.addEventListener('abort', () => {
        this.clients.delete(clientId);
        writer.close().catch(() => {});
      });

      return new Response(readable, {
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
        },
      });
    }

    if (url.pathname === '/broadcast' && request.method === 'POST') {
      // Broadcast event to all connected clients
      const data = await request.json();
      const encoder = new TextEncoder();
      const message = `event: review\ndata: ${JSON.stringify(data)}\n\n`;

      const deadClients = [];
      for (const [clientId, writer] of this.clients.entries()) {
        try {
          await writer.write(encoder.encode(message));
        } catch (e) {
          deadClients.push(clientId);
        }
      }

      // Clean up dead connections
      deadClients.forEach(id => this.clients.delete(id));

      return new Response(JSON.stringify({ ok: true }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response('Not Found', { status: 404 });
  }
}

// ===== Main Worker =====
export default {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      const path = url.pathname;

      // Initialize database on first request
      await initDatabase(env.DB);

      // Route handling
      if (path === '/' && request.method === 'GET') {
        return new Response(getHTML(), {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }

      // API routes
      if (path.startsWith('/api/')) {
        return handleAPI(request, env, url, path);
      }

      return new Response('Not Found', { status: 404 });
    } catch (error) {
      console.error('Worker error:', error);
      return new Response(JSON.stringify({ ok: false, error: error.message }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  },
};

// ===== API Handler =====
async function handleAPI(request, env, url, path) {
  const corsHeaders = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };

  if (request.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Auth routes (no auth required)
    if (path === '/api/register' && request.method === 'POST') {
      return await handleRegister(request, env, corsHeaders);
    }
    if (path === '/api/login' && request.method === 'POST') {
      return await handleLogin(request, env, corsHeaders);
    }

    // Protected routes (auth required)
    const session = await getSession(request, env);
    if (!session) {
      return new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), {
        status: 401,
        headers: corsHeaders,
      });
    }

    if (path === '/api/logout' && request.method === 'POST') {
      return await handleLogout(request, env, corsHeaders);
    }
    if (path === '/api/me' && request.method === 'GET') {
      return new Response(JSON.stringify({ ok: true, username: session.username }), {
        headers: corsHeaders,
      });
    }
    if (path === '/api/cards' && request.method === 'GET') {
      return await handleGetCards(request, env, session, url, corsHeaders);
    }
    if (path === '/api/cards' && request.method === 'POST') {
      return await handleCreateCard(request, env, session, corsHeaders);
    }
    if (path.match(/^\/api\/cards\/\d+$/) && request.method === 'PUT') {
      const cardId = parseInt(path.split('/')[3]);
      return await handleUpdateCard(request, env, session, cardId, corsHeaders);
    }
    if (path.match(/^\/api\/cards\/\d+$/) && request.method === 'DELETE') {
      const cardId = parseInt(path.split('/')[3]);
      return await handleDeleteCard(request, env, session, cardId, corsHeaders);
    }
    if (path === '/api/review/next' && request.method === 'GET') {
      return await handleReviewNext(request, env, session, corsHeaders);
    }
    if (path === '/api/review/submit' && request.method === 'POST') {
      return await handleReviewSubmit(request, env, session, corsHeaders);
    }
    if (path === '/api/realtime' && request.method === 'GET') {
      return await handleRealtime(request, env, session);
    }
    if (path === '/api/stats' && request.method === 'GET') {
      return await handleStats(request, env, session, corsHeaders);
    }

    return new Response(JSON.stringify({ ok: false, error: 'Not Found' }), {
      status: 404,
      headers: corsHeaders,
    });
  } catch (error) {
    console.error('API error:', error);
    return new Response(JSON.stringify({ ok: false, error: error.message }), {
      status: 500,
      headers: corsHeaders,
    });
  }
}

// ===== Database Initialization =====
let dbInitialized = false;

async function initDatabase(db) {
  if (dbInitialized) return;

  try {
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

    // Create indexes for better performance
    await db.exec(`CREATE INDEX IF NOT EXISTS idx_cards_user_id ON cards(user_id)`);
    await db.exec(`CREATE INDEX IF NOT EXISTS idx_sr_state_user_due ON sr_state(user_id, due_at)`);
    await db.exec(`CREATE INDEX IF NOT EXISTS idx_review_log_user_time ON review_log(user_id, reviewed_at)`);

    dbInitialized = true;
  } catch (error) {
    console.error('Database initialization error:', error);
    throw error;
  }
}

// ===== Password Hashing (PBKDF2 with WebCrypto) =====
async function hashPassword(password, salt) {
  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );

  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: encoder.encode(salt),
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );

  const hashArray = Array.from(new Uint8Array(derivedBits));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

async function verifyPassword(password, salt, hash) {
  const computed = await hashPassword(password, salt);
  return computed === hash;
}

// ===== Session Management =====
function generateToken() {
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  return Array.from(array, b => b.toString(16).padStart(2, '0')).join('');
}

async function createSession(env, userId, username) {
  const token = generateToken();
  const session = {
    userId,
    username,
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000, // 7 days
  };

  await env.SESSIONS.put(`session:${token}`, JSON.stringify(session), {
    expirationTtl: 7 * 24 * 60 * 60,
  });

  return token;
}

async function getSession(request, env) {
  const cookieHeader = request.headers.get('Cookie');
  if (!cookieHeader) return null;

  const cookies = Object.fromEntries(
    cookieHeader.split(';').map(c => c.trim().split('=').map(decodeURIComponent))
  );

  const token = cookies.session;
  if (!token) return null;

  const sessionData = await env.SESSIONS.get(`session:${token}`);
  if (!sessionData) return null;

  const session = JSON.parse(sessionData);
  if (session.exp < Date.now()) {
    await env.SESSIONS.delete(`session:${token}`);
    return null;
  }

  return session;
}

// ===== Auth Handlers =====
async function handleRegister(request, env, corsHeaders) {
  const body = await request.json();
  const { username, password } = body;

  if (!username || !password) {
    return new Response(JSON.stringify({ ok: false, error: 'Missing fields' }), {
      status: 400,
      headers: corsHeaders,
    });
  }

  if (username.length > 128 || password.length > 128) {
    return new Response(JSON.stringify({ ok: false, error: 'Fields too long' }), {
      status: 400,
      headers: corsHeaders,
    });
  }

  // Check if user exists
  const existing = await env.DB.prepare('SELECT id FROM users WHERE username = ?')
    .bind(username)
    .first();

  if (existing) {
    return new Response(JSON.stringify({ ok: false, error: 'Username already exists' }), {
      status: 409,
      headers: corsHeaders,
    });
  }

  // Hash password
  const salt = username.toLowerCase(); // Use username as salt for simplicity
  const passHash = await hashPassword(password, salt);

  // Create user
  await env.DB.prepare('INSERT INTO users (username, pass_hash, created_at) VALUES (?, ?, ?)')
    .bind(username, passHash, Date.now())
    .run();

  return new Response(JSON.stringify({ ok: true }), {
    status: 201,
    headers: corsHeaders,
  });
}

async function handleLogin(request, env, corsHeaders) {
  const body = await request.json();
  const { username, password } = body;

  if (!username || !password) {
    return new Response(JSON.stringify({ ok: false, error: 'Missing fields' }), {
      status: 400,
      headers: corsHeaders,
    });
  }

  // Get user
  const user = await env.DB.prepare('SELECT id, username, pass_hash FROM users WHERE username = ?')
    .bind(username)
    .first();

  if (!user) {
    return new Response(JSON.stringify({ ok: false, error: 'Invalid credentials' }), {
      status: 401,
      headers: corsHeaders,
    });
  }

  // Verify password
  const salt = username.toLowerCase();
  const valid = await verifyPassword(password, salt, user.pass_hash);

  if (!valid) {
    return new Response(JSON.stringify({ ok: false, error: 'Invalid credentials' }), {
      status: 401,
      headers: corsHeaders,
    });
  }

  // Create session
  const token = await createSession(env, user.id, user.username);

  return new Response(JSON.stringify({ ok: true, username: user.username }), {
    headers: {
      ...corsHeaders,
      'Set-Cookie': `session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${7 * 24 * 60 * 60}`,
    },
  });
}

async function handleLogout(request, env, corsHeaders) {
  const cookieHeader = request.headers.get('Cookie');
  if (cookieHeader) {
    const cookies = Object.fromEntries(
      cookieHeader.split(';').map(c => c.trim().split('=').map(decodeURIComponent))
    );
    const token = cookies.session;
    if (token) {
      await env.SESSIONS.delete(`session:${token}`);
    }
  }

  return new Response(JSON.stringify({ ok: true }), {
    headers: {
      ...corsHeaders,
      'Set-Cookie': 'session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0',
    },
  });
}

// ===== Card Handlers =====
async function handleGetCards(request, env, session, url, corsHeaders) {
  const query = url.searchParams.get('query') || '';
  const tag = url.searchParams.get('tag') || '';
  const limit = parseInt(url.searchParams.get('limit') || '50');
  const offset = parseInt(url.searchParams.get('offset') || '0');

  let sql = `
    SELECT c.*, s.due_at
    FROM cards c
    LEFT JOIN sr_state s ON c.id = s.card_id
    WHERE c.user_id = ?
  `;
  const bindings = [session.userId];

  if (query) {
    sql += ` AND (c.front LIKE ? OR c.back LIKE ?)`;
    bindings.push(`%${query}%`, `%${query}%`);
  }

  if (tag) {
    sql += ` AND c.tags LIKE ?`;
    bindings.push(`%${tag}%`);
  }

  // Get total count
  const countSql = sql.replace('SELECT c.*, s.due_at', 'SELECT COUNT(*) as count');
  const countResult = await env.DB.prepare(countSql)
    .bind(...bindings)
    .first();

  // Get items with pagination
  sql += ` ORDER BY c.created_at DESC LIMIT ? OFFSET ?`;
  bindings.push(limit, offset);

  const result = await env.DB.prepare(sql)
    .bind(...bindings)
    .all();

  return new Response(JSON.stringify({
    ok: true,
    items: result.results || [],
    total: countResult.count,
  }), {
    headers: corsHeaders,
  });
}

async function handleCreateCard(request, env, session, corsHeaders) {
  const body = await request.json();
  const { front, back, tags = '' } = body;

  if (!front || !back) {
    return new Response(JSON.stringify({ ok: false, error: 'Missing fields' }), {
      status: 400,
      headers: corsHeaders,
    });
  }

  if (front.length > 2000 || back.length > 2000 || tags.length > 200) {
    return new Response(JSON.stringify({ ok: false, error: 'Fields too long' }), {
      status: 400,
      headers: corsHeaders,
    });
  }

  const now = Date.now();

  // Insert card
  const cardResult = await env.DB.prepare(
    'INSERT INTO cards (user_id, front, back, tags, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
  )
    .bind(session.userId, front, back, tags, now, now)
    .run();

  const cardId = cardResult.meta.last_row_id;

  // Initialize sr_state for new card
  await env.DB.prepare(`
    INSERT INTO sr_state (card_id, user_id, due_at, interval_days, ease_factor, reps, lapses, last_grade, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
    .bind(cardId, session.userId, now, 0, 2.5, 0, 0, 0, now)
    .run();

  return new Response(JSON.stringify({ ok: true, id: cardId }), {
    status: 201,
    headers: corsHeaders,
  });
}

async function handleUpdateCard(request, env, session, cardId, corsHeaders) {
  const body = await request.json();
  const { front, back, tags = '' } = body;

  if (!front || !back) {
    return new Response(JSON.stringify({ ok: false, error: 'Missing fields' }), {
      status: 400,
      headers: corsHeaders,
    });
  }

  if (front.length > 2000 || back.length > 2000 || tags.length > 200) {
    return new Response(JSON.stringify({ ok: false, error: 'Fields too long' }), {
      status: 400,
      headers: corsHeaders,
    });
  }

  // Check ownership
  const card = await env.DB.prepare('SELECT id FROM cards WHERE id = ? AND user_id = ?')
    .bind(cardId, session.userId)
    .first();

  if (!card) {
    return new Response(JSON.stringify({ ok: false, error: 'Card not found' }), {
      status: 404,
      headers: corsHeaders,
    });
  }

  await env.DB.prepare('UPDATE cards SET front = ?, back = ?, tags = ?, updated_at = ? WHERE id = ?')
    .bind(front, back, tags, Date.now(), cardId)
    .run();

  return new Response(JSON.stringify({ ok: true }), {
    headers: corsHeaders,
  });
}

async function handleDeleteCard(request, env, session, cardId, corsHeaders) {
  // Check ownership
  const card = await env.DB.prepare('SELECT id FROM cards WHERE id = ? AND user_id = ?')
    .bind(cardId, session.userId)
    .first();

  if (!card) {
    return new Response(JSON.stringify({ ok: false, error: 'Card not found' }), {
      status: 404,
      headers: corsHeaders,
    });
  }

  // Delete card and related data
  await env.DB.prepare('DELETE FROM cards WHERE id = ?').bind(cardId).run();
  await env.DB.prepare('DELETE FROM sr_state WHERE card_id = ?').bind(cardId).run();
  await env.DB.prepare('DELETE FROM review_log WHERE card_id = ?').bind(cardId).run();

  return new Response(JSON.stringify({ ok: true }), {
    headers: corsHeaders,
  });
}

// ===== Spaced Repetition Algorithm (SM-2 inspired) =====
/*
Algorithm Examples for verification:

Example 1: Consecutive grade 5 (three times)
Initial: reps=0, interval=0, EF=2.5, due=now
After grade 5: reps=1, interval=1, EF=2.6, due=now+1day
After grade 5: reps=2, interval=6, EF=2.7, due=now+6days
After grade 5: reps=3, interval=16.2, EF=2.8, due=now+16.2days

Example 2: Failure after success
Initial: reps=1, interval=1, EF=2.5
After grade 0: reps=0, interval=1, EF=2.3, lapses=1, due=now+1day

Example 3: EF bounds
- EF decreases on failure (min 1.3)
- EF increases on high grades (4, 5)
- EF stays relatively stable on grade 3
*/

function calculateNextReview(state, grade) {
  const now = Date.now();
  let { interval_days, ease_factor, reps, lapses, last_grade } = state;

  // Grade validation
  if (grade < 0 || grade > 5) {
    throw new Error('Grade must be between 0 and 5');
  }

  if (grade < 3) {
    // Failure: reset reps, increase lapses, reduce EF
    lapses += 1;
    reps = 0;
    interval_days = 1;
    ease_factor = Math.max(1.3, ease_factor - 0.2);
  } else {
    // Success: increment reps, adjust EF, increase interval
    reps += 1;

    // Adjust ease factor based on grade
    if (grade === 3) {
      ease_factor = ease_factor - 0.08; // Slight decrease for "hard"
    } else if (grade === 4) {
      ease_factor = ease_factor + 0.05; // Moderate increase for "good"
    } else if (grade === 5) {
      ease_factor = ease_factor + 0.1; // Larger increase for "easy"
    }

    // Enforce EF bounds
    ease_factor = Math.max(1.3, Math.min(2.8, ease_factor));

    // Calculate interval based on reps
    if (reps === 1) {
      interval_days = 1;
    } else if (reps === 2) {
      interval_days = 6;
    } else {
      interval_days = interval_days * ease_factor;
    }
  }

  const due_at = now + Math.floor(interval_days * 24 * 60 * 60 * 1000);

  return {
    due_at,
    interval_days,
    ease_factor,
    reps,
    lapses,
    last_grade: grade,
    updated_at: now,
  };
}

// ===== Review Handlers =====
async function handleReviewNext(request, env, session, corsHeaders) {
  const now = Date.now();

  // Get next due card
  const card = await env.DB.prepare(`
    SELECT c.*, s.*
    FROM cards c
    JOIN sr_state s ON c.id = s.card_id
    WHERE c.user_id = ? AND s.due_at <= ?
    ORDER BY s.due_at ASC
    LIMIT 1
  `)
    .bind(session.userId, now)
    .first();

  if (!card) {
    return new Response(JSON.stringify({ ok: true, item: null }), {
      headers: corsHeaders,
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
        last_grade: card.last_grade,
      },
    },
  }), {
    headers: corsHeaders,
  });
}

async function handleReviewSubmit(request, env, session, corsHeaders) {
  const body = await request.json();
  const { card_id, grade } = body;

  if (typeof card_id !== 'number' || typeof grade !== 'number') {
    return new Response(JSON.stringify({ ok: false, error: 'Invalid input' }), {
      status: 400,
      headers: corsHeaders,
    });
  }

  if (grade < 0 || grade > 5) {
    return new Response(JSON.stringify({ ok: false, error: 'Grade must be 0-5' }), {
      status: 400,
      headers: corsHeaders,
    });
  }

  // Get current state
  const state = await env.DB.prepare('SELECT * FROM sr_state WHERE card_id = ? AND user_id = ?')
    .bind(card_id, session.userId)
    .first();

  if (!state) {
    return new Response(JSON.stringify({ ok: false, error: 'Card not found' }), {
      status: 404,
      headers: corsHeaders,
    });
  }

  // Calculate next review
  const nextState = calculateNextReview(state, grade);

  // Update sr_state
  await env.DB.prepare(`
    UPDATE sr_state
    SET due_at = ?, interval_days = ?, ease_factor = ?, reps = ?, lapses = ?, last_grade = ?, updated_at = ?
    WHERE card_id = ?
  `)
    .bind(
      nextState.due_at,
      nextState.interval_days,
      nextState.ease_factor,
      nextState.reps,
      nextState.lapses,
      nextState.last_grade,
      nextState.updated_at,
      card_id
    )
    .run();

  // Log review
  await env.DB.prepare('INSERT INTO review_log (user_id, card_id, grade, reviewed_at) VALUES (?, ?, ?, ?)')
    .bind(session.userId, card_id, grade, Date.now())
    .run();

  // Broadcast event to Durable Object
  try {
    const doId = env.REALTIME.idFromName(`user:${session.userId}`);
    const doStub = env.REALTIME.get(doId);
    await doStub.fetch('https://do/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'review',
        card_id,
        due_at: nextState.due_at,
        interval_days: nextState.interval_days,
        ease_factor: nextState.ease_factor,
        grade,
      }),
    });
  } catch (error) {
    console.error('Broadcast error:', error);
  }

  return new Response(JSON.stringify({
    ok: true,
    due_at: nextState.due_at,
    interval_days: nextState.interval_days,
    ease_factor: nextState.ease_factor,
  }), {
    headers: corsHeaders,
  });
}

// ===== Realtime Handler =====
async function handleRealtime(request, env, session) {
  const doId = env.REALTIME.idFromName(`user:${session.userId}`);
  const doStub = env.REALTIME.get(doId);
  return doStub.fetch('https://do/connect', request);
}

// ===== Stats Handler =====
async function handleStats(request, env, session, corsHeaders) {
  const now = Date.now();
  const todayStart = new Date().setHours(0, 0, 0, 0);

  // Total cards
  const totalCards = await env.DB.prepare('SELECT COUNT(*) as count FROM cards WHERE user_id = ?')
    .bind(session.userId)
    .first();

  // Due today
  const dueToday = await env.DB.prepare('SELECT COUNT(*) as count FROM sr_state WHERE user_id = ? AND due_at <= ?')
    .bind(session.userId, now)
    .first();

  // Reviewed today
  const reviewedToday = await env.DB.prepare('SELECT COUNT(*) as count FROM review_log WHERE user_id = ? AND reviewed_at >= ?')
    .bind(session.userId, todayStart)
    .first();

  // Average grade today
  const avgGrade = await env.DB.prepare('SELECT AVG(grade) as avg FROM review_log WHERE user_id = ? AND reviewed_at >= ?')
    .bind(session.userId, todayStart)
    .first();

  return new Response(JSON.stringify({
    ok: true,
    total_cards: totalCards.count,
    due_today: dueToday.count,
    reviewed_today: reviewedToday.count,
    avg_grade: avgGrade.avg ? parseFloat(avgGrade.avg.toFixed(2)) : 0,
  }), {
    headers: corsHeaders,
  });
}

// ===== Frontend HTML =====
function getHTML() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Spaced Repetition Learning Cards</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      min-height: 100vh;
      padding: 20px;
    }
    .container {
      max-width: 1200px;
      margin: 0 auto;
    }
    .card {
      background: white;
      border-radius: 12px;
      padding: 24px;
      margin-bottom: 20px;
      box-shadow: 0 4px 6px rgba(0,0,0,0.1);
    }
    h1, h2 { color: #333; margin-bottom: 16px; }
    .btn {
      background: #667eea;
      color: white;
      border: none;
      padding: 10px 20px;
      border-radius: 6px;
      cursor: pointer;
      font-size: 14px;
      margin-right: 8px;
      margin-bottom: 8px;
    }
    .btn:hover { background: #5568d3; }
    .btn-secondary { background: #6c757d; }
    .btn-secondary:hover { background: #5a6268; }
    .btn-danger { background: #dc3545; }
    .btn-danger:hover { background: #c82333; }
    .btn-success { background: #28a745; }
    .btn-success:hover { background: #218838; }
    input, textarea {
      width: 100%;
      padding: 10px;
      border: 1px solid #ddd;
      border-radius: 6px;
      margin-bottom: 12px;
      font-size: 14px;
    }
    textarea { resize: vertical; min-height: 80px; }
    .hidden { display: none; }
    .stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 16px;
      margin-bottom: 20px;
    }
    .stat-box {
      background: white;
      padding: 20px;
      border-radius: 12px;
      box-shadow: 0 2px 4px rgba(0,0,0,0.1);
      text-align: center;
    }
    .stat-value {
      font-size: 32px;
      font-weight: bold;
      color: #667eea;
    }
    .stat-label {
      font-size: 14px;
      color: #666;
      margin-top: 8px;
    }
    .card-list {
      display: grid;
      gap: 12px;
    }
    .card-item {
      background: #f8f9fa;
      padding: 16px;
      border-radius: 8px;
      border-left: 4px solid #667eea;
    }
    .review-card {
      background: white;
      padding: 40px;
      border-radius: 12px;
      text-align: center;
      min-height: 300px;
      display: flex;
      flex-direction: column;
      justify-content: center;
    }
    .review-front {
      font-size: 24px;
      font-weight: bold;
      color: #333;
      margin-bottom: 20px;
    }
    .review-back {
      font-size: 18px;
      color: #666;
      margin-bottom: 30px;
      padding-top: 20px;
      border-top: 2px solid #eee;
    }
    .grade-buttons {
      display: flex;
      justify-content: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .grade-btn {
      padding: 12px 20px;
      font-size: 16px;
      font-weight: bold;
      min-width: 60px;
    }
    .grade-0 { background: #dc3545; }
    .grade-1 { background: #fd7e14; }
    .grade-2 { background: #ffc107; color: #333; }
    .grade-3 { background: #20c997; }
    .grade-4 { background: #17a2b8; }
    .grade-5 { background: #28a745; }
    .search-bar {
      display: flex;
      gap: 8px;
      margin-bottom: 16px;
    }
    .search-bar input {
      flex: 1;
      margin-bottom: 0;
    }
    .pagination {
      display: flex;
      justify-content: center;
      gap: 8px;
      margin-top: 16px;
    }
    .error { color: #dc3545; margin-bottom: 12px; }
    .success { color: #28a745; margin-bottom: 12px; }
    .nav {
      display: flex;
      gap: 12px;
      margin-bottom: 20px;
      flex-wrap: wrap;
    }
    .realtime-indicator {
      position: fixed;
      top: 20px;
      right: 20px;
      background: white;
      padding: 8px 16px;
      border-radius: 20px;
      box-shadow: 0 2px 8px rgba(0,0,0,0.15);
      font-size: 12px;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .status-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #28a745;
      animation: pulse 2s infinite;
    }
    @keyframes pulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.5; }
    }
    .form-group { margin-bottom: 16px; }
    label { display: block; margin-bottom: 4px; color: #333; font-weight: 500; }
  </style>
</head>
<body>
  <div class="realtime-indicator hidden" id="realtimeIndicator">
    <div class="status-dot"></div>
    <span>Live</span>
  </div>

  <div class="container">
    <!-- Auth View -->
    <div id="authView" class="card">
      <h1>Spaced Repetition Learning Cards</h1>
      <div id="authError" class="error hidden"></div>

      <div id="loginForm">
        <h2>Login</h2>
        <input type="text" id="loginUsername" placeholder="Username">
        <input type="password" id="loginPassword" placeholder="Password">
        <button class="btn" onclick="login()">Login</button>
        <button class="btn btn-secondary" onclick="showRegister()">Register</button>
      </div>

      <div id="registerForm" class="hidden">
        <h2>Register</h2>
        <input type="text" id="registerUsername" placeholder="Username">
        <input type="password" id="registerPassword" placeholder="Password">
        <button class="btn" onclick="register()">Register</button>
        <button class="btn btn-secondary" onclick="showLogin()">Back to Login</button>
      </div>
    </div>

    <!-- App View -->
    <div id="appView" class="hidden">
      <div class="card">
        <h1>Learning Cards <span id="usernameDisplay"></span></h1>
        <div class="nav">
          <button class="btn" onclick="showStats()">Dashboard</button>
          <button class="btn" onclick="showCards()">My Cards</button>
          <button class="btn" onclick="showReview()">Review</button>
          <button class="btn btn-secondary" onclick="logout()">Logout</button>
        </div>
      </div>

      <!-- Stats View -->
      <div id="statsView" class="hidden">
        <div class="stats">
          <div class="stat-box">
            <div class="stat-value" id="totalCards">0</div>
            <div class="stat-label">Total Cards</div>
          </div>
          <div class="stat-box">
            <div class="stat-value" id="dueToday">0</div>
            <div class="stat-label">Due Today</div>
          </div>
          <div class="stat-box">
            <div class="stat-value" id="reviewedToday">0</div>
            <div class="stat-label">Reviewed Today</div>
          </div>
          <div class="stat-box">
            <div class="stat-value" id="avgGrade">0</div>
            <div class="stat-label">Avg Grade</div>
          </div>
        </div>
      </div>

      <!-- Cards View -->
      <div id="cardsView" class="hidden">
        <div class="card">
          <h2>My Cards</h2>
          <button class="btn" onclick="showNewCard()">New Card</button>

          <div class="search-bar">
            <input type="text" id="searchQuery" placeholder="Search front/back...">
            <input type="text" id="searchTag" placeholder="Filter by tag...">
            <button class="btn" onclick="searchCards()">Search</button>
          </div>

          <div class="card-list" id="cardList"></div>
          <div class="pagination" id="pagination"></div>
        </div>

        <!-- New/Edit Card Modal -->
        <div id="cardModal" class="card hidden">
          <h2 id="cardModalTitle">New Card</h2>
          <div class="form-group">
            <label>Front (Question)</label>
            <textarea id="cardFront"></textarea>
          </div>
          <div class="form-group">
            <label>Back (Answer)</label>
            <textarea id="cardBack"></textarea>
          </div>
          <div class="form-group">
            <label>Tags (comma-separated)</label>
            <input type="text" id="cardTags" placeholder="e.g., jp, vocabulary">
          </div>
          <button class="btn" onclick="saveCard()">Save</button>
          <button class="btn btn-secondary" onclick="closeCardModal()">Cancel</button>
        </div>
      </div>

      <!-- Review View -->
      <div id="reviewView" class="hidden">
        <div class="card">
          <h2>Review Mode</h2>
          <div id="reviewContent"></div>
        </div>
      </div>
    </div>
  </div>

  <script>
    // Global state
    let currentUser = null;
    let currentView = 'stats';
    let currentCard = null;
    let editingCardId = null;
    let cardsData = { items: [], total: 0 };
    let currentPage = 0;
    let pageSize = 10;
    let eventSource = null;

    // Initialize
    checkAuth();

    async function checkAuth() {
      try {
        const res = await fetch('/api/me');
        if (res.ok) {
          const data = await res.json();
          currentUser = data.username;
          showApp();
          connectRealtime();
        } else {
          showAuth();
        }
      } catch (e) {
        showAuth();
      }
    }

    function showAuth() {
      document.getElementById('authView').classList.remove('hidden');
      document.getElementById('appView').classList.add('hidden');
    }

    function showApp() {
      document.getElementById('authView').classList.add('hidden');
      document.getElementById('appView').classList.remove('hidden');
      document.getElementById('usernameDisplay').textContent = '(' + currentUser + ')';
      showStats();
    }

    function showLogin() {
      document.getElementById('loginForm').classList.remove('hidden');
      document.getElementById('registerForm').classList.add('hidden');
    }

    function showRegister() {
      document.getElementById('loginForm').classList.add('hidden');
      document.getElementById('registerForm').classList.remove('hidden');
    }

    async function login() {
      const username = document.getElementById('loginUsername').value;
      const password = document.getElementById('loginPassword').value;

      try {
        const res = await fetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password })
        });

        const data = await res.json();
        if (data.ok) {
          currentUser = data.username;
          showApp();
          connectRealtime();
        } else {
          showError(data.error || 'Login failed');
        }
      } catch (e) {
        showError('Network error');
      }
    }

    async function register() {
      const username = document.getElementById('registerUsername').value;
      const password = document.getElementById('registerPassword').value;

      try {
        const res = await fetch('/api/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password })
        });

        const data = await res.json();
        if (data.ok) {
          showLogin();
          showSuccess('Registration successful! Please login.');
        } else {
          showError(data.error || 'Registration failed');
        }
      } catch (e) {
        showError('Network error');
      }
    }

    async function logout() {
      await fetch('/api/logout', { method: 'POST' });
      if (eventSource) {
        eventSource.close();
        eventSource = null;
      }
      currentUser = null;
      showAuth();
    }

    function showError(msg) {
      const el = document.getElementById('authError');
      el.textContent = msg;
      el.classList.remove('hidden');
    }

    function showSuccess(msg) {
      const el = document.getElementById('authError');
      el.textContent = msg;
      el.className = 'success';
      setTimeout(() => el.classList.add('hidden'), 3000);
    }

    // Navigation
    function showStats() {
      currentView = 'stats';
      document.getElementById('statsView').classList.remove('hidden');
      document.getElementById('cardsView').classList.add('hidden');
      document.getElementById('reviewView').classList.add('hidden');
      loadStats();
    }

    function showCards() {
      currentView = 'cards';
      document.getElementById('statsView').classList.add('hidden');
      document.getElementById('cardsView').classList.remove('hidden');
      document.getElementById('reviewView').classList.add('hidden');
      loadCards();
    }

    function showReview() {
      currentView = 'review';
      document.getElementById('statsView').classList.add('hidden');
      document.getElementById('cardsView').classList.add('hidden');
      document.getElementById('reviewView').classList.remove('hidden');
      loadNextReview();
    }

    // Stats
    async function loadStats() {
      try {
        const res = await fetch('/api/stats');
        const data = await res.json();
        if (data.ok) {
          document.getElementById('totalCards').textContent = data.total_cards;
          document.getElementById('dueToday').textContent = data.due_today;
          document.getElementById('reviewedToday').textContent = data.reviewed_today;
          document.getElementById('avgGrade').textContent = data.avg_grade.toFixed(1);
        }
      } catch (e) {
        console.error('Failed to load stats:', e);
      }
    }

    // Cards
    async function loadCards(page = 0) {
      currentPage = page;
      const query = document.getElementById('searchQuery')?.value || '';
      const tag = document.getElementById('searchTag')?.value || '';

      try {
        const params = new URLSearchParams({
          limit: pageSize,
          offset: page * pageSize,
          query,
          tag
        });

        const res = await fetch('/api/cards?' + params);
        const data = await res.json();
        if (data.ok) {
          cardsData = data;
          renderCards();
        }
      } catch (e) {
        console.error('Failed to load cards:', e);
      }
    }

    function renderCards() {
      const list = document.getElementById('cardList');
      list.innerHTML = '';

      if (cardsData.items.length === 0) {
        list.innerHTML = '<div class="card-item">No cards found. Create your first card!</div>';
        return;
      }

      cardsData.items.forEach(card => {
        const div = document.createElement('div');
        div.className = 'card-item';
        const dueDate = new Date(card.due_at);
        const isDue = card.due_at <= Date.now();
        div.innerHTML = \`
          <div style="display: flex; justify-content: space-between; align-items: start;">
            <div style="flex: 1;">
              <strong>Q:</strong> \${escapeHtml(card.front)}<br>
              <strong>A:</strong> \${escapeHtml(card.back)}<br>
              <small>Tags: \${escapeHtml(card.tags) || 'none'} | Due: \${dueDate.toLocaleString()} \${isDue ? '(Due!)' : ''}</small>
            </div>
            <div>
              <button class="btn btn-secondary" style="padding: 6px 12px; margin-right: 4px;" onclick="editCard(\${card.id})">Edit</button>
              <button class="btn btn-danger" style="padding: 6px 12px;" onclick="deleteCard(\${card.id})">Delete</button>
            </div>
          </div>
        \`;
        list.appendChild(div);
      });

      renderPagination();
    }

    function renderPagination() {
      const pagination = document.getElementById('pagination');
      pagination.innerHTML = '';

      const totalPages = Math.ceil(cardsData.total / pageSize);
      if (totalPages <= 1) return;

      for (let i = 0; i < totalPages; i++) {
        const btn = document.createElement('button');
        btn.className = 'btn' + (i === currentPage ? ' btn-success' : ' btn-secondary');
        btn.textContent = i + 1;
        btn.onclick = () => loadCards(i);
        pagination.appendChild(btn);
      }
    }

    function searchCards() {
      loadCards(0);
    }

    function showNewCard() {
      editingCardId = null;
      document.getElementById('cardModalTitle').textContent = 'New Card';
      document.getElementById('cardFront').value = '';
      document.getElementById('cardBack').value = '';
      document.getElementById('cardTags').value = '';
      document.getElementById('cardModal').classList.remove('hidden');
    }

    async function editCard(id) {
      const card = cardsData.items.find(c => c.id === id);
      if (!card) return;

      editingCardId = id;
      document.getElementById('cardModalTitle').textContent = 'Edit Card';
      document.getElementById('cardFront').value = card.front;
      document.getElementById('cardBack').value = card.back;
      document.getElementById('cardTags').value = card.tags;
      document.getElementById('cardModal').classList.remove('hidden');
    }

    async function saveCard() {
      const front = document.getElementById('cardFront').value;
      const back = document.getElementById('cardBack').value;
      const tags = document.getElementById('cardTags').value;

      try {
        const url = editingCardId ? \`/api/cards/\${editingCardId}\` : '/api/cards';
        const method = editingCardId ? 'PUT' : 'POST';

        const res = await fetch(url, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ front, back, tags })
        });

        const data = await res.json();
        if (data.ok) {
          closeCardModal();
          loadCards(currentPage);
          loadStats();
        }
      } catch (e) {
        console.error('Failed to save card:', e);
      }
    }

    async function deleteCard(id) {
      if (!confirm('Delete this card?')) return;

      try {
        const res = await fetch(\`/api/cards/\${id}\`, { method: 'DELETE' });
        const data = await res.json();
        if (data.ok) {
          loadCards(currentPage);
          loadStats();
        }
      } catch (e) {
        console.error('Failed to delete card:', e);
      }
    }

    function closeCardModal() {
      document.getElementById('cardModal').classList.add('hidden');
    }

    // Review
    async function loadNextReview() {
      try {
        const res = await fetch('/api/review/next');
        const data = await res.json();

        if (data.ok) {
          if (!data.item) {
            document.getElementById('reviewContent').innerHTML = \`
              <div class="review-card">
                <div style="font-size: 24px; color: #28a745;">
                  🎉 No cards due for review!
                </div>
                <div style="margin-top: 20px; color: #666;">
                  Great job! Come back later or create more cards.
                </div>
                <button class="btn" style="margin-top: 20px;" onclick="showStats()">Back to Dashboard</button>
              </div>
            \`;
          } else {
            currentCard = data.item;
            renderReviewCard(false);
          }
        }
      } catch (e) {
        console.error('Failed to load review:', e);
      }
    }

    function renderReviewCard(showAnswer) {
      if (!currentCard) return;

      const content = document.getElementById('reviewContent');
      content.innerHTML = \`
        <div class="review-card">
          <div class="review-front">\${escapeHtml(currentCard.front)}</div>
          \${showAnswer ? \`
            <div class="review-back">\${escapeHtml(currentCard.back)}</div>
            <div style="margin-bottom: 20px; color: #666;">Rate your recall:</div>
            <div class="grade-buttons">
              <button class="btn grade-btn grade-0" onclick="submitGrade(0)">0<br>Complete Blackout</button>
              <button class="btn grade-btn grade-1" onclick="submitGrade(1)">1<br>Incorrect</button>
              <button class="btn grade-btn grade-2" onclick="submitGrade(2)">2<br>Hard</button>
              <button class="btn grade-btn grade-3" onclick="submitGrade(3)">3<br>Good</button>
              <button class="btn grade-btn grade-4" onclick="submitGrade(4)">4<br>Easy</button>
              <button class="btn grade-btn grade-5" onclick="submitGrade(5)">5<br>Perfect</button>
            </div>
          \` : \`
            <button class="btn btn-success" style="font-size: 18px; padding: 16px 32px;" onclick="showAnswer()">Show Answer</button>
          \`}
        </div>
      \`;
    }

    function showAnswer() {
      renderReviewCard(true);
    }

    async function submitGrade(grade) {
      if (!currentCard) return;

      try {
        const res = await fetch('/api/review/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ card_id: currentCard.id, grade })
        });

        const data = await res.json();
        if (data.ok) {
          loadNextReview();
          loadStats();
        }
      } catch (e) {
        console.error('Failed to submit review:', e);
      }
    }

    // Realtime
    function connectRealtime() {
      if (eventSource) return;

      eventSource = new EventSource('/api/realtime');

      eventSource.onopen = () => {
        document.getElementById('realtimeIndicator').classList.remove('hidden');
      };

      eventSource.addEventListener('review', (e) => {
        const data = JSON.parse(e.data);
        console.log('Realtime event:', data);
        loadStats();
        if (currentView === 'cards') {
          loadCards(currentPage);
        }
      });

      eventSource.onerror = () => {
        console.error('SSE connection error');
        document.getElementById('realtimeIndicator').classList.add('hidden');
        eventSource.close();
        eventSource = null;
        setTimeout(connectRealtime, 5000);
      };
    }

    function escapeHtml(text) {
      const div = document.createElement('div');
      div.textContent = text;
      return div.innerHTML;
    }
  </script>
</body>
</html>`;
}
