// Short patient links that the server cannot read.
//
// A full patient link carries the signed prescription inside it, which makes it long. A short link
// is  /p/<id>#<key>:
//   - <id> (8 characters) looks up an encrypted copy of the full link in a small database (Redis).
//   - <key> (16 characters) is the decryption key. It sits after "#", which browsers never send to
//     servers, so the server and the database only ever hold ciphertext they cannot decrypt.
// The patient's phone fetches the ciphertext by <id>, decrypts it with <key> (Web Crypto), and then
// continues exactly as with a full link. Entries expire automatically when the link does.
import crypto from "node:crypto";

const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "";
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
const PREFIX = "bp:link:";

export const shortAvailable = () => Boolean(URL_ && TOKEN) && process.env.SHORT_LINKS !== "off";
export const SHORT_ID = /^[A-Za-z0-9]{8}$/;
export const SHORT_KEY = /^[A-Za-z0-9_-]{16}$/;

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"; // no look-alikes (0/O, 1/l/I)
function randomId(length = 8) {
  let out = "";
  while (out.length < length) {
    for (const b of crypto.randomBytes(length * 2)) {
      if (b < 256 - (256 % ALPHABET.length)) out += ALPHABET[b % ALPHABET.length]; // no modulo bias
      if (out.length === length) break;
    }
  }
  return out;
}

/** AES-256-GCM key from the short key. The id is mixed in, so a key only works for its own link. */
export function deriveKey(keyB64url, id) {
  return Buffer.from(crypto.hkdfSync("sha256", Buffer.from(keyB64url, "base64url"), Buffer.from("bolti-parchi short link v1"), Buffer.from(id), 32));
}

export function encrypt(plaintext, keyB64url, id) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", deriveKey(keyB64url, id), iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return `${iv.toString("base64url")}.${ct.toString("base64url")}`;
}

/** Same as the patient page does in the browser; used by tests. */
export function decrypt(stored, keyB64url, id) {
  const [ivB, ctB] = stored.split(".");
  const ct = Buffer.from(ctB, "base64url");
  const decipher = crypto.createDecipheriv("aes-256-gcm", deriveKey(keyB64url, id), Buffer.from(ivB, "base64url"));
  decipher.setAuthTag(ct.subarray(ct.length - 16));
  return Buffer.concat([decipher.update(ct.subarray(0, ct.length - 16)), decipher.final()]).toString("utf8");
}

async function redis(command) {
  const res = await fetch(URL_, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`link store error ${res.status}`);
  const out = await res.json();
  if (out.error) throw new Error("link store error");
  return out.result;
}

/** Stores an encrypted copy of the full link token. Returns { id, key } for the short link. */
export async function createShort(token, expiresAtSec) {
  const ttl = Math.max(60, Math.floor(expiresAtSec - Date.now() / 1000));
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = randomId(8);
    const key = crypto.randomBytes(12).toString("base64url"); // 96-bit key, 16 characters
    const ok = await redis(["SET", PREFIX + id, encrypt(token, key, id), "EX", String(ttl), "NX"]);
    if (ok === "OK") return { id, key };
  }
  throw new Error("Could not create a short link.");
}

/** The encrypted copy for a short id, or null if it has expired or never existed. */
export async function getShort(id) {
  if (!SHORT_ID.test(id)) return null;
  const v = await redis(["GET", PREFIX + id]);
  return typeof v === "string" ? v : null;
}
