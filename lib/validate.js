// Input and output validation. Everything that comes from a browser or from the AI passes through here.
//
// There is no database, so there is no SQL to inject into. The real injection risks here are:
// script injection into the page, files that pretend to be images, instructions hidden in a
// prescription (prompt injection), oversized or oddly shaped requests, and log tampering.
import { UserFacingError } from "./errors.js";

// Control characters (except tab/newline) and invisible text-direction overrides, which can make
// text display differently from what it really says ("Trojan Source"). Joiners used by Devanagari
// (U+200C, U+200D) are kept.
const UNSAFE_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩﻿]/g;

/** Cleans one piece of text: Unicode-normalised, unsafe characters removed, trimmed, length-capped. */
export function cleanString(value, max) {
  if (typeof value !== "string") return "";
  return value.normalize("NFC").replace(UNSAFE_CHARS, "").replace(/\r\n?/g, "\n").trim().slice(0, max);
}

/** For log lines: one line, no control characters, short. Stops anyone forging fake log entries. */
export const logSafe = (value, max = 200) => String(value ?? "").replace(/[\u0000-\u001F\u007F]+/g, " ").slice(0, max);

/** POST bodies must be JSON. Rejects HTML-form posts and other content types. */
export function requireJson(req) {
  const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") throw new UserFacingError("Requests must be sent as JSON.");
}

/**
 * Checks a request body against a small schema and returns only the known fields.
 * spec: { field: { type: "string"|"boolean"|"number", max?, min?, required?, oneOf? } }
 * Unknown fields are rejected, so nothing unexpected (like "__proto__") ever reaches the code.
 */
export function validateBody(body, spec) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new UserFacingError("Bad request.");
  for (const key of Object.keys(body)) {
    if (!Object.hasOwn(spec, key)) throw new UserFacingError("Bad request.");
  }
  const out = {};
  for (const [key, rule] of Object.entries(spec)) {
    const v = body[key];
    if (v === undefined || v === null || v === "") {
      if (rule.required) throw new UserFacingError("Bad request.");
      continue;
    }
    if (typeof v !== rule.type) throw new UserFacingError("Bad request.");
    if (rule.type === "string") {
      if (rule.max && v.length > rule.max) throw new UserFacingError("That's too long.");
      out[key] = rule.raw ? v : cleanString(v, rule.max || 10_000);
    } else if (rule.type === "number") {
      if (!Number.isFinite(v) || (rule.min !== undefined && v < rule.min) || (rule.max !== undefined && v > rule.max)) throw new UserFacingError("Bad request.");
      out[key] = v;
    } else {
      out[key] = v;
    }
    if (rule.oneOf && !rule.oneOf.includes(out[key])) throw new UserFacingError("Bad request.");
  }
  return out;
}

// ---- medicine schedule for calendar reminders (sent by the doctor's page at approval) ----
const SLOT_TIMES = ["morning", "afternoon", "evening", "night", "bedtime"];
export function checkSchedule(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > 30) throw new UserFacingError("Bad request.");
  return list.map((x) => {
    if (!x || typeof x !== "object" || Array.isArray(x)) throw new UserFacingError("Bad request.");
    for (const k of Object.keys(x)) if (!["n", "h", "de", "dh", "t", "d", "f", "sos"].includes(k)) throw new UserFacingError("Bad request.");
    const t = Array.isArray(x.t) ? x.t : [];
    if (t.length > 5 || t.some((s) => !SLOT_TIMES.includes(s))) throw new UserFacingError("Bad request.");
    if (!Number.isInteger(x.d) || x.d < 0 || x.d > 365) throw new UserFacingError("Bad request.");
    const f = ["before_food", "after_food", "with_food", "empty_stomach"].includes(x.f) ? x.f : "";
    return { n: cleanString(x.n, 120), h: cleanString(x.h, 120), de: cleanString(x.de, 160), dh: cleanString(x.dh, 160), t: [...new Set(t)], d: x.d, f, sos: x.sos === true };
  });
}

// ---- dictated audio: must be a real WAV file ----
export const MAX_AUDIO_B64 = 4_600_000; // about 3.4 MB: 90 s at 16 kHz mono is 2.9 MB
export function checkAudio(b64, mediaType) {
  if (mediaType !== "audio/wav") throw new UserFacingError("Please record the dictation again.");
  if (b64.length > MAX_AUDIO_B64) throw new UserFacingError("The recording is too long. Keep it under 90 seconds.");
  if (b64.length < 100 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new UserFacingError("The recording couldn't be read. Please record it again.");
  const head = Buffer.from(b64.slice(0, 16), "base64");
  if (head.subarray(0, 4).toString("latin1") !== "RIFF" || head.subarray(8, 12).toString("latin1") !== "WAVE") throw new UserFacingError("That isn't a voice recording. Please record it again.");
}

// ---- images: the bytes must really be the image type they claim to be ----
const MAGIC = {
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  "image/png": (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  "image/gif": (b) => b.subarray(0, 4).toString("latin1") === "GIF8",
  "image/webp": (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
};
export const IMAGE_TYPES = Object.keys(MAGIC);
export const MAX_IMAGE_B64 = 4_600_000; // about 3.4 MB of image; the page resizes photos well below this

export function checkImage(b64, mediaType) {
  if (!MAGIC[mediaType]) throw new UserFacingError("Please upload a JPEG, PNG, WebP or GIF image.");
  if (b64.length > MAX_IMAGE_B64) throw new UserFacingError("The photo is too large. Try cropping it.");
  if (b64.length < 100 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new UserFacingError("The photo couldn't be read. Please try again.");
  const head = Buffer.from(b64.slice(0, 24), "base64");
  if (!MAGIC[mediaType](head)) throw new UserFacingError("That file isn't a real image. Please take or choose a photo.");
}

// ---- AI output: rebuild it from the expected shape, so nothing unexpected reaches the doctor's page ----
const FORMS = ["tablet", "capsule", "syrup", "suspension", "drops", "injection", "ointment", "cream", "gel", "lotion", "powder", "sachet", "inhaler", "spray", "suppository", "mouthwash", "soap", "other"];
const TIMES = ["morning", "afternoon", "evening", "night", "bedtime"];
const FOOD = ["before_food", "after_food", "with_food", "empty_stomach", "not_specified"];
const UNITS = ["days", "weeks", "months", "until_finished", "continue", "not_specified"];
const CONF = ["high", "medium", "low"];

const pick = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);
const int = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : 0);
const str = (v, max) => cleanString(v, max);
const strList = (v, maxItems, maxLen) => (Array.isArray(v) ? v.slice(0, maxItems).map((s) => str(s, maxLen)).filter(Boolean) : []);

export function sanitizeExtraction(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const meds = Array.isArray(r.medicines) ? r.medicines.slice(0, 30) : [];
  return {
    is_prescription: r.is_prescription !== false,
    transcription: str(r.transcription, 4000),
    medicines: meds.filter((m) => m && typeof m === "object").map((m) => ({
      as_written: str(m.as_written, 300),
      medicine_name: str(m.medicine_name, 120),
      name_hindi: str(m.name_hindi, 120),
      strength: str(m.strength, 60),
      form: pick(m.form, FORMS, "other"),
      dose: str(m.dose, 60),
      frequency_as_written: str(m.frequency_as_written, 60),
      times_per_day: int(m.times_per_day, 12),
      times_of_day: Array.isArray(m.times_of_day) ? [...new Set(m.times_of_day.filter((t) => TIMES.includes(t)))] : [],
      as_needed: m.as_needed === true,
      food: pick(m.food, FOOD, "not_specified"),
      duration_number: int(m.duration_number, 365),
      duration_unit: pick(m.duration_unit, UNITS, "not_specified"),
      other_instructions: str(m.other_instructions, 400),
      other_instructions_hindi: str(m.other_instructions_hindi, 400),
      confidence: pick(m.confidence, CONF, "low"),
      doubts: str(m.doubts, 400),
    })),
    general_advice: strList(r.general_advice, 15, 300),
    general_advice_hindi: strList(r.general_advice_hindi, 15, 300),
    follow_up: str(r.follow_up, 120),
    follow_up_hindi: str(r.follow_up_hindi, 120),
    unreadable_parts: str(r.unreadable_parts, 400),
  };
}
