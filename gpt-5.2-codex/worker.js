const DAY_MS = 24 * 60 * 60 * 1000;
const SESSION_TTL_SEC = 7 * 24 * 60 * 60;
let schemaReady = false;

export class RealtimeDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.clients = new Set();
    this.encoder = new TextEncoder();
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET") {
      return this.handleSSE(request, url);
    }
    if (request.method === "POST") {
      const payload = await request.json();
      this.broadcast(payload);
      return jsonResponse({ ok: true });
    }
    return new Response("Not Found", { status: 404 });
  }

  handleSSE(request, url) {
    const headers = {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    };

    const stream = new ReadableStream({
      start: (controller) => {
        this.clients.add(controller);
        const onAbort = () => {
          this.clients.delete(controller);
          try {
            controller.close();
          } catch {
            // ignore
          }
        };
        request.signal.addEventListener("abort", onAbort, { once: true });
        controller.enqueue(this.encoder.encode(`event: hello\ndata: ${Date.now()}\n\n`));
      },
      cancel: (reason) => {
        // Clean up is handled by abort or enqueue failure
      },
    });

    return new Response(stream, { headers });
  }

  broadcast(payload) {
    const data = `event: review\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const controller of this.clients) {
      try {
        controller.enqueue(this.encoder.encode(data));
      } catch (err) {
        this.clients.delete(controller);
      }
    }
  }
}

export default {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      if (url.pathname === "/") {
        return htmlResponse(renderHTML());
      }

      if (url.pathname === "/api/realtime") {
        const session = await requireSession(request, env);
        if (!session) return jsonError("unauthorized", 401);
        const id = env.REALTIME.idFromName(`user:${session.userId}`);
        const stub = env.REALTIME.get(id);
        return stub.fetch(new Request(url.toString(), request));
      }

      if (url.pathname.startsWith("/api/")) {
        await ensureSchema(env);
        return handleApi(request, env, url);
      }

      return new Response("Not Found", { status: 404 });
    } catch (err) {
      console.error("Unhandled error", err);
      return jsonError("internal_error", 500);
    }
  },
};

async function handleApi(request, env, url) {
  const method = request.method.toUpperCase();

  if (isStateChanging(method) && !csrfOk(request)) {
    return jsonError("csrf_blocked", 403);
  }

  if (url.pathname === "/api/register" && method === "POST") {
    const body = await safeJson(request);
    if (!body || !body.username || !body.password) return jsonError("missing_fields", 400);
    const username = String(body.username).trim();
    const password = String(body.password);
    if (!validUsername(username) || !validPassword(password)) return jsonError("invalid_credentials", 400);

    const exists = await env.DB.prepare("SELECT id FROM users WHERE username = ?").bind(username).first();
    if (exists) return jsonError("username_exists", 409);

    const passHash = await hashPassword(password, env.APP_SECRET);
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO users (username, pass_hash, created_at) VALUES (?, ?, ?)"
    ).bind(username, passHash, now).run();

    return jsonResponse({ ok: true }, 201);
  }

  if (url.pathname === "/api/login" && method === "POST") {
    const body = await safeJson(request);
    if (!body || !body.username || !body.password) return jsonError("missing_fields", 400);
    const username = String(body.username).trim();
    const password = String(body.password);

    const row = await env.DB.prepare("SELECT id, pass_hash FROM users WHERE username = ?").bind(username).first();
    if (!row) return jsonError("invalid_login", 401);

    const ok = await verifyPassword(password, env.APP_SECRET, row.pass_hash);
    if (!ok) return jsonError("invalid_login", 401);

    const sessionToken = await createSession(env, { userId: row.id, username });
    const headers = new Headers({ "Content-Type": "application/json; charset=utf-8" });
    headers.append("Set-Cookie", buildSessionCookie(sessionToken));
    return new Response(JSON.stringify({ ok: true, username }), { status: 200, headers });
  }

  if (url.pathname === "/api/logout" && method === "POST") {
    const token = getSessionToken(request);
    if (token) await env.SESSIONS.delete(`session:${token}`);
    const headers = new Headers({ "Content-Type": "application/json; charset=utf-8" });
    headers.append("Set-Cookie", clearSessionCookie());
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
  }

  if (url.pathname === "/api/me" && method === "GET") {
    const session = await requireSession(request, env);
    if (!session) return jsonError("unauthorized", 401);
    return jsonResponse({ ok: true, username: session.username });
  }

  if (url.pathname === "/api/cards" && method === "GET") {
    const session = await requireSession(request, env);
    if (!session) return jsonError("unauthorized", 401);

    const query = (url.searchParams.get("query") || "").trim();
    const tag = (url.searchParams.get("tag") || "").trim();
    const limit = clampInt(url.searchParams.get("limit"), 1, 100, 20);
    const offset = clampInt(url.searchParams.get("offset"), 0, 100000, 0);

    const where = ["c.user_id = ?"];
    const params = [session.userId];

    if (query) {
      where.push("(c.front LIKE ? OR c.back LIKE ?)");
      const like = `%${query}%`;
      params.push(like, like);
    }
    if (tag) {
      where.push("(',' || c.tags || ',') LIKE ?");
      params.push(`%,${tag},%`);
    }

    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

    const listSql = `
      SELECT c.id, c.front, c.back, c.tags, s.due_at
      FROM cards c
      LEFT JOIN sr_state s ON s.card_id = c.id
      ${whereSql}
      ORDER BY c.updated_at DESC
      LIMIT ? OFFSET ?
    `;
    const listParams = [...params, limit, offset];
    const items = await env.DB.prepare(listSql).bind(...listParams).all();

    const countSql = `SELECT COUNT(*) as count FROM cards c ${whereSql}`;
    const countRow = await env.DB.prepare(countSql).bind(...params).first();

    return jsonResponse({ ok: true, items: items.results || [], total: countRow?.count || 0 });
  }

  if (url.pathname === "/api/cards" && method === "POST") {
    const session = await requireSession(request, env);
    if (!session) return jsonError("unauthorized", 401);

    const body = await safeJson(request);
    if (!body || !body.front || !body.back) return jsonError("missing_fields", 400);
    const front = String(body.front);
    const back = String(body.back);
    const tags = String(body.tags || "");

    if (!validCardText(front, back, tags)) return jsonError("invalid_fields", 400);

    const now = Date.now();
    const insert = await env.DB.prepare(
      "INSERT INTO cards (user_id, front, back, tags, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).bind(session.userId, front, back, tags, now, now).run();

    const cardId = insert.lastRowId;
    await env.DB.prepare(
      "INSERT INTO sr_state (card_id, user_id, due_at, interval_days, ease_factor, reps, lapses, last_grade, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(cardId, session.userId, now, 0, 2.5, 0, 0, 0, now).run();

    return jsonResponse({ ok: true, id: cardId }, 201);
  }

  if (url.pathname.startsWith("/api/cards/") && method === "PUT") {
    const session = await requireSession(request, env);
    if (!session) return jsonError("unauthorized", 401);

    const id = parseId(url.pathname.split("/").pop());
    if (!id) return jsonError("invalid_id", 400);

    const body = await safeJson(request);
    if (!body || !body.front || !body.back) return jsonError("missing_fields", 400);

    const front = String(body.front);
    const back = String(body.back);
    const tags = String(body.tags || "");
    if (!validCardText(front, back, tags)) return jsonError("invalid_fields", 400);

    const now = Date.now();
    const result = await env.DB.prepare(
      "UPDATE cards SET front = ?, back = ?, tags = ?, updated_at = ? WHERE id = ? AND user_id = ?"
    ).bind(front, back, tags, now, id, session.userId).run();

    if (!result.changes) return jsonError("not_found", 404);
    return jsonResponse({ ok: true });
  }

  if (url.pathname.startsWith("/api/cards/") && method === "DELETE") {
    const session = await requireSession(request, env);
    if (!session) return jsonError("unauthorized", 401);

    const id = parseId(url.pathname.split("/").pop());
    if (!id) return jsonError("invalid_id", 400);

    const statements = [
      env.DB.prepare("DELETE FROM review_log WHERE card_id = ? AND user_id = ?").bind(id, session.userId),
      env.DB.prepare("DELETE FROM sr_state WHERE card_id = ? AND user_id = ?").bind(id, session.userId),
      env.DB.prepare("DELETE FROM cards WHERE id = ? AND user_id = ?").bind(id, session.userId),
    ];
    const results = await env.DB.batch(statements);
    const deleted = results[2]?.changes || 0;
    if (!deleted) return jsonError("not_found", 404);
    return jsonResponse({ ok: true });
  }

  if (url.pathname === "/api/review/next" && method === "GET") {
    const session = await requireSession(request, env);
    if (!session) return jsonError("unauthorized", 401);

    const now = Date.now();
    const row = await env.DB.prepare(
      `
      SELECT c.id, c.front, c.back, s.due_at, s.interval_days, s.ease_factor, s.reps, s.lapses, s.last_grade
      FROM sr_state s
      JOIN cards c ON c.id = s.card_id
      WHERE s.user_id = ? AND s.due_at <= ?
      ORDER BY s.due_at ASC
      LIMIT 1
      `
    ).bind(session.userId, now).first();

    if (!row) return jsonResponse({ ok: true, item: null });

    return jsonResponse({
      ok: true,
      item: {
        id: row.id,
        front: row.front,
        back: row.back,
        due_at: row.due_at,
        state: {
          due_at: row.due_at,
          interval_days: row.interval_days,
          ease_factor: row.ease_factor,
          reps: row.reps,
          lapses: row.lapses,
          last_grade: row.last_grade,
        },
      },
    });
  }

  if (url.pathname === "/api/review/submit" && method === "POST") {
    const session = await requireSession(request, env);
    if (!session) return jsonError("unauthorized", 401);

    const body = await safeJson(request);
    if (!body || !body.card_id || body.grade === undefined) return jsonError("missing_fields", 400);
    const cardId = parseId(body.card_id);
    const grade = Number(body.grade);
    if (!cardId || !Number.isInteger(grade) || grade < 0 || grade > 5) {
      return jsonError("invalid_grade", 400);
    }

    const state = await env.DB.prepare(
      "SELECT interval_days, ease_factor, reps, lapses FROM sr_state WHERE card_id = ? AND user_id = ?"
    ).bind(cardId, session.userId).first();
    if (!state) return jsonError("not_found", 404);

    const now = Date.now();
    const updated = sm2Update(state, grade, now);

    await env.DB.batch([
      env.DB.prepare(
        "UPDATE sr_state SET due_at = ?, interval_days = ?, ease_factor = ?, reps = ?, lapses = ?, last_grade = ?, updated_at = ? WHERE card_id = ? AND user_id = ?"
      ).bind(
        updated.due_at,
        updated.interval_days,
        updated.ease_factor,
        updated.reps,
        updated.lapses,
        grade,
        now,
        cardId,
        session.userId
      ),
      env.DB.prepare(
        "INSERT INTO review_log (user_id, card_id, grade, reviewed_at) VALUES (?, ?, ?, ?)"
      ).bind(session.userId, cardId, grade, now),
    ]);

    const stats = await computeStats(env, session.userId);

    const id = env.REALTIME.idFromName(`user:${session.userId}`);
    const stub = env.REALTIME.get(id);
    const payload = {
      card_id: cardId,
      grade,
      due_at: updated.due_at,
      interval_days: updated.interval_days,
      ease_factor: updated.ease_factor,
      reviewed_at: now,
      stats,
    };
    stub.fetch("https://realtime/broadcast", { method: "POST", body: JSON.stringify(payload) });

    return jsonResponse({
      ok: true,
      due_at: updated.due_at,
      interval_days: updated.interval_days,
      ease_factor: updated.ease_factor,
    });
  }

  if (url.pathname === "/api/stats" && method === "GET") {
    const session = await requireSession(request, env);
    if (!session) return jsonError("unauthorized", 401);
    const stats = await computeStats(env, session.userId);
    return jsonResponse({ ok: true, ...stats });
  }

  return jsonError("not_found", 404);
}

async function ensureSchema(env) {
  if (schemaReady) return;
  const sql = `
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      pass_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      front TEXT NOT NULL,
      back TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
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
    );
    CREATE TABLE IF NOT EXISTS review_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      card_id INTEGER NOT NULL,
      grade INTEGER NOT NULL,
      reviewed_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_cards_user ON cards(user_id);
    CREATE INDEX IF NOT EXISTS idx_sr_user_due ON sr_state(user_id, due_at);
    CREATE INDEX IF NOT EXISTS idx_review_user_time ON review_log(user_id, reviewed_at);
  `;
  await env.DB.exec(sql);
  schemaReady = true;
}

function sm2Update(state, grade, now) {
  const result = {
    interval_days: state.interval_days,
    ease_factor: state.ease_factor,
    reps: state.reps,
    lapses: state.lapses,
    due_at: now,
  };

  if (grade < 3) {
    result.lapses = state.lapses + 1;
    result.reps = 0;
    result.interval_days = 1;
    result.ease_factor = clamp(state.ease_factor - 0.2, 1.3, 3.5);
  } else {
    result.reps = state.reps + 1;
    const delta = (grade - 3) * 0.1;
    result.ease_factor = clamp(state.ease_factor + delta, 1.3, 3.5);

    if (result.reps === 1) {
      result.interval_days = 1;
    } else if (result.reps === 2) {
      result.interval_days = 6;
    } else {
      const next = Math.round(state.interval_days * result.ease_factor);
      result.interval_days = Math.max(state.interval_days + 1, next);
    }
  }

  result.due_at = now + Math.round(result.interval_days * DAY_MS);
  return result;
}

// Algorithm examples for verification (requirements 5.3)
// 1) Three consecutive grade=5 reviews:
//    start: interval=0, EF=2.5, reps=0
//    after 1st (5): interval=1, EF=2.7, reps=1
//    after 2nd (5): interval=6, EF=2.9, reps=2
//    after 3rd (5): interval increases to around 17+ (6*2.9), reps=3
// 2) Failure case (grade=0): lapses+1, reps=0, interval=1, EF down by 0.2
// 3) EF clamp: EF never below 1.3 or above 3.5, grade higher => EF increases more

async function computeStats(env, userId) {
  const now = new Date();
  const start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const end = start + DAY_MS - 1;

  const dueRow = await env.DB.prepare(
    "SELECT COUNT(*) as count FROM sr_state WHERE user_id = ? AND due_at <= ?"
  ).bind(userId, end).first();

  const reviewedRow = await env.DB.prepare(
    "SELECT COUNT(*) as count, AVG(grade) as avg FROM review_log WHERE user_id = ? AND reviewed_at BETWEEN ? AND ?"
  ).bind(userId, start, end).first();

  return {
    due_today: dueRow?.count || 0,
    reviewed_today: reviewedRow?.count || 0,
    avg_grade: reviewedRow?.avg ? Number(reviewedRow.avg.toFixed(2)) : 0,
  };
}

async function requireSession(request, env) {
  const token = getSessionToken(request);
  if (!token) return null;
  const valid = await verifySessionToken(token, env.APP_SECRET);
  if (!valid) return null;
  const data = await env.SESSIONS.get(`session:${token}`, "json");
  if (!data || !data.userId || !data.exp) return null;
  if (Date.now() > data.exp) return null;
  return { userId: data.userId, username: data.username };
}

async function createSession(env, payload) {
  const token = await signedToken(env.APP_SECRET);
  const exp = Date.now() + SESSION_TTL_SEC * 1000;
  await env.SESSIONS.put(`session:${token}`, JSON.stringify({ ...payload, exp }), {
    expirationTtl: SESSION_TTL_SEC,
  });
  return token;
}

function buildSessionCookie(token) {
  return `session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_SEC}`;
}

function clearSessionCookie() {
  return "session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0";
}

function getSessionToken(request) {
  const cookie = request.headers.get("Cookie") || "";
  const parts = cookie.split(";").map((p) => p.trim());
  for (const part of parts) {
    if (part.startsWith("session=")) return part.slice("session=".length);
  }
  return null;
}

function csrfOk(request) {
  const origin = request.headers.get("Origin");
  const referer = request.headers.get("Referer");
  const url = new URL(request.url);
  const originOk = origin && origin === url.origin;
  const refererOk = referer && referer.startsWith(url.origin + "/");
  return originOk || refererOk;
}

function isStateChanging(method) {
  return method === "POST" || method === "PUT" || method === "DELETE";
}

function validUsername(name) {
  return name.length >= 3 && name.length <= 128;
}

function validPassword(pass) {
  return pass.length >= 6 && pass.length <= 128;
}

function validCardText(front, back, tags) {
  if (front.length === 0 || back.length === 0) return false;
  if (front.length > 2000 || back.length > 2000) return false;
  if (tags.length > 200) return false;
  return true;
}

function parseId(value) {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) return null;
  return num;
}

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const int = Math.floor(num);
  return Math.min(max, Math.max(min, int));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

async function safeJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function jsonError(message, status) {
  return jsonResponse({ ok: false, error: message }, status);
}

function htmlResponse(html) {
  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

async function hashPassword(password, secret) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iterations = 100000;
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`${password}:${secret}`),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    keyMaterial,
    256
  );
  const hash = base64UrlEncode(new Uint8Array(bits));
  return `v1$${iterations}$${base64UrlEncode(salt)}$${hash}`;
}

async function verifyPassword(password, secret, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 4) return false;
  const [version, iterStr, saltB64, hashB64] = parts;
  if (version !== "v1") return false;
  const iterations = Number(iterStr);
  if (!Number.isFinite(iterations)) return false;
  const salt = base64UrlDecode(saltB64);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`${password}:${secret}`),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    keyMaterial,
    256
  );
  const hash = base64UrlEncode(new Uint8Array(bits));
  return timingSafeEqual(hash, hashB64);
}

async function signedToken(secret) {
  const token = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const signature = await hmacSHA256(secret, token);
  return `${token}.${signature}`;
}

async function verifySessionToken(token, secret) {
  const parts = String(token).split(".");
  if (parts.length !== 2) return false;
  const [raw, sig] = parts;
  const expected = await hmacSHA256(secret, raw);
  return timingSafeEqual(expected, sig);
}

async function hmacSHA256(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return base64UrlEncode(new Uint8Array(sig));
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function base64UrlEncode(bytes) {
  const bin = String.fromCharCode(...bytes);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(str) {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function renderHTML() {
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Spaced Cards</title>
  <style>
    :root {
      --bg: #f6f1e7;
      --ink: #1d1b18;
      --accent: #b2432e;
      --muted: #6b5e54;
      --card: #fff8ee;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: "Iowan Old Style", "Palatino Linotype", "Book Antiqua", Palatino, serif;
      color: var(--ink);
      background: radial-gradient(circle at 10% 10%, #f0e4d2 0%, var(--bg) 55%, #efe7da 100%);
    }
    header {
      padding: 20px 24px;
      border-bottom: 2px solid #e1d3c3;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    h1 { margin: 0; font-size: 22px; letter-spacing: 1px; }
    main { padding: 24px; display: grid; gap: 20px; }
    .panel {
      background: var(--card);
      border: 2px solid #e6d6c2;
      padding: 16px;
      border-radius: 12px;
      box-shadow: 0 10px 20px rgba(0,0,0,0.06);
    }
    .hidden { display: none; }
    input, textarea, select, button {
      font-family: inherit;
      font-size: 14px;
    }
    input, textarea {
      width: 100%;
      padding: 8px;
      border: 1px solid #cbb8a2;
      border-radius: 8px;
      background: #fffdf8;
    }
    button {
      padding: 8px 12px;
      border-radius: 8px;
      border: 1px solid #b88b7a;
      background: var(--accent);
      color: white;
      cursor: pointer;
    }
    button.secondary { background: #fff1de; color: var(--ink); }
    .row { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); }
    .error { color: #a11; margin-top: 8px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { padding: 6px; border-bottom: 1px solid #e0d2c1; }
    .tag { background: #efe2cf; padding: 2px 6px; border-radius: 10px; margin-right: 4px; font-size: 12px; }
    .grade-buttons button { margin-right: 6px; margin-bottom: 6px; }
  </style>
</head>
<body>
  <header>
    <h1>Spaced Cards</h1>
    <div>
      <span id="userLabel"></span>
      <button id="logoutBtn" class="secondary hidden">Logout</button>
    </div>
  </header>
  <main>
    <section id="authPanel" class="panel">
      <h2>登录 / 注册</h2>
      <div class="row">
        <form id="loginForm">
          <h3>登录</h3>
          <input name="username" placeholder="username" required />
          <input name="password" placeholder="password" type="password" required />
          <button>登录</button>
        </form>
        <form id="registerForm">
          <h3>注册</h3>
          <input name="username" placeholder="username" required />
          <input name="password" placeholder="password" type="password" required />
          <button>注册</button>
        </form>
      </div>
      <div id="authError" class="error"></div>
    </section>

    <section id="statsPanel" class="panel hidden">
      <h2>统计</h2>
      <div id="statsText">loading...</div>
    </section>

    <section id="reviewPanel" class="panel hidden">
      <h2>复习</h2>
      <div id="reviewBox">
        <div id="reviewFront"></div>
        <div id="reviewBack" class="hidden"></div>
      </div>
      <div style="margin-top: 10px;">
        <button id="showAnswerBtn" class="secondary">显示答案</button>
      </div>
      <div class="grade-buttons" style="margin-top: 10px;">
        <button data-grade="0">0</button>
        <button data-grade="1">1</button>
        <button data-grade="2">2</button>
        <button data-grade="3">3</button>
        <button data-grade="4">4</button>
        <button data-grade="5">5</button>
      </div>
      <div id="reviewStatus"></div>
    </section>

    <section id="cardsPanel" class="panel hidden">
      <h2>卡片</h2>
      <div class="row">
        <input id="queryInput" placeholder="搜索 front/back" />
        <input id="tagInput" placeholder="标签" />
      </div>
      <div style="margin-top: 10px;">
        <button id="searchBtn" class="secondary">搜索</button>
      </div>
      <div style="margin-top: 16px;">
        <table>
          <thead>
            <tr><th>Front</th><th>Back</th><th>Tags</th><th>Due</th><th>Actions</th></tr>
          </thead>
          <tbody id="cardsTable"></tbody>
        </table>
        <div style="margin-top: 8px;">
          <button id="prevBtn" class="secondary">Prev</button>
          <button id="nextBtn" class="secondary">Next</button>
        </div>
      </div>
      <hr />
      <h3 id="editTitle">新建卡片</h3>
      <form id="cardForm">
        <input name="front" placeholder="Front" required />
        <textarea name="back" placeholder="Back" required></textarea>
        <input name="tags" placeholder="tags: a,b" />
        <button id="saveCardBtn">保存</button>
        <button id="cancelEditBtn" type="button" class="secondary hidden">取消</button>
      </form>
      <div id="cardError" class="error"></div>
    </section>
  </main>

  <script>
    const authPanel = document.getElementById('authPanel');
    const cardsPanel = document.getElementById('cardsPanel');
    const statsPanel = document.getElementById('statsPanel');
    const reviewPanel = document.getElementById('reviewPanel');
    const userLabel = document.getElementById('userLabel');
    const logoutBtn = document.getElementById('logoutBtn');
    const authError = document.getElementById('authError');
    const cardError = document.getElementById('cardError');
    const statsText = document.getElementById('statsText');
    const reviewFront = document.getElementById('reviewFront');
    const reviewBack = document.getElementById('reviewBack');
    const showAnswerBtn = document.getElementById('showAnswerBtn');
    const reviewStatus = document.getElementById('reviewStatus');
    const cardsTable = document.getElementById('cardsTable');
    const queryInput = document.getElementById('queryInput');
    const tagInput = document.getElementById('tagInput');
    const prevBtn = document.getElementById('prevBtn');
    const nextBtn = document.getElementById('nextBtn');
    const searchBtn = document.getElementById('searchBtn');
    const cardForm = document.getElementById('cardForm');
    const editTitle = document.getElementById('editTitle');
    const cancelEditBtn = document.getElementById('cancelEditBtn');

    let session = null;
    let cardsOffset = 0;
    let cardsLimit = 10;
    let editingId = null;
    let currentCard = null;
    let evtSource = null;

    function showAuth() {
      authPanel.classList.remove('hidden');
      cardsPanel.classList.add('hidden');
      statsPanel.classList.add('hidden');
      reviewPanel.classList.add('hidden');
      logoutBtn.classList.add('hidden');
      userLabel.textContent = '';
    }

    function showApp() {
      authPanel.classList.add('hidden');
      cardsPanel.classList.remove('hidden');
      statsPanel.classList.remove('hidden');
      reviewPanel.classList.remove('hidden');
      logoutBtn.classList.remove('hidden');
    }

    async function api(path, options) {
      const res = await fetch(path, options || {});
      if (res.status === 401) {
        showAuth();
        return null;
      }
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || 'error');
      return data;
    }

    async function loadMe() {
      try {
        const data = await api('/api/me');
        if (data) {
          session = data;
          userLabel.textContent = data.username;
          showApp();
          await refreshAll();
          setupRealtime();
        }
      } catch {
        showAuth();
      }
    }

    async function refreshAll() {
      await loadCards();
      await loadStats();
      await loadNext();
    }

    async function loadCards() {
      const q = encodeURIComponent(queryInput.value || '');
      const tag = encodeURIComponent(tagInput.value || '');
      const url = `/api/cards?query=${q}&tag=${tag}&limit=${cardsLimit}&offset=${cardsOffset}`;
      const data = await api(url);
      if (!data) return;
      cardsTable.innerHTML = '';
      data.items.forEach(item => {
        const tr = document.createElement('tr');
        tr.dataset.tags = item.tags || '';
        tr.innerHTML = `<td>${escapeHtml(item.front)}</td><td>${escapeHtml(item.back)}</td><td>${renderTags(item.tags)}</td><td>${item.due_at ? new Date(item.due_at).toLocaleString() : ''}</td><td><button data-edit="${item.id}" class="secondary">Edit</button> <button data-del="${item.id}" class="secondary">Delete</button></td>`;
        cardsTable.appendChild(tr);
      });
      cardsTable.querySelectorAll('button[data-edit]').forEach(btn => btn.addEventListener('click', () => startEdit(btn.dataset.edit)));
      cardsTable.querySelectorAll('button[data-del]').forEach(btn => btn.addEventListener('click', () => deleteCard(btn.dataset.del)));
    }

    async function loadStats() {
      const data = await api('/api/stats');
      if (!data) return;
      statsText.textContent = `今日待复习 ${data.due_today} | 已复习 ${data.reviewed_today} | 平均分 ${data.avg_grade}`;
    }

    async function loadNext() {
      const data = await api('/api/review/next');
      if (!data) return;
      if (!data.item) {
        reviewFront.textContent = '暂无到期卡片';
        reviewBack.classList.add('hidden');
        currentCard = null;
        return;
      }
      currentCard = data.item;
      reviewFront.textContent = currentCard.front;
      reviewBack.textContent = currentCard.back;
      reviewBack.classList.add('hidden');
      reviewStatus.textContent = '';
    }

    async function submitGrade(grade) {
      if (!currentCard) return;
      try {
        const data = await api('/api/review/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ card_id: currentCard.id, grade })
        });
        reviewStatus.textContent = `下次复习: ${new Date(data.due_at).toLocaleString()} | EF ${data.ease_factor.toFixed(2)}`;
        await loadStats();
        await loadNext();
      } catch (err) {
        reviewStatus.textContent = err.message;
      }
    }

    async function saveCard(e) {
      e.preventDefault();
      cardError.textContent = '';
      const form = new FormData(cardForm);
      const payload = { front: form.get('front'), back: form.get('back'), tags: form.get('tags') };
      try {
        if (editingId) {
          await api(`/api/cards/${editingId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
        } else {
          await api('/api/cards', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
        }
        cardForm.reset();
        stopEdit();
        await loadCards();
      } catch (err) {
        cardError.textContent = err.message;
      }
    }

    async function startEdit(id) {
      editingId = id;
      editTitle.textContent = '编辑卡片';
      cancelEditBtn.classList.remove('hidden');
      const row = Array.from(cardsTable.children).find(tr => tr.querySelector('button[data-edit]')?.dataset.edit === String(id));
      if (!row) return;
      cardForm.front.value = row.children[0].textContent;
      cardForm.back.value = row.children[1].textContent;
      cardForm.tags.value = row.dataset.tags || '';
    }

    function stopEdit() {
      editingId = null;
      editTitle.textContent = '新建卡片';
      cancelEditBtn.classList.add('hidden');
    }

    async function deleteCard(id) {
      if (!confirm('Delete card?')) return;
      await api(`/api/cards/${id}`, { method: 'DELETE' });
      await loadCards();
    }

    function setupRealtime() {
      if (evtSource) evtSource.close();
      evtSource = new EventSource('/api/realtime');
      evtSource.addEventListener('review', (evt) => {
        try {
          const payload = JSON.parse(evt.data || '{}');
          if (payload.stats) {
            statsText.textContent = `今日待复习 ${payload.stats.due_today} | 已复习 ${payload.stats.reviewed_today} | 平均分 ${payload.stats.avg_grade}`;
          } else {
            loadStats();
          }
        } catch {
          loadStats();
        }
      });
    }

    function renderTags(tags) {
      if (!tags) return '';
      return tags.split(',').map(t => t.trim()).filter(Boolean).map(t => `<span class="tag">${escapeHtml(t)}</span>`).join(' ');
    }

    function escapeHtml(str) {
      return String(str).replace(/[&<>"]/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
    }

    document.getElementById('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      authError.textContent = '';
      const form = new FormData(e.target);
      try {
        await api('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: form.get('username'), password: form.get('password') }) });
        await loadMe();
      } catch (err) {
        authError.textContent = err.message;
      }
    });

    document.getElementById('registerForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      authError.textContent = '';
      const form = new FormData(e.target);
      try {
        await api('/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: form.get('username'), password: form.get('password') }) });
        await api('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: form.get('username'), password: form.get('password') }) });
        await loadMe();
      } catch (err) {
        authError.textContent = err.message;
      }
    });

    logoutBtn.addEventListener('click', async () => {
      await api('/api/logout', { method: 'POST' });
      showAuth();
      if (evtSource) evtSource.close();
    });

    searchBtn.addEventListener('click', async () => {
      cardsOffset = 0;
      await loadCards();
    });

    prevBtn.addEventListener('click', async () => {
      cardsOffset = Math.max(0, cardsOffset - cardsLimit);
      await loadCards();
    });

    nextBtn.addEventListener('click', async () => {
      cardsOffset += cardsLimit;
      await loadCards();
    });

    showAnswerBtn.addEventListener('click', () => {
      if (reviewBack.classList.contains('hidden')) reviewBack.classList.remove('hidden');
      else reviewBack.classList.add('hidden');
    });

    document.querySelectorAll('.grade-buttons button').forEach(btn => {
      btn.addEventListener('click', () => submitGrade(Number(btn.dataset.grade)));
    });

    cardForm.addEventListener('submit', saveCard);
    cancelEditBtn.addEventListener('click', () => {
      cardForm.reset();
      stopEdit();
    });

    loadMe();
  </script>
</body>
</html>`;
}
