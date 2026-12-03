// Medicine reminders for the patient: Google Calendar buttons (one per dose time) and one .ics file
// with every reminder, for any calendar app. Nothing is sent anywhere unless the patient taps a
// Google Calendar button, which opens Google Calendar with that one reminder filled in.

// Usual dose times (24 h). Before-food doses are reminded 30 minutes earlier.
const CLOCK = { morning: [8, 0], afternoon: [14, 0], evening: [18, 0], night: [21, 0], bedtime: [22, 0] };
const TIME_LABEL = {
  hi: { morning: "सुबह", afternoon: "दोपहर", evening: "शाम", night: "रात", bedtime: "सोते समय" },
  en: { morning: "Morning", afternoon: "Afternoon", evening: "Evening", night: "Night", bedtime: "Bedtime" },
};
export const REMINDER_TEXT = {
  hi: {
    title: "दवा का रिमाइंडर लगाएं",
    sub: "हर बटन दबाने पर Google Calendar खुलेगा। वहां “Save” दबाएं, फिर दवा के समय फ़ोन आपको याद दिलाएगा।",
    sos: "सिर्फ़ ज़रूरत पड़ने पर लेनी है, इसलिए रिमाइंडर नहीं।",
    all: "सारे रिमाइंडर एक साथ (कैलेंडर फ़ाइल)",
    allHint: "किसी भी कैलेंडर ऐप में खोलें। हर दवा के समय पर अलार्म बजेगा।",
    days: (d) => (d ? `${d} दिन तक, रोज़` : "रोज़, जब तक डॉक्टर बंद न कहें"),
    privacy: "Google Calendar में जोड़ने पर दवा का नाम आपके Google खाते में सेव होगा।",
    none: "इस पर्ची में रिमाइंडर के लिए कोई समय नहीं है।",
    add: "जोड़ें",
  },
  en: {
    title: "Set medicine reminders",
    sub: "Each button opens Google Calendar. Tap “Save” there, and your phone will remind you when it's time.",
    sos: "Take only when needed, so no reminder.",
    all: "All reminders at once (calendar file)",
    allHint: "Opens in any calendar app. An alarm rings at each dose time.",
    days: (d) => (d ? `daily for ${d} day${d > 1 ? "s" : ""}` : "daily, until your doctor says stop"),
    privacy: "Adding to Google Calendar saves the medicine name in your Google account.",
    none: "This prescription has no dose times to remind you about.",
    add: "add",
  },
};

const pad = (n) => String(n).padStart(2, "0");
const stamp = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;

/** First reminder time for this slot: today if it's still ahead, otherwise tomorrow. */
function firstTime(slot, food) {
  const [h, m] = CLOCK[slot];
  const d = new Date();
  d.setHours(h, m - (food === "before_food" ? 30 : 0), 0, 0);
  if (d.getTime() < Date.now()) d.setDate(d.getDate() + 1);
  return d;
}
const clockText = (d) => `${d.getHours() % 12 || 12}:${pad(d.getMinutes())} ${d.getHours() < 12 ? "AM" : "PM"}`;

function eventFor(item, slot, lang) {
  const start = firstTime(slot, item.f);
  const end = new Date(start.getTime() + 15 * 60_000);
  const name = lang === "hi" ? item.h || item.n : item.n;
  const how = lang === "hi" ? item.dh : item.de;
  return {
    start, end,
    title: `💊 ${name}`,
    details: [how, lang === "hi" ? "डॉक्टर द्वारा जांची गई पर्ची (बोलती पर्ची)" : "From your doctor-checked prescription (Bolti Parchi)"].filter(Boolean).join("\n"),
    rrule: `RRULE:FREQ=DAILY${item.d ? `;COUNT=${item.d}` : ""}`,
  };
}

function googleLink(ev) {
  const p = new URLSearchParams({
    action: "TEMPLATE",
    text: ev.title,
    dates: `${stamp(ev.start)}/${stamp(ev.end)}`,
    details: ev.details,
    recur: ev.rrule,
    ctz: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata",
  });
  return `https://calendar.google.com/calendar/render?${p}`;
}

const icsText = (s) => String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
/** Long lines must be folded at 75 bytes in .ics files. */
function fold(line) {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out = [];
  let cur = "";
  for (const ch of line) {
    if (new TextEncoder().encode(cur + ch).length > (out.length ? 74 : 75)) { out.push(cur); cur = ch; } else cur += ch;
  }
  out.push(cur);
  return out.join("\r\n ");
}

export function buildIcs(schedule, lang) {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Bolti Parchi//Medicine reminders//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
  const now = new Date();
  schedule.forEach((item, i) => {
    for (const slot of item.t) {
      const ev = eventFor(item, slot, lang);
      lines.push(
        "BEGIN:VEVENT",
        `UID:${crypto.randomUUID()}@bolti-parchi`,
        `DTSTAMP:${now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`,
        `DTSTART:${stamp(ev.start)}`,
        `DTEND:${stamp(ev.end)}`,
        ev.rrule,
        `SUMMARY:${icsText(ev.title)}`,
        `DESCRIPTION:${icsText(ev.details)}`,
        "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsText(ev.title)}`, "TRIGGER:PT0M", "END:VALARM",
        "END:VEVENT",
      );
    }
  });
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

/** Draws the reminders section into `box` for the chosen language. */
export function renderReminders(box, schedule, lang) {
  const t = REMINDER_TEXT[lang];
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  box.replaceChildren();
  box.lang = lang;
  const withTimes = schedule.filter((s) => s.t.length);
  box.append(el("h2", null, t.title));
  if (!withTimes.length) { box.append(el("p", "lead", t.none)); return; }
  box.append(el("p", "lead", t.sub));
  const list = el("ul", "rem-list");
  for (const item of schedule) {
    const li = el("li", "rem-item");
    li.append(el("h3", null, lang === "hi" ? item.h || item.n : item.n));
    if (item.sos || !item.t.length) {
      li.append(el("p", "rem-note", t.sos));
    } else {
      li.append(el("p", "rem-note", [lang === "hi" ? item.dh : item.de, t.days(item.d)].filter(Boolean).join(", ")));
      const row = el("div", "rem-buttons");
      for (const slot of item.t) {
        const ev = eventFor(item, slot, lang);
        const a = el("a", "btn rem-btn");
        a.href = googleLink(ev);
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.append(el("span", "rem-plus", "+"), `${TIME_LABEL[lang][slot]} ${clockText(ev.start)}`);
        a.setAttribute("aria-label", `${TIME_LABEL[lang][slot]} ${clockText(ev.start)}: Google Calendar ${t.add}`);
        row.append(a);
      }
      li.append(row);
    }
    list.append(li);
  }
  box.append(list);
  const all = el("button", "primary rem-all", `📅 ${t.all}`);
  all.type = "button";
  all.onclick = () => {
    const blob = new Blob([buildIcs(schedule, lang)], { type: "text/calendar;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = lang === "hi" ? "dawa-reminder.ics" : "medicine-reminders.ics";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };
  box.append(all, el("p", "note", t.allHint), el("p", "note", t.privacy));
}
