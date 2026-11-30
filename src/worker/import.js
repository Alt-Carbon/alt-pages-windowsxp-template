// Books sent by the Shelf Sync browser extension. Goodreads closed its RSS feeds in November 2026,
// so the owner's own browser now reads their shelves (signed in to Goodreads) and sends them here.
//
// GET     /reading/connect?code=<code>   is this a site that takes shelves, and is <code> the one set
// OPTIONS /reading/import                CORS preflight (the extension calls from its own origin)
// POST    /reading/import                the whole shelf; Authorization: Bearer <key>
//
// Pairing: the extension makes a random key and keeps it. What the owner pastes into the editor
// (Reading → "Shelf Sync code", built into /reading/config.json) is the SHA-256 of that key, so the
// code can be public; only the extension can send. One shelf replaces the last one whole.
//
// Demo mode (SHELF_SYNC_DEMO = "open" in a site's vars): any extension is paired and may send.
// Only for a demo site that store reviewers and new users can try the extension against.
//
// KV keys:  import:books   every book, as /reading/books.json serves it
//           import:view    the slice /reading/view.json serves, same shape as the old sync's view

import { slim, newest } from "./store.js";

export const KIND = "alt-pages-reading";
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_BOOKS = 10000;
const MAX_REVIEW = 20000;
const VIEW_BOOKS = 200;

export const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type",
  "access-control-max-age": "86400",
};

const json = (body, status = 200, cache = "no-store") =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": cache, ...CORS } });

const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// The code the owner pastes is this, for the key only the extension holds.
export async function codeFor(key) {
  return b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
}

const same = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};

// ---------- what a book may hold ----------
const str = (v, max = 1000) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const int = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const day = (v) => (typeof v === "string" && /^\d{4}(-\d{2}(-\d{2})?)?$/.test(v) ? v : null);
const COVER = /^https:\/\/(i|images|m)\.(gr-assets|media-amazon)\.com\//;
const STATUS = new Set(["read", "currently-reading"]);

// One book from the extension, reduced to known fields with known types. Null if unusable.
export function cleanBook(b) {
  if (!b || typeof b !== "object") return null;
  const id = typeof b.id === "string" && /^\d{1,12}$/.test(b.id) ? b.id : null;
  const title = str(b.title, 500);
  if (!id || !title || !STATUS.has(b.status)) return null;
  const reviewId = typeof b.reviewId === "string" && /^\d{1,14}$/.test(b.reviewId) ? b.reviewId : null;
  const rating = int(b.rating);
  const reads = Array.isArray(b.readDates) ? b.readDates.map(day).filter(Boolean).slice(0, 50) : [];
  return {
    id,
    title,
    author: str(b.author, 300) || "",
    isbn: str(b.isbn, 20),
    isbn13: str(b.isbn13, 20),
    pages: int(b.pages),
    published: int(b.published),
    cover: typeof b.cover === "string" && COVER.test(b.cover) ? b.cover.slice(0, 500) : null,
    rating: rating && rating <= 5 ? rating : null,
    avgRating: typeof b.avgRating === "number" && b.avgRating >= 0 && b.avgRating <= 5 ? b.avgRating : null,
    startedAt: day(b.startedAt),
    readAt: day(b.readAt),
    ...(reads.length > 1 ? { readDates: reads } : {}),
    addedAt: day(b.addedAt),
    shelves: Array.isArray(b.shelves) ? b.shelves.map((s) => str(s, 100)).filter(Boolean).slice(0, 50) : [],
    review: str(b.review, MAX_REVIEW),
    reviewUrl: reviewId ? `https://www.goodreads.com/review/show/${reviewId}` : null,
    url: `https://www.goodreads.com/book/show/${id}`,
    status: b.status,
  };
}

// The page's slice, in the shape the old feed sync wrote (store.js buildView), so every shelf
// style reads it unchanged.
export function importView(doc) {
  const reading = doc.books.filter((b) => b.status === "currently-reading");
  const read = doc.books.filter((b) => b.status === "read");
  const perYear = {};
  for (const b of read) {
    const y = b.readAt ? b.readAt.slice(0, 4) : "undated";
    perYear[y] = (perYear[y] || 0) + 1;
  }
  return {
    userId: doc.userId,
    profile: { name: doc.profileName, image: null, url: doc.userId ? `https://www.goodreads.com/user/show/${doc.userId}` : null },
    syncedAt: doc.syncedAt,
    source: doc.source,
    lastRun: { ok: true, trigger: "extension", at: doc.syncedAt },
    counts: { reading: reading.length, read: read.length, perYear },
    reading: [...reading].sort(newest).map(slim),
    read: [...read].sort(newest).slice(0, VIEW_BOOKS).map(slim),
  };
}

export const demo = (env) => env.SHELF_SYNC_DEMO === "open";

// GET /reading/connect: lets the extension check the address and, while the owner publishes the
// code, whether it has arrived. Says nothing that is not already in /reading/config.json.
export async function connect(request, env, code) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const asked = new URL(request.url).searchParams.get("code") || "";
  const imported = await env.BOOKS.get("import:view", "json").catch(() => null);
  if (demo(env)) return json({ kind: KIND, version: 1, codeSet: true, paired: !!asked, demo: true, lastImport: imported?.syncedAt ?? null });
  return json({ kind: KIND, version: 1, codeSet: !!code, paired: !!code && same(asked, code), lastImport: imported?.syncedAt ?? null });
}

// POST /reading/import
export async function receive(request, env, code) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const open = demo(env);
  if (!code && !open) return json({ error: "This site has no Shelf Sync code yet. Paste the extension's code in the editor, on the Reading page, and publish." }, 409);
  const key = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!key || (!open && !same(await codeFor(key), code))) return json({ error: "This site's Shelf Sync code doesn't match this extension. Paste the code the extension shows into the editor again and publish." }, 401);
  if (Number(request.headers.get("content-length") || 0) > MAX_BYTES) return json({ error: "Too large" }, 413);

  let body;
  try {
    const text = await request.text();
    if (text.length > MAX_BYTES) return json({ error: "Too large" }, 413);
    body = JSON.parse(text);
  } catch {
    return json({ error: "Not JSON" }, 400);
  }
  if (!body || !Array.isArray(body.books)) return json({ error: "Expected { books: [...] }" }, 400);
  if (body.books.length > MAX_BOOKS) return json({ error: `At most ${MAX_BOOKS} books` }, 413);

  const seen = new Set();
  const books = body.books.map(cleanBook).filter((b) => b && !seen.has(b.id) && seen.add(b.id));
  const doc = {
    version: 1,
    source: "shelf-sync",
    userId: typeof body.userId === "string" && /^\d{1,12}$/.test(body.userId) ? body.userId : null,
    profileName: str(body.profileName, 200),
    syncedAt: new Date().toISOString(),
    books,
  };
  const view = importView(doc);
  await Promise.all([env.BOOKS.put("import:books", JSON.stringify(doc)), env.BOOKS.put("import:view", JSON.stringify(view))]);
  return json({ ok: true, books: books.length, dropped: body.books.length - books.length, syncedAt: doc.syncedAt });
}

// The stored shelf, if the extension has sent one. These take the place of the old sync's files.
export async function imported(env, which) {
  const text = await env.BOOKS.get(which === "books" ? "import:books" : "import:view").catch(() => null);
  return text ? new Response(text, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300", ...CORS } }) : null;
}
