// Tests for the abbreviation database (data/abbreviations.json) and the decoder (lib/abbrev.js).
// Run with: npm test. Add a case here whenever you add or change an abbreviation.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ABBREVIATIONS, decode, crossCheck, glossary } from "../lib/abbrev.js";
import { SYSTEM } from "../lib/extract.js";

const CATEGORIES = new Set(["frequency", "timing", "food", "route", "site", "form", "unit", "duration", "note"]);
const MATCH = new Set(["word", "uppercase", "after_number", "line_start_or_word"]);
const SETS = {
  times_per_day: (v) => Number.isInteger(v) && v > 0 && v <= 24,
  times_of_day: (v) => Array.isArray(v) && v.every((t) => ["morning", "afternoon", "evening", "night", "bedtime"].includes(t)),
  as_needed: (v) => v === true,
  food: (v) => ["before_food", "after_food", "with_food", "empty_stomach"].includes(v),
  form: (v) => ["tablet", "capsule", "syrup", "suspension", "drops", "injection", "ointment", "cream", "gel", "lotion", "powder", "sachet", "inhaler", "spray", "suppository", "mouthwash", "soap", "other"].includes(v),
  duration_unit: (v) => ["days", "weeks", "months", "until_finished", "continue"].includes(v),
};
const norm = (s) => s.toUpperCase().replace(/\./g, "").trim();

// ---------- the database itself ----------
test("every entry is complete and valid", () => {
  assert.ok(ABBREVIATIONS.entries.length >= 70);
  for (const e of ABBREVIATIONS.entries) {
    const where = `entry ${e.abbr}`;
    assert.ok(e.abbr && typeof e.abbr === "string", where);
    assert.ok(Array.isArray(e.aliases), where);
    assert.ok(e.meaning && e.meaning.length > 1, `${where}: meaning`);
    assert.ok(/[ऀ-ॿ]/.test(e.hindi), `${where}: Hindi meaning in Devanagari`);
    assert.ok(CATEGORIES.has(e.category), `${where}: category`);
    assert.ok(MATCH.has(e.match), `${where}: match rule`);
    for (const [k, v] of Object.entries(e.sets || {})) assert.ok(SETS[k]?.(v), `${where}: sets.${k} = ${JSON.stringify(v)}`);
    if (e.flag) assert.ok(e.caution, `${where}: flagged entries must explain why`);
  }
});

test("no spelling means two different things", () => {
  const owner = new Map();
  for (const e of ABBREVIATIONS.entries) {
    for (const s of [e.abbr, ...e.aliases]) {
      const k = norm(s);
      if (owner.has(k)) assert.equal(owner.get(k), e.abbr, `"${s}" belongs to both ${owner.get(k)} and ${e.abbr}`);
      owner.set(k, e.abbr);
    }
  }
});

test("the AI's instructions contain every abbreviation", () => {
  for (const e of ABBREVIATIONS.entries) assert.ok(SYSTEM.includes(`${e.abbr}`), `${e.abbr} missing from the AI prompt`);
  assert.ok(glossary().includes("N/7, N/52, N/12"));
});

// ---------- decoding written lines ----------
const cases = [
  ["Tab Augmentin 625 1-0-1 PC x 5/7", { times_per_day: 2, times_of_day: ["morning", "night"], food: "after_food", duration_number: 5, duration_unit: "days", form: "tablet" }],
  ["T. Pantop 40 OD BBF x 5d", { times_per_day: 1, food: "before_food", duration_number: 5, duration_unit: "days", form: "tablet" }],
  ["Syp Cremaffin 2 tsf HS x 1/52", { times_per_day: 1, times_of_day: ["bedtime"], duration_number: 1, duration_unit: "weeks", form: "syrup" }],
  ["Tab Dolo 650 SOS", { as_needed: true }],
  ["Cap Becosules 0-1-0 x 1/12", { times_per_day: 1, times_of_day: ["afternoon"], duration_number: 1, duration_unit: "months", form: "capsule" }],
  ["Tab Paracetamol 500 mg q6h prn", { as_needed: true, times_per_day: 4 }],
  ["Tab Metformin 500 b.d. a.c. contd", { times_per_day: 2, food: "before_food", duration_unit: "continue" }],
  ["Tab X 1-1-1-1", { times_per_day: 4, times_of_day: ["morning", "afternoon", "evening", "night"] }],
  ["Tab Y ½-0-½ for 10 days", { times_per_day: 2, times_of_day: ["morning", "night"], duration_number: 10, duration_unit: "days" }],
  ["Tab Z TDS AF x 2 wks", { times_per_day: 3, food: "after_food", duration_number: 2, duration_unit: "weeks" }],
  ["Tab Vit C 500mg bd as needed", { times_per_day: 2, as_needed: true }],
];
for (const [line, expected] of cases) {
  test(`decodes: ${line}`, () => {
    const { implied } = decode(line);
    for (const [k, v] of Object.entries(expected)) assert.deepEqual(implied[k], v, `${k} for "${line}"`);
  });
}

test("everyday words are not mistaken for abbreviations", () => {
  const { found } = decode("Tab Vit C as directed, take on time, be careful");
  const abbrs = found.map((f) => f.abbr);
  for (const wrong of ["AS", "ON", "BE", "CAP"]) assert.ok(!abbrs.includes(wrong), `${wrong} wrongly found in ordinary words`);
});

test("in eye drops, OD is not read as once a day", () => {
  const { implied } = decode("Gtt Moxi OD 1 drop qid x 7 days");
  assert.equal(implied.times_per_day, 4);
});

test("two different frequencies on one line are a conflict", () => {
  assert.equal(decode("Tab X 500 BD TDS").implied.conflict, true);
});

// ---------- cross-checking the AI ----------
const med = (over) => ({ as_written: "", frequency_as_written: "", times_per_day: 0, times_of_day: [], as_needed: false, food: "not_specified", duration_number: 0, duration_unit: "not_specified", confidence: "high", doubts: "", form: "tablet", ...over });

test("a correct AI reading is left alone", () => {
  const m = crossCheck(med({ as_written: "T. Pantop 40 OD BBF x 5d", times_per_day: 1, times_of_day: ["morning"], food: "before_food", duration_number: 5, duration_unit: "days" }));
  assert.equal(m.confidence, "high");
  assert.equal(m.doubts, "");
  assert.ok(m.abbreviations.some((a) => a.abbr === "BBF"));
});

test("a wrong frequency is flagged for the doctor", () => {
  const m = crossCheck(med({ as_written: "Tab Augmentin 625 TDS PC x5d", times_per_day: 2, food: "after_food", duration_number: 5, duration_unit: "days" }));
  assert.equal(m.confidence, "low");
  assert.match(m.doubts, /3 times a day/);
});

test("wrong food timing, duration and missing SOS are flagged", () => {
  assert.match(crossCheck(med({ as_written: "Tab A 1-0-1 PC", times_per_day: 2, times_of_day: ["morning", "night"], food: "before_food" })).doubts, /after food/);
  assert.match(crossCheck(med({ as_written: "Tab B BD x 5/7", times_per_day: 2, duration_number: 7, duration_unit: "days" })).doubts, /5 days/);
  assert.match(crossCheck(med({ as_written: "Tab C 650 SOS", times_per_day: 3 })).doubts, /only when needed/);
});

test("error-prone abbreviations are flagged even when the AI read them right", () => {
  const m = crossCheck(med({ as_written: "Inj Insulin 10 U SC AC", form: "injection", food: "before_food" }));
  assert.notEqual(m.confidence, "high");
  assert.match(m.doubts, /units|subcut/i);
});
