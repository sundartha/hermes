import { getLang, t } from "./i18n.js";
import { formatTalkTimeRatio, hasMoreTalkTime } from "./plans.js";

export function fill(text, values) {
  return Object.entries(values).reduce((out, [name, value]) => out.replace(`{${name}}`, () => String(value)), text);
}

export function talkTimeSentence(plan, lang = getLang()) {
  if (!hasMoreTalkTime(plan)) return t("buchen.mengeStarter", lang);
  return fill(t("buchen.menge", lang), { verhaeltnis: formatTalkTimeRatio(plan, lang) });
}

export function paysTodaysPrice({ planSlug, priceCents }, plans) {
  return plans.some(({ slug, amountCents }) => slug === planSlug && amountCents === priceCents);
}

const PERCENT_MIN = 0;
const PERCENT_MAX = 100;

export function quotaUsedPercent(quota) {
  if (!quota || !quota.includedMinutes) return PERCENT_MIN;
  const used = quota.includedMinutes - quota.remainingMinutes;
  const percent = Math.round((used / quota.includedMinutes) * 100);
  return Math.min(PERCENT_MAX, Math.max(PERCENT_MIN, percent));
}

export function quotaLeftPercent(quota) {
  const left = PERCENT_MAX - quotaUsedPercent(quota);
  return quota.remainingMinutes > 0 ? Math.max(1, left) : PERCENT_MIN;
}

const MS_PER_SECOND = 1000;

const dateLocale = () => (getLang() === "de" ? "de-DE" : "en-US");

export function periodEndDay(epochSeconds) {
  if (!epochSeconds) return "";
  return new Date(epochSeconds * MS_PER_SECOND).toLocaleDateString(dateLocale(), { day: "numeric", month: "long" });
}

export function invoiceDay(epochSeconds) {
  return new Date(epochSeconds * MS_PER_SECOND).toLocaleDateString(dateLocale(), { day: "numeric", month: "long", year: "numeric" });
}

export function landName(code) {
  return new Intl.DisplayNames([dateLocale()], { type: "region", style: "short" }).of(code);
}

export function vergleicheNamen(einer, anderer) {
  return new Intl.Collator(dateLocale()).compare(einer, anderer);
}

export function landNamen(codes) {
  return new Intl.ListFormat(dateLocale()).format(codes.map(landName));
}

const ORDINAL_ENDINGS = Object.freeze({ one: "st", two: "nd", few: "rd", other: "th" });

export function ordnungszahl(zahl) {
  if (getLang() === "de") return `${zahl}.`;
  return `${zahl}${ORDINAL_ENDINGS[new Intl.PluralRules(dateLocale(), { type: "ordinal" }).select(zahl)]}`;
}

const LAND_IN_JEDER_SPRACHE = ["de", "en"].flatMap((sprache) => ["short", "long"].map((style) => new Intl.DisplayNames([sprache], { type: "region", style })));

export function landNamenInJederSprache(code) {
  return LAND_IN_JEDER_SPRACHE.map((namen) => namen.of(code));
}

const MS_PER_DAY = 86_400_000;
const SHORT_DAY = Object.freeze({ weekday: "short", day: "numeric", month: "short" });
const LONG_DAY = Object.freeze({ day: "numeric", month: "long" });

const midnight = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

function nearDayName(date) {
  const daysAgo = Math.round((midnight(new Date()) - midnight(date)) / MS_PER_DAY);
  if (daysAgo === 0) return t("konto.heute");
  return daysAgo === 1 ? t("konto.gestern") : "";
}

function clockTime(date) {
  const hour = getLang() === "de" ? "2-digit" : "numeric";
  return date.toLocaleTimeString(dateLocale(), { hour, minute: "2-digit" });
}

const validDate = (timestamp) => (Number.isNaN(Date.parse(timestamp)) ? null : new Date(timestamp));

export function callShortTime(timestamp) {
  const date = validDate(timestamp);
  if (!date) return "";
  return `${nearDayName(date) || date.toLocaleDateString(dateLocale(), SHORT_DAY)}, ${clockTime(date)}`;
}

function longDay(date) {
  const near = nearDayName(date);
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  const day = date.toLocaleDateString(dateLocale(), { ...LONG_DAY, year });
  return near ? `${near}, ${day}` : day;
}

export function callLongTime(timestamp) {
  const date = validDate(timestamp);
  return date ? fill(t("konto.wannUhr"), { tag: longDay(date), uhr: clockTime(date) }) : "";
}

export function dueTime(until) {
  if (!until || until.includes("T")) return callLongTime(until);
  const date = validDate(`${until}T00:00`);
  return date ? longDay(date) : "";
}

export function wishTime(timestamp) {
  return new Date(timestamp).toLocaleString("de-DE", { dateStyle: "long", timeStyle: "short" });
}

export function languageName(code) {
  return new Intl.DisplayNames("de", { type: "language" }).of(code.split("-")[0]);
}

export function mehrverbrauch({ talkedMinutes, usedMinutes }) {
  if (!(usedMinutes > talkedMinutes)) return "";
  const key = talkedMinutes === 1 ? "konto.mehrverbrauch1" : "konto.mehrverbrauchN";
  return fill(t(key), { gesprochen: talkedMinutes, verbraucht: usedMinutes });
}

export const CANCEL_BUTTON_LABEL = "Verträge hier kündigen";
export const CANCEL_BUTTON_LABEL_EN = "Cancel contracts here";
export const CANCEL_NOW_LABEL = "Jetzt kündigen";
export const CANCEL_NOW_LABEL_EN = "Cancel now";
