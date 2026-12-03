// Medicine reminders on the patient page.
//
// Every phone handles calendars differently, so each gets the method that works on it:
// - Android: each dose button opens the phone's own "add event" screen (Google Calendar, Samsung
//   Calendar or any other calendar app), filled in and repeating. Fallback: Google Calendar on the web.
//   (Android's Google Calendar app cannot open .ics files, so a downloaded file is not enough there.)
// - iPhone, computers: dose buttons open Google Calendar on the web; the big button gets the
//   universal .ics calendar file from the server, which iPhones open with "Add All" into Apple
//   Calendar, and computers open in Outlook, Apple Calendar or Thunderbird.
// Nothing leaves the phone unless the patient taps one of these buttons.
import { TIME_LABEL, reminderEvents, googleLink, androidIntent, clockText, localNow } from "./ics.js";

const ua = navigator.userAgent || "";
const IS_ANDROID = /Android/i.test(ua);
const IS_IOS = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1);

export const REMINDER_TEXT = {
  hi: {
    title: "दवा का रिमाइंडर लगाएं",
    subAndroid: "हर बटन दबाने पर आपके फ़ोन का कैलेंडर खुलेगा। वहां “Save” (सेव) दबाएं। दवा के समय फ़ोन याद दिलाएगा।",
    subIos: "नीचे का बड़ा बटन दबाएं, फिर “Add All” (सब जोड़ें) दबाएं। सारे रिमाइंडर आपके iPhone कैलेंडर में आ जाएंगे।",
    subOther: "हर बटन दबाने पर Google Calendar खुलेगा। वहां “Save” दबाएं। या नीचे की कैलेंडर फ़ाइल से सब एक साथ जोड़ें।",
    sos: "सिर्फ़ ज़रूरत पड़ने पर लेनी है, इसलिए रिमाइंडर नहीं।",
    allIos: "सारे रिमाइंडर iPhone कैलेंडर में जोड़ें",
    all: "सारे रिमाइंडर एक साथ (कैलेंडर फ़ाइल)",
    allHint: "हर कैलेंडर ऐप में चलने वाली .ics फ़ाइल। हर दवा के समय पर अलार्म बजेगा।",
    days: (d) => (d ? `${d} दिन तक, रोज़` : "रोज़, जब तक डॉक्टर बंद न कहें"),
    privacy: "रिमाइंडर आपके अपने कैलेंडर में सेव होते हैं। Google Calendar इस्तेमाल करने पर दवा का नाम आपके Google खाते में सेव होगा।",
    none: "इस पर्ची में रिमाइंडर के लिए कोई समय नहीं है।",
    add: "कैलेंडर में जोड़ें",
  },
  en: {
    title: "Set medicine reminders",
    subAndroid: "Each button opens your phone's calendar. Tap “Save” there, and your phone will remind you when it's time.",
    subIos: "Tap the big button below, then “Add All”. All reminders go into your iPhone calendar.",
    subOther: "Each button opens Google Calendar; tap “Save” there. Or add them all at once with the calendar file below.",
    sos: "Take only when needed, so no reminder.",
    allIos: "Add all reminders to iPhone Calendar",
    all: "All reminders at once (calendar file)",
    allHint: "A standard .ics file that works with every calendar app. An alarm rings at each dose time.",
    days: (d) => (d ? `daily for ${d} day${d > 1 ? "s" : ""}` : "daily, until your doctor says stop"),
    privacy: "Reminders are saved in your own calendar. If you use Google Calendar, the medicine name is saved in your Google account.",
    none: "This prescription has no dose times to remind you about.",
    add: "add to calendar",
  },
};

const nowString = (w) => `${w.y}-${String(w.mo).padStart(2, "0")}-${String(w.d).padStart(2, "0")}T${String(w.h).padStart(2, "0")}:${String(w.mi).padStart(2, "0")}`;

/** Gets the .ics file from the server (a real page load, so iPhones show "Add All"). */
function openCalendarFile(token, lang) {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = "/api/calendar";
  form.className = "hidden";
  for (const [name, value] of Object.entries({ token, lang, now: nowString(localNow()) })) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = value;
    form.append(input);
  }
  document.body.append(form);
  form.submit();
  form.remove();
}

/** Draws the reminders section into `box` for the chosen language. */
export function renderReminders(box, schedule, lang, token) {
  const t = REMINDER_TEXT[lang];
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  box.replaceChildren();
  box.lang = lang;
  box.append(el("h2", null, t.title));
  const now = localNow();
  const events = reminderEvents(schedule, lang, now);
  if (!events.length) { box.append(el("p", "lead", t.none)); return; }
  box.append(el("p", "lead", IS_ANDROID ? t.subAndroid : IS_IOS ? t.subIos : t.subOther));

  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  const list = el("ul", "rem-list");
  schedule.forEach((item, index) => {
    const li = el("li", "rem-item");
    li.append(el("h3", null, lang === "hi" ? item.h || item.n : item.n));
    const mine = events.filter((e) => e.index === index);
    if (!mine.length) {
      li.append(el("p", "rem-note", t.sos));
    } else {
      li.append(el("p", "rem-note", [lang === "hi" ? item.dh : item.de, t.days(item.d)].filter(Boolean).join(", ")));
      const row = el("div", "rem-buttons");
      for (const ev of mine) {
        const web = googleLink(ev, timeZone);
        const a = el("a", "btn rem-btn");
        if (IS_ANDROID) {
          const begin = new Date(ev.start.y, ev.start.mo - 1, ev.start.d, ev.start.h, ev.start.mi).getTime();
          a.href = androidIntent(ev, begin, web);
        } else {
          a.href = web;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
        }
        a.append(el("span", "rem-plus", "+"), `${TIME_LABEL[lang][ev.slot]} ${clockText(ev.start)}`);
        a.setAttribute("aria-label", `${TIME_LABEL[lang][ev.slot]} ${clockText(ev.start)}: ${t.add}`);
        row.append(a);
      }
      li.append(row);
    }
    list.append(li);
  });
  box.append(list);

  const all = el("button", "primary rem-all", `📅 ${IS_IOS ? t.allIos : t.all}`);
  all.type = "button";
  all.onclick = () => openCalendarFile(token, lang);
  box.append(all, el("p", "note", t.allHint), el("p", "note", t.privacy));
}
