// Calendar reminders in the universal iCalendar format (RFC 5545, ".ics"), plus links for
// Google Calendar and for Android's own "add event" screen. Shared by the patient page (browser)
// and the server (which serves the .ics file so iPhones offer "Add All").
//
// Times are "floating" local times (no time zone): 8:00 means 8:00 wherever the phone is, which is
// what a medicine reminder should do. The caller passes the patient's current local clock as `now`
// = { y, mo, d, h, mi }, so the same code gives the same answer on the phone and on the server.

// Usual dose times (24 h). Before-food doses are reminded 30 minutes earlier.
export const CLOCK = { morning: [8, 0], afternoon: [14, 0], evening: [18, 0], night: [21, 0], bedtime: [22, 0] };
export const TIME_LABEL = {
  hi: { morning: "सुबह", afternoon: "दोपहर", evening: "शाम", night: "रात", bedtime: "सोते समय" },
  en: { morning: "Morning", afternoon: "Afternoon", evening: "Evening", night: "Night", bedtime: "Bedtime" },
};

const pad = (n) => String(n).padStart(2, "0");

// Wall-clock arithmetic in UTC fields, so no machine time zone gets involved.
const toMs = (w) => Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi);
const fromMs = (ms) => { const d = new Date(ms); return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() }; };
export const wallStamp = (w) => `${w.y}${pad(w.mo)}${pad(w.d)}T${pad(w.h)}${pad(w.mi)}00`;
export const clockText = (w) => `${w.h % 12 || 12}:${pad(w.mi)} ${w.h < 12 ? "AM" : "PM"}`;

/** The patient's local clock from a Date (browser) as { y, mo, d, h, mi }. */
export const localNow = (date = new Date()) => ({ y: date.getFullYear(), mo: date.getMonth() + 1, d: date.getDate(), h: date.getHours(), mi: date.getMinutes() });

/** First reminder for this dose time: today if it is still ahead, otherwise tomorrow. */
export function firstStart(slot, food, now) {
  const [h, m] = CLOCK[slot];
  let ms = Date.UTC(now.y, now.mo - 1, now.d, h, m) - (food === "before_food" ? 30 * 60_000 : 0);
  if (ms < toMs(now)) ms += 24 * 3600_000;
  return fromMs(ms);
}

/** One reminder per medicine per dose time. "Only when needed" medicines get none. */
export function reminderEvents(schedule, lang, now) {
  const out = [];
  schedule.forEach((item, index) => {
    if (item.sos) return;
    for (const slot of item.t || []) {
      const start = firstStart(slot, item.f, now);
      const end = fromMs(toMs(start) + 15 * 60_000);
      const name = lang === "hi" ? item.h || item.n : item.n;
      const how = lang === "hi" ? item.dh : item.de;
      out.push({
        index, slot, start, end,
        title: `💊 ${name}`,
        details: [how, lang === "hi" ? "डॉक्टर द्वारा जांची गई पर्ची (बोलती पर्ची)" : "From your doctor-checked prescription (Bolti Parchi)"].filter(Boolean).join("\n"),
        rrule: `FREQ=DAILY${item.d ? `;COUNT=${item.d}` : ""}`,
      });
    }
  });
  return out;
}

// ---- iCalendar (.ics) ----
const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const enc = new TextEncoder();
/**
 * Splits text into units that must never be separated by a fold: whole letters (a Hindi consonant
 * stays with its vowel sign) and escape pairs like "\n" or "\,". Strictly the standard allows folding
 * anywhere, but some older calendar apps mis-read a fold inside these.
 */
function units(text) {
  const graphemes = typeof Intl !== "undefined" && Intl.Segmenter
    ? Array.from(new Intl.Segmenter("hi", { granularity: "grapheme" }).segment(text), (s) => s.segment)
    : Array.from(text);
  const out = [];
  for (let i = 0; i < graphemes.length; i++) {
    if (graphemes[i] === "\\" && i + 1 < graphemes.length) out.push(graphemes[i] + graphemes[++i]);
    else out.push(graphemes[i]);
  }
  return out;
}

/** Lines longer than 75 bytes are folded (RFC 5545 §3.1), only between whole letters. */
function fold(line) {
  if (enc.encode(line).length <= 75) return line;
  const parts = [];
  let cur = "";
  for (const u of units(line)) {
    const limit = parts.length ? 74 : 75; // continuation lines start with a space
    if (cur && enc.encode(cur + u).length > limit) { parts.push(cur); cur = u; } else cur += u;
  }
  parts.push(cur);
  return parts.join("\r\n ");
}

/**
 * The full calendar file. `uidBase` should be the same for the same patient link, so adding the
 * file again updates the reminders instead of duplicating them.
 */
export function buildIcs(schedule, lang, now, { uidBase = "bolti-parchi", stampedAt = new Date() } = {}) {
  const dtstamp = stampedAt.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Bolti Parchi//Medicine reminders 2//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${esc(lang === "hi" ? "दवा के रिमाइंडर" : "Medicine reminders")}`,
  ];
  for (const ev of reminderEvents(schedule, lang, now)) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${uidBase}-${ev.index}-${ev.slot}@bolti-parchi`,
      `DTSTAMP:${dtstamp}`,
      `DTSTART:${wallStamp(ev.start)}`,
      `DTEND:${wallStamp(ev.end)}`,
      `RRULE:${ev.rrule}`,
      `SUMMARY:${esc(ev.title)}`,
      `DESCRIPTION:${esc(ev.details)}`,
      "CATEGORIES:Medicine",
      "TRANSP:TRANSPARENT",
      "STATUS:CONFIRMED",
      "SEQUENCE:0",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${esc(ev.title)}`,
      "TRIGGER:-PT0M",
      "END:VALARM",
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

// ---- links ----
/** Google Calendar's "add event" page with this reminder filled in. */
export function googleLink(ev, timeZone) {
  const p = new URLSearchParams({
    action: "TEMPLATE",
    text: ev.title,
    dates: `${wallStamp(ev.start)}/${wallStamp(ev.end)}`,
    details: ev.details,
    recur: `RRULE:${ev.rrule}`,
    ...(timeZone ? { ctz: timeZone } : {}),
  });
  return `https://calendar.google.com/calendar/render?${p}`;
}

/**
 * Android: opens the phone's own "add event" screen in whichever calendar app it uses (Google,
 * Samsung, others), with the reminder filled in and repeating. If no app can take it, Chrome opens
 * `fallbackUrl` instead. `beginMs` is the event start in real epoch milliseconds on the phone.
 */
export function androidIntent(ev, beginMs, fallbackUrl) {
  const e = encodeURIComponent;
  return "intent:#Intent;action=android.intent.action.INSERT;type=vnd.android.cursor.item/event"
    + `;S.title=${e(ev.title)}`
    + `;S.description=${e(ev.details)}`
    + `;l.beginTime=${beginMs}`
    + `;l.endTime=${beginMs + 15 * 60_000}`
    + `;S.rrule=${e(ev.rrule)}`
    + `;B.allDay=false`
    + `;S.browser_fallback_url=${e(fallbackUrl)}`
    + ";end";
}
