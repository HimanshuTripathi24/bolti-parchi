// The prescription abbreviation database (data/abbreviations.json) and the server's own decoder.
//
// Used in two ways:
// 1. The AI reader gets the whole list in its instructions (glossary()).
// 2. After the AI has read a prescription, the server decodes each medicine's written line itself
//    (decode()) and cross-checks the AI's answer (crossCheck()). Disagreements are flagged for the
//    doctor instead of being trusted silently.
import data from "../data/abbreviations.json" with { type: "json" };

export const ABBREVIATIONS = data;

const norm = (s) => s.toUpperCase().replace(/\./g, "").trim();

// key (normalised spelling) -> entry
const INDEX = new Map();
for (const e of data.entries) {
  for (const spelling of [e.abbr, ...e.aliases]) INDEX.set(norm(spelling), e);
}

/** The list as plain text for the AI's instructions. */
export function glossary() {
  const lines = data.entries.map((e) => {
    const names = [e.abbr, ...e.aliases.filter((a) => norm(a) !== norm(e.abbr) && !/\./.test(a))].join(" / ");
    return `${names} = ${e.meaning}${e.latin ? ` (${e.latin})` : ""}${e.caution ? `. Caution: ${e.caution}` : ""}`;
  });
  const patterns = data.patterns.map((p) => `${p.pattern}: ${p.meaning}${p.examples ? ` e.g. ${Object.entries(p.examples).map(([k, v]) => `${k} = ${v}`).join(", ")}` : ""}`);
  return [...patterns, ...lines].join("\n");
}

const TIMES3 = ["morning", "afternoon", "night"];
const TIMES4 = ["morning", "afternoon", "evening", "night"];
const PATTERN = /(^|[\s(])((?:\d+(?:\.\d+)?|½|¼|1\/2)(?:\s*-\s*(?:\d+(?:\.\d+)?|½|¼|1\/2)){2,3})(?=$|[\s),.;])/;
const DUR_X = /(?:\bx|×|\bfor)\s*(\d+)\s*(d|days?|dys?|w|wk|wks|weeks?|m|mo|mths?|months?)\b/i;
const DUR_FRAC = /\b(\d+)\s*\/\s*(7|52|12)\b/;
const EVERY_N_H = /\bQ\s*(\d{1,2})\s*H(?:RS?|OURLY)?\b/i;

const unitOf = (u) => (/^d/i.test(u) ? "days" : /^w/i.test(u) ? "weeks" : "months");
const plural = (n, unit) => `${n} ${n === 1 ? unit.replace(/s$/, "") : unit}`;

/**
 * Decodes one written medicine line, e.g. "Tab Augmentin 625 1-0-1 PC x 5/7".
 * Returns the abbreviations found and what they imply for the medicine's fields.
 */
export function decode(written) {
  const text = String(written || "");
  const found = [];
  const implied = {};
  const add = (e, as) => {
    if (found.some((f) => f.abbr === e.abbr)) return;
    // In eye/ear drops, OD means "right eye", not "once a day".
    if (e.abbr === "OD" && implied.form === "drops") {
      found.push({ abbr: "OD", written: as, meaning: "right eye (in drops orders) — or once a day", hindi: "दाईं आंख", category: "site", caution: e.caution, flag: true, flagWhenForm: null });
      return;
    }
    // Two different frequencies on one line (e.g. "BD" and "TDS") is a conflict the doctor must resolve.
    if (e.sets?.times_per_day && implied.times_per_day && e.sets.times_per_day !== implied.times_per_day) implied.conflict = true;
    found.push({ abbr: e.abbr, written: as, meaning: e.meaning, hindi: e.hindi, category: e.category, ...(e.caution ? { caution: e.caution } : {}), flag: Boolean(e.flag), flagWhenForm: e.flag_when_form || null });
    for (const [k, v] of Object.entries(e.sets || {})) if (implied[k] === undefined) implied[k] = v;
  };

  // Tokens: words, with slashes kept (C/O, F/U, S/C) and dots dropped (b.d.).
  // A number+unit ("500mg", "2 tsf") only counts when the unit is a whole word, so "500 b.d." stays "b.d.".
  const tokens = [...text.matchAll(/[A-Za-z℞µ][A-Za-z/.µ]*|\d+(?:\.\d+)?\s*[A-Za-zµ]+(?![A-Za-zµ./])/g)].map((m) => ({ raw: m[0], index: m.index }));
  tokens.forEach((t, i) => {
    let raw = t.raw.replace(/\.+$/, "");
    let afterNumber = false;
    const numUnit = /^(\d+(?:\.\d+)?)\s*([A-Za-zµ]+)$/.exec(raw);
    if (numUnit) { raw = numUnit[2]; afterNumber = true; }
    const e = INDEX.get(norm(raw));
    if (!e) return;
    const isUpper = raw === raw.toUpperCase();
    const prevIsNumber = afterNumber || /\d\s*$/.test(text.slice(0, t.index));
    switch (e.match) {
      case "uppercase": if (!isUpper) return; break;
      case "after_number": if (!prevIsNumber) return; break;
      case "line_start_or_word": if (raw.length <= 1 && i !== 0) return; break;
      default: break;
    }
    add(e, t.raw);
  });

  // Dose pattern like 1-0-1 or 1-1-1-1.
  const pm = PATTERN.exec(text);
  if (pm) {
    const parts = pm[2].split("-").map((s) => s.trim());
    const slots = parts.length === 4 ? TIMES4 : TIMES3;
    const times = slots.filter((_, i) => parts[i] !== "0");
    implied.times_of_day = times;
    implied.times_per_day = times.length;
    found.push({ abbr: pm[2].replace(/\s+/g, ""), written: pm[2], meaning: times.length ? times.join(", ") : "no doses", hindi: "", category: "pattern" });
  }

  // "as needed" / "if needed" / "when required" written in words (whole words only).
  if (/(?:^|[^a-z])(?:as|if|when)\s+(?:needed|necessary|required)(?![a-z])/i.test(text)) implied.as_needed = true;

  // Every n hours.
  const nh = EVERY_N_H.exec(text);
  if (nh && !implied.times_per_day && Number(nh[1]) > 0) implied.times_per_day = Math.floor(24 / Number(nh[1]));

  // Duration: "x 5d", "for 2 weeks", "5/7", "1/52", "1/12".
  const dx = DUR_X.exec(text);
  const df = DUR_FRAC.exec(text);
  if (dx) {
    implied.duration_number = Number(dx[1]);
    implied.duration_unit = unitOf(dx[2]);
    found.push({ abbr: dx[0].trim(), written: dx[0].trim(), meaning: `for ${plural(Number(dx[1]), implied.duration_unit)}`, hindi: "", category: "duration" });
  } else if (df) {
    implied.duration_number = Number(df[1]);
    implied.duration_unit = { 7: "days", 52: "weeks", 12: "months" }[df[2]];
    found.push({ abbr: `${df[1]}/${df[2]}`, written: df[0], meaning: plural(Number(df[1]), implied.duration_unit), hindi: "", category: "duration" });
  }
  return { found, implied };
}

const FOOD_WORDS = { before_food: "before food", after_food: "after food", with_food: "with food", empty_stomach: "on an empty stomach" };

/**
 * Compares the AI's reading of one medicine with what the written abbreviations say.
 * Returns the medicine with: `abbreviations` (decoded list for the doctor), and if anything
 * disagrees, a note added to `doubts` and confidence lowered so the doctor checks it.
 */
export function crossCheck(med) {
  const { found, implied } = decode(`${med.as_written || ""} ${med.frequency_as_written || ""}`);
  const problems = [];
  if (implied.conflict) problems.push("The written line has two different frequencies; check which one is meant.");
  if (implied.as_needed && !med.as_needed) problems.push(`"SOS/PRN" means only when needed, but it isn't marked as SOS.`);
  if (!implied.as_needed && !implied.conflict && implied.times_per_day && med.times_per_day && implied.times_per_day !== med.times_per_day) {
    problems.push(`The written frequency means ${implied.times_per_day} time${implied.times_per_day > 1 ? "s" : ""} a day, but ${med.times_per_day} was read.`);
  }
  if (implied.times_of_day && med.times_of_day?.length && implied.times_of_day.join() !== [...med.times_of_day].sort((a, b) => TIMES4.indexOf(a) - TIMES4.indexOf(b)).join()
      && !(implied.times_of_day.length === 1 && med.times_of_day.length === 1 && ["night", "bedtime"].includes(implied.times_of_day[0]) && ["night", "bedtime"].includes(med.times_of_day[0]))) {
    problems.push(`The written pattern means ${implied.times_of_day.join(", ")}, but ${med.times_of_day.join(", ")} was read.`);
  }
  if (implied.food && med.food && med.food !== "not_specified" && implied.food !== med.food) {
    problems.push(`The written food timing means "${FOOD_WORDS[implied.food]}", but "${FOOD_WORDS[med.food]}" was read.`);
  }
  if (implied.duration_number && med.duration_number && (implied.duration_number !== med.duration_number || implied.duration_unit !== med.duration_unit)) {
    problems.push(`The written duration means ${plural(implied.duration_number, implied.duration_unit)}, but ${plural(med.duration_number, med.duration_unit)} was read.`);
  }
  // Error-prone abbreviations are raised for the doctor; everyday ones only show their note in the list.
  for (const f of found) {
    if (!f.caution) continue;
    if (f.flag || (f.flagWhenForm && f.flagWhenForm.includes(med.form))) problems.push(`${f.abbr}: ${f.caution}`);
  }

  const out = { ...med, abbreviations: found.map(({ abbr, meaning, hindi, category, caution }) => ({ abbr, meaning, hindi, category, ...(caution ? { caution } : {}) })) };
  if (problems.length) {
    out.doubts = [med.doubts, ...problems].filter(Boolean).join(" ");
    const mismatch = problems.some((p) => !/^[A-Z0-9/]+: /.test(p)); // a real disagreement, not just a caution
    if (mismatch) out.confidence = "low";
    else if (out.confidence === "high") out.confidence = "medium";
  }
  return out;
}
