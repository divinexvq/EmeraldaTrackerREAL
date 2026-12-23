// Emeralda Tracker sync server. One user, one shared token.
//
// GET  /v1/health                  -> { ok, latest }
// GET  /v1/changes?since=N         -> { records: [...], latest, more }
// POST /v1/push { device, records } -> { latest, accepted }
// GET  /v1/history?kind=lot&id=... -> { records: [...] }   (every saved version of one record)
// POST /v1/photos  (JPEG body)      -> { url }              (eBay listing photo, kept PHOTO_DAYS)
// GET  /p/<day>-<id>.jpg            -> the photo; public, so eBay can fetch it

const KINDS = new Set(["collection", "lot", "sale", "snapshot", "show", "event"]);
const MAX_PUSH = 15;       // keeps each request well inside D1's free-plan query limit
const PAGE = 500;
const PHOTO_DAYS = 90;     // eBay copies photos when it creates a listing, so they only need to last until then
const MAX_PHOTO = 5 * 1024 * 1024;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return cors(new Response(null, { status: 204 }));
    if (url.pathname.startsWith("/p/")) return photo(request, env, url);
    if (!env.SYNC_TOKEN) return json({ error: "The server has no SYNC_TOKEN secret yet." }, 503);
    const auth = request.headers.get("Authorization") || "";
    if (!timingSafeEqual(auth, `Bearer ${env.SYNC_TOKEN}`)) return json({ error: "Wrong sync key." }, 401);

    try {
      if (url.pathname === "/v1/photos" && request.method === "POST") return await savePhoto(request, env, url);
      if (url.pathname === "/v1/health") {
        return json({ ok: true, latest: await latest(env), photos: !!env.PHOTOS });
      }
      if (url.pathname === "/v1/changes" && request.method === "GET") {
        const since = Math.max(0, parseInt(url.searchParams.get("since") || "0", 10) || 0);
        const { results } = await env.DB.prepare(
          "SELECT kind, id, data, deleted, updated_at, device, seq FROM records WHERE seq > ? ORDER BY seq LIMIT ?"
        ).bind(since, PAGE).all();
        return json({
          records: results.map(shape),
          latest: results.length ? results[results.length - 1].seq : await latest(env),
          more: results.length === PAGE,
        });
      }
      if (url.pathname === "/v1/push" && request.method === "POST") {
        const body = await request.json();
        const device = String(body.device || "").slice(0, 64);
        const records = Array.isArray(body.records) ? body.records : [];
        if (records.length === 0) return json({ latest: await latest(env), accepted: 0 });
        if (records.length > MAX_PUSH) return json({ error: `At most ${MAX_PUSH} records per push.` }, 400);
        for (const r of records) {
          if (!KINDS.has(r.kind) || typeof r.id !== "string" || !r.id || r.id.length > 64) {
            return json({ error: "Bad record." }, 400);
          }
        }
        // Reserve a block of change numbers in one atomic statement.
        const reserved = await env.DB.prepare(
          "UPDATE meta SET value = value + ? WHERE key = 'seq' RETURNING value"
        ).bind(records.length).first();
        let seq = reserved.value - records.length;
        const statements = [];
        for (const r of records) {
          seq += 1;
          const deleted = r.deleted ? 1 : 0;
          const data = deleted ? null : JSON.stringify(r.data ?? null);
          const updated = Number(r.updatedAt) || Date.now();
          statements.push(env.DB.prepare(
            `INSERT INTO records (kind, id, data, deleted, updated_at, device, seq) VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (kind, id) DO UPDATE SET
               data = excluded.data, deleted = excluded.deleted, updated_at = excluded.updated_at,
               device = excluded.device, seq = excluded.seq
             WHERE excluded.updated_at >= records.updated_at`
          ).bind(r.kind, r.id, data, deleted, updated, device, seq));
          statements.push(env.DB.prepare(
            "INSERT INTO history (seq, kind, id, data, deleted, updated_at, device) VALUES (?, ?, ?, ?, ?, ?, ?)"
          ).bind(seq, r.kind, r.id, data, deleted, updated, device));
        }
        await env.DB.batch(statements);
        return json({ latest: seq, accepted: records.length });
      }
      if (url.pathname === "/v1/history" && request.method === "GET") {
        const { results } = await env.DB.prepare(
          "SELECT kind, id, data, deleted, updated_at, device, seq FROM history WHERE kind = ? AND id = ? ORDER BY seq DESC LIMIT 50"
        ).bind(url.searchParams.get("kind") || "", url.searchParams.get("id") || "").all();
        return json({ records: results.map(shape) });
      }
      return json({ error: "Not found." }, 404);
    } catch (error) {
      return json({ error: String(error && error.message || error) }, 500);
    }
  },
};

async function savePhoto(request, env, url) {
  if (!env.PHOTOS) return json({ error: "Photo storage isn't set up on the server yet." }, 501);
  const body = await request.arrayBuffer();
  const head = new Uint8Array(body.slice(0, 3));
  if (head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) return json({ error: "Not a JPEG." }, 400);
  if (body.byteLength > MAX_PHOTO) return json({ error: "Photo is over 5 MB." }, 413);
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", body))].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
  const name = `${Math.floor(Date.now() / 86400000)}-${hash}.jpg`;
  try {
    await env.PHOTOS.put(name, body, { expirationTtl: PHOTO_DAYS * 86400 });
  } catch (error) {
    // The free plan refuses instead of charging: 1,000 photos a day, 1 GB at a time.
    return json({ error: `Cloudflare's free limit was reached (${String(error && error.message || error).slice(0, 120)})` }, 507);
  }
  return json({ url: `${url.origin}/p/${name}`, days: PHOTO_DAYS });
}

async function photo(request, env, url) {
  const name = url.pathname.slice(3);
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
  if (!env.PHOTOS || !/^\d+-[0-9a-f]{32}\.jpg$/.test(name)) return new Response("Not found", { status: 404 });
  const body = await env.PHOTOS.get(name, { type: "arrayBuffer", cacheTtl: 3600 });
  if (!body) return new Response("Not found", { status: 404 });
  return new Response(request.method === "HEAD" ? null : body, {
    headers: { "Content-Type": "image/jpeg", "Content-Length": String(body.byteLength), "Cache-Control": "public, max-age=604800, immutable", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex" },
  });
}

async function latest(env) {
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'seq'").first();
  return row ? row.value : 0;
}

function shape(row) {
  return {
    kind: row.kind,
    id: row.id,
    data: row.data ? JSON.parse(row.data) : null,
    deleted: !!row.deleted,
    updatedAt: row.updated_at,
    device: row.device,
    seq: row.seq,
  };
}

function json(body, status = 200) {
  return cors(new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  }));
}

function cors(response) {
  response.headers.set("Access-Control-Allow-Origin", "*");
  response.headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
  response.headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  return response;
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
