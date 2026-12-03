// Tests for calendar reminders: the universal iCalendar (.ics, RFC 5545) file, the Android
// "add event" link, and the /api/calendar endpoint. Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.VERCEL = "1";
process.env.APP_PASSWORD = "correct-horse-battery-42";
process.env.LINK_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.GEMINI_API_KEY = "";

const { buildIcs, reminderEvents, firstStart, androidIntent, googleLink } = await import("../public/ics.js");
const { handler } = await import("../lib/app.js");

const SCHEDULE = [
  { n: "Pan 40 mg tablet", h: "पैन्टॉप 40 मिलीग्राम गोली", de: "1 tablet, before food", dh: "1 गोली, खाना खाने से पहले", t: ["morning"], d: 5, f: "before_food", sos: false },
  { n: "Augmentin 625 mg tablet", h: "ऑग्मेन्टिन 625 मिलीग्राम गोली", de: "1 tablet, after food", dh: "1 गोली, खाना खाने के बाद", t: ["morning", "night"], d: 5, f: "after_food", sos: false },
  { n: "Dolo 650 mg tablet", h: "डोलो", de: "1 tablet", dh: "1 गोली", t: [], d: 0, f: "", sos: true },
  { n: "Syrup; with, commas", h: "सिरप", de: "10 ml", dh: "10 मिलीलीटर", t: ["bedtime"], d: 0, f: "", sos: false },
];
const NOW = { y: 2026, mo: 12, d: 4, h: 9, mi: 15 }; // 9:15 am: morning doses already passed today

/** A strict reader for what we produce: unfolds lines, checks nesting and line rules. */
function parseIcs(text) {
  assert.ok(!/[^\r]\n/.test(text) && !/\r[^\n]/.test(text), "every line ends with CRLF");
  const physical = text.split("\r\n");
  assert.equal(physical.at(-1), "", "file ends with CRLF");
  for (const line of physical) assert.ok(new TextEncoder().encode(line).length <= 75, `line over 75 bytes: ${line}`);
  const lines = text.replace(/\r\n[ \t]/g, "").split("\r\n").filter(Boolean);
  const stack = [];
  const events = [];
  let cur = null;
  for (const line of lines) {
    const [, name, value] = /^([A-Z-]+(?:;[^:]*)?):(.*)$/.exec(line) || [];
    assert.ok(name, `malformed line: ${line}`);
    if (name === "BEGIN") { stack.push(value); if (value === "VEVENT") cur = { alarms: 0 }; if (value === "VALARM") cur.alarms++; continue; }
    if (name === "END") { assert.equal(stack.pop(), value, "BEGIN/END nesting"); if (value === "VEVENT") events.push(cur); continue; }
    if (stack.at(-1) === "VEVENT") cur[name] = value;
  }
  assert.equal(stack.length, 0, "everything closed");
  return { lines, events };
}

test("the .ics file follows the iCalendar standard (RFC 5545)", () => {
  const ics = buildIcs(SCHEDULE, "hi", NOW, { uidBase: "abc123", stampedAt: new Date("2026-12-04T03:45:00Z") });
  const { lines, events } = parseIcs(ics);
  assert.equal(lines[0], "BEGIN:VCALENDAR");
  for (const p of ["VERSION:2.0", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"]) assert.ok(lines.includes(p), p);
  assert.ok(lines.some((l) => l.startsWith("PRODID:")));
  assert.equal(events.length, 4, "one event per dose time; the SOS medicine has none");
  for (const ev of events) {
    for (const p of ["UID", "DTSTAMP", "DTSTART", "DTEND", "RRULE", "SUMMARY"]) assert.ok(ev[p], `${p} present`);
    assert.match(ev.DTSTAMP, /^\d{8}T\d{6}Z$/, "DTSTAMP is UTC");
    assert.match(ev.DTSTART, /^\d{8}T\d{6}$/, "DTSTART is a floating local time");
    assert.equal(ev.alarms, 1, "each reminder has an alarm");
  }
  assert.equal(new Set(events.map((e) => e.UID)).size, 4, "UIDs are unique");
});

test("Hindi text and special characters survive folding and escaping", () => {
  const ics = buildIcs(SCHEDULE, "hi", NOW);
  const unfolded = ics.replace(/\r\n[ \t]/g, "");
  assert.ok(unfolded.includes("SUMMARY:💊 ऑग्मेन्टिन 625 मिलीग्राम गोली"), "Devanagari intact after unfolding");
  // Folds never split a letter from its vowel sign, or an escape like "\n" / "\,".
  const physical = ics.split("\r\n");
  for (let i = 0; i < physical.length - 1; i++) {
    if (!physical[i + 1].startsWith(" ")) continue;
    assert.ok(!/(^|[^\\])(\\\\)*\\$/.test(physical[i]), `fold splits an escape: ${physical[i]}`);
    assert.ok(!/^\s\p{M}/u.test(physical[i + 1]), `fold splits a letter from its vowel sign: ${physical[i + 1]}`);
  }
  const en = buildIcs(SCHEDULE, "en", NOW).replace(/\r\n[ \t]/g, "");
  assert.ok(en.includes("SUMMARY:💊 Syrup\\; with\\, commas"), "semicolons and commas escaped");
  assert.ok(en.includes("\\nFrom your doctor-checked prescription"), "line breaks escaped as \\n");
});

test("times: before-food 30 min earlier, past times start tomorrow, days count", () => {
  assert.deepEqual(firstStart("morning", "before_food", NOW), { y: 2026, mo: 12, d: 5, h: 7, mi: 30 }, "7:30 tomorrow (9:15 has passed)");
  assert.deepEqual(firstStart("night", "after_food", NOW), { y: 2026, mo: 12, d: 4, h: 21, mi: 0 }, "9 pm today");
  assert.deepEqual(firstStart("night", "", { y: 2026, mo: 12, d: 31, h: 23, mi: 0 }), { y: 2027, mo: 1, d: 1, h: 21, mi: 0 }, "rolls over the new year");
  const evs = reminderEvents(SCHEDULE, "en", NOW);
  assert.equal(evs.find((e) => e.index === 0).rrule, "FREQ=DAILY;COUNT=5");
  assert.equal(evs.find((e) => e.index === 3).rrule, "FREQ=DAILY", "ongoing medicine repeats without an end");
});

test("adding the same file twice updates instead of duplicating (stable UIDs)", () => {
  const a = buildIcs(SCHEDULE, "en", NOW, { uidBase: "link1" }).match(/UID:[^\r]+/g);
  const b = buildIcs(SCHEDULE, "en", { ...NOW, h: 10 }, { uidBase: "link1" }).match(/UID:[^\r]+/g);
  assert.deepEqual(a, b);
});

test("Android link opens the phone's own add-event screen, with a web fallback", () => {
  const ev = reminderEvents(SCHEDULE, "en", NOW)[0];
  const web = googleLink(ev, "Asia/Kolkata");
  const link = androidIntent(ev, 1796434200000, web);
  assert.ok(link.startsWith("intent:#Intent;action=android.intent.action.INSERT;type=vnd.android.cursor.item/event;"));
  assert.ok(link.endsWith(";end"));
  assert.ok(link.includes(";l.beginTime=1796434200000;") && link.includes(";l.endTime=1796435100000;"));
  assert.ok(link.includes(";S.rrule=FREQ%3DDAILY%3BCOUNT%3D5;"), "repeat rule encoded");
  assert.ok(link.includes(`;S.browser_fallback_url=${encodeURIComponent(web)};`));
  // No raw separators inside values (they would break Chrome's parsing).
  for (const part of link.slice("intent:#Intent;".length, -";end".length).split(";")) assert.match(part, /^[A-Za-z._]+=[^;]*$/, part);
  assert.match(web, /^https:\/\/calendar\.google\.com\/calendar\/render\?action=TEMPLATE/);
});

// ---------- the server endpoint ----------
function call(route, body, headers = {}) {
  return new Promise((resolve) => {
    const req = { method: "POST", url: `/api/index?route=${route}`, headers: { "x-real-ip": "198.51.100.20", ...headers }, body, socket: {} };
    const res = { writeHead(s, h) { this.status = s; this.headers = h; }, end(b) { resolve({ status: this.status, headers: this.headers, body: String(b) }); } };
    handler(req, res);
  });
}
async function approvedToken() {
  const login = await call("login", { password: process.env.APP_PASSWORD }, { "content-type": "application/json" });
  const session = JSON.parse(login.body).session;
  const a = await call("approve", { en: "Take 1 tablet.", hi: "1 गोली लें।", approved: true, schedule: SCHEDULE }, { "content-type": "application/json", authorization: `Bearer ${session}` });
  return JSON.parse(a.body).token;
}
const FORM = { "content-type": "application/x-www-form-urlencoded" };

test("/api/calendar serves a real calendar file for a signed link", async () => {
  const token = await approvedToken();
  const r = await call("calendar", { token, lang: "hi", now: "2026-12-04T09:15" }, FORM);
  assert.equal(r.status, 200);
  assert.equal(r.headers["Content-Type"], "text/calendar; charset=utf-8");
  assert.match(r.headers["Content-Disposition"], /^inline; filename="dawa-reminder\.ics"$/);
  assert.equal(r.headers["X-Content-Type-Options"], "nosniff");
  assert.equal(parseIcs(r.body).events.length, 4);
});

test("/api/calendar refuses tampered links, bad input and JSON", async () => {
  const token = await approvedToken();
  const [d, s] = token.split(".");
  assert.equal((await call("calendar", { token: `${d.slice(0, -2)}AA.${s}`, lang: "en", now: "2026-12-04T09:15" }, FORM)).status, 400);
  assert.equal((await call("calendar", { token, lang: "en", now: "tomorrow" }, FORM)).status, 400);
  assert.equal((await call("calendar", { token, lang: "en", now: "2026-13-40T25:99" }, FORM)).status, 400);
  assert.equal((await call("calendar", { token, lang: "en", now: "2026-12-04T09:15" }, { "content-type": "application/json" })).status, 400);
});
