import { test } from "node:test";
import assert from "node:assert/strict";
import { codeFor, cleanBook, importView, connect, receive, imported, KIND } from "../src/worker/import.js";

const KEY = "k".repeat(43);
const kv = () => {
  const m = new Map();
  return { m, get: async (k, type) => (m.has(k) ? (type === "json" ? JSON.parse(m.get(k)) : m.get(k)) : null), put: async (k, v) => void m.set(k, v) };
};
const book = (over = {}) => ({
  id: "22921276", title: "We Die Alone", author: "David Howarth", pages: 257, published: 1954,
  cover: "https://i.gr-assets.com/images/S/compressed.photo.goodreads.com/books/1408816275l/22921276.jpg",
  rating: 3, avgRating: 4.09, startedAt: "2026-08-28", readAt: "2026-09-07", addedAt: "2026-08-02",
  shelves: ["history"], review: "What a survival story.", reviewId: "8823456367", status: "read", ...over,
});
const post = (key, body, extra = {}) =>
  new Request("https://asha.example.com/reading/import", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...extra }, body: JSON.stringify(body) });

test("the code is a 43-character hash of the key, so it can be public", async () => {
  const code = await codeFor(KEY);
  assert.match(code, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(code, KEY);
  assert.equal(code, await codeFor(KEY));
});

test("connect says what the site is and whether the code has arrived", async () => {
  const env = { BOOKS: kv() };
  const code = await codeFor(KEY);
  const ask = (c) => connect(new Request(`https://asha.example.com/reading/connect?code=${c}`), env, code).then((r) => r.json());
  assert.deepEqual(await ask(code), { kind: KIND, version: 1, codeSet: true, paired: true, lastImport: null });
  assert.equal((await ask("nope")).paired, false);
  const none = await (await connect(new Request("https://asha.example.com/reading/connect?code=x"), env, null)).json();
  assert.equal(none.codeSet, false);
});

test("a shelf with the right key is cleaned, stored and served in the old sync's shape", async () => {
  const env = { BOOKS: kv() };
  const code = await codeFor(KEY);
  const res = await receive(post(KEY, { userId: "1", profileName: "Otis Chandler", books: [book(), book({ id: "36506375", title: "Antarctica", status: "currently-reading", readAt: null, rating: null }), book()] }), env, code);
  assert.equal(res.status, 200);
  const got = await res.json();
  assert.equal(got.books, 2); // the repeat is dropped
  assert.equal(res.headers.get("access-control-allow-origin"), "*");

  const view = await (await imported(env, "view")).json();
  assert.equal(view.counts.read, 1);
  assert.equal(view.counts.reading, 1);
  assert.deepEqual(view.counts.perYear, { 2026: 1 });
  assert.equal(view.profile.name, "Otis Chandler");
  assert.equal(view.read[0].cover, "/reading/covers/1408816275l/22921276.jpg");
  assert.equal(view.read[0].reviewUrl, "https://www.goodreads.com/review/show/8823456367");

  const books = await (await imported(env, "books")).json();
  assert.equal(books.books.length, 2);
  assert.equal(books.books[0].url, "https://www.goodreads.com/book/show/22921276");
});

test("a wrong key, no code, or junk is refused and stores nothing", async () => {
  const env = { BOOKS: kv() };
  const code = await codeFor(KEY);
  assert.equal((await receive(post("wrong", { books: [book()] }), env, code)).status, 401);
  assert.equal((await receive(post(KEY, { books: [book()] }), env, null)).status, 409);
  assert.equal((await receive(post(KEY, { nope: 1 }), env, code)).status, 400);
  const bad = new Request("https://asha.example.com/reading/import", { method: "POST", headers: { authorization: `Bearer ${KEY}` }, body: "{" });
  assert.equal((await receive(bad, env, code)).status, 400);
  assert.equal(env.BOOKS.m.size, 0);
});

test("the preflight is answered for the extension's origin", async () => {
  const res = await receive(new Request("https://asha.example.com/reading/import", { method: "OPTIONS" }), { BOOKS: kv() }, "x");
  assert.equal(res.status, 204);
  assert.match(res.headers.get("access-control-allow-headers"), /authorization/);
});

test("a book keeps only known fields with known types", () => {
  const b = cleanBook(book({ title: "  T  ", rating: 9, cover: "https://evil.example/x.jpg", readAt: "<script>", extra: "x", status: "read" }));
  assert.equal(b.title, "T");
  assert.equal(b.rating, null);
  assert.equal(b.cover, null);
  assert.equal(b.readAt, null);
  assert.equal("extra" in b, false);
  assert.equal(cleanBook(book({ id: "12; drop" })), null);
  assert.equal(cleanBook(book({ status: "to-read" })), null);
  assert.equal(cleanBook(book({ readDates: ["2020-01-01", "2021-02"] })).readDates.length, 2);
});

test("the view keeps the 200 newest read books", () => {
  const books = Array.from({ length: 250 }, (_, i) => cleanBook(book({ id: String(1000 + i), readAt: `20${String(i % 25).padStart(2, "0")}-01-01` })));
  const view = importView({ userId: "1", profileName: null, syncedAt: "2026-11-30T00:00:00Z", source: "shelf-sync", books });
  assert.equal(view.read.length, 200);
  assert.equal(view.counts.read, 250);
  assert.equal(view.read[0].readAt, "2024-01-01");
});

test("demo mode pairs and accepts any extension, and only when switched on", async () => {
  const env = { BOOKS: kv(), SHELF_SYNC_DEMO: "open" };
  const asked = await (await connect(new Request("https://demo.example.com/reading/connect?code=anything"), env, null)).json();
  assert.equal(asked.paired, true);
  assert.equal((await receive(post("any-key", { books: [book()] }), env, null)).status, 200);
  assert.equal((await receive(post("any-key", { books: [book()] }), { BOOKS: kv(), SHELF_SYNC_DEMO: "no" }, null)).status, 409);
});
