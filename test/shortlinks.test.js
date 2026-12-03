// Tests for short patient links (lib/shortlinks.js), using an in-memory stand-in for the Redis store.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.VERCEL = "1";
process.env.APP_PASSWORD = "correct-horse-battery-42";
process.env.LINK_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.GEMINI_API_KEY = "";
process.env.KV_REST_API_URL = "https://fake-store.test";
process.env.KV_REST_API_TOKEN = "fake-token";

// Fake Redis REST endpoint: SET (with EX and NX) and GET.
const store = new Map();
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  if (String(url) !== "https://fake-store.test") return realFetch(url, opts);
  assert.equal(opts.headers.Authorization, "Bearer fake-token");
  const [cmd, key, value, , ttl, nx] = JSON.parse(opts.body);
  let result = null;
  if (cmd === "SET") {
    if (nx === "NX" && store.has(key)) result = null;
    else { store.set(key, { value, ttl: Number(ttl) }); result = "OK"; }
  } else if (cmd === "GET") result = store.get(key)?.value ?? null;
  return new Response(JSON.stringify({ result }), { status: 200, headers: { "content-type": "application/json" } });
};

const { encrypt, decrypt, createShort, getShort, SHORT_ID, SHORT_KEY } = await import("../lib/shortlinks.js");
const { handler } = await import("../lib/app.js");

function call(route, body, { method = "POST", headers = {}, query = "" } = {}) {
  return new Promise((resolve) => {
    const req = { method, url: `/api/index?route=${route}${query}`, headers: { "x-real-ip": "198.51.100.9", "content-type": "application/json", ...headers }, body, socket: {} };
    const res = { writeHead(s) { this.status = s; }, end(b) { let json = null; try { json = JSON.parse(String(b)); } catch {} resolve({ status: this.status, json }); } };
    handler(req, res);
  });
}

test("encryption round-trips, and the wrong key or id fails", () => {
  const box = encrypt("secret token", "AAAAAAAAAAAAAAAA", "abcdEFGH");
  assert.equal(decrypt(box, "AAAAAAAAAAAAAAAA", "abcdEFGH"), "secret token");
  assert.throws(() => decrypt(box, "BBBBBBBBBBBBBBBB", "abcdEFGH"), "wrong key");
  assert.throws(() => decrypt(box, "AAAAAAAAAAAAAAAA", "abcdEFGX"), "key is bound to its own id");
});

test("the store only ever holds ciphertext, with an expiry", async () => {
  const token = "the-full-signed-patient-token-with-the-prescription";
  const { id, key } = await createShort(token, Date.now() / 1000 + 3600);
  assert.match(id, SHORT_ID);
  assert.match(key, SHORT_KEY);
  const saved = store.get(`bp:link:${id}`);
  assert.ok(!saved.value.includes(token), "plaintext never stored");
  assert.ok(!saved.value.includes(key), "key never stored");
  assert.ok(saved.ttl > 3500 && saved.ttl <= 3600, "expires with the link");
  assert.equal(decrypt(await getShort(id), key, id), token);
  assert.equal(await getShort("../etc/x"), null);
});

test("the browser's Web Crypto decrypts what the server encrypted (same steps as listen.js)", async () => {
  const { id, key } = await createShort("hello from the server", Date.now() / 1000 + 600);
  const [ivB, ctB] = (await getShort(id)).split(".");
  const b64 = (s) => Uint8Array.from(Buffer.from(s, "base64url"));
  const subtle = globalThis.crypto.subtle;
  const ikm = await subtle.importKey("raw", b64(key), "HKDF", false, ["deriveKey"]);
  const k = await subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("bolti-parchi short link v1"), info: new TextEncoder().encode(id) }, ikm, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const plain = await subtle.decrypt({ name: "AES-GCM", iv: b64(ivB) }, k, b64(ctB));
  assert.equal(new TextDecoder().decode(plain), "hello from the server");
});

test("approval returns a short link that opens to the same prescription", async () => {
  const login = await call("login", { password: process.env.APP_PASSWORD });
  const auth = { authorization: `Bearer ${login.json.session}` };
  const a = await call("approve", { en: "Take 1 tablet.", hi: "1 गोली लें।", approved: true }, { headers: auth });
  assert.equal(a.status, 200);
  assert.match(a.json.short.id, SHORT_ID);
  const s = await call("short", undefined, { method: "GET", query: `&id=${a.json.short.id}` });
  assert.equal(s.status, 200);
  const token = decrypt(s.json.data, a.json.short.key, a.json.short.id);
  assert.equal(token, a.json.token);
  const o = await call("open", { token });
  assert.equal(o.json.hi, "1 गोली लें।");
});

test("unknown or malformed short ids are refused", async () => {
  assert.equal((await call("short", undefined, { method: "GET", query: "&id=ZZZZZZZZ" })).status, 404);
  assert.equal((await call("short", undefined, { method: "GET", query: "&id=abc" })).status, 404);
  assert.equal((await call("short", undefined, { method: "GET", query: "&id=%2e%2e%2fetc12" })).status, 404);
});
