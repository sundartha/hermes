import { METHOD_TOOL_RESULT, isObject } from "./widget-bind.js";

export const DEFAULT_LOCALE = "en";

export const WIDGET_SCHLUESSEL = Object.freeze([
  "Hermes · Call",
  "Hermes · Agent Status",
  "Hermes · Agent Number",
  "Hermes · Recent Calls",
  "Your AI phone assistant",
  "At this number, Hermes takes calls for you and places calls on your behalf.",
  "Recent calls",
  "Hermes handled",
  "{n} calls",
  "{n} call",
  "number 1",
  "number 2",
  "number 3",
  "number 4",
  "number 5",
  "number 6",
  "number 7",
  "number 8",
  "number 9",
  "number 10",
  "number 11",
  "number 12",
  "recently.",
  "Hermes has handled",
  "no calls",
  "yet.",
  "Unknown number",
  "Hermes is",
  "ready.",
  "of your monthly allowance is used.",
  "Owner",
  "Number",
  "Calls",
  "{n} this month",
  "Outbound",
  "Inbound",
  "Monthly usage (%)",
  "Permissions",
  "Connecting",
  "Live",
  "Completed",
  "Failed",
  "Cancelled",
  "Waiting for a line",
  "Hermes is waiting for a free line.",
  "Placing call",
  "In call",
  "Call ended",
  "Hermes is calling.",
  "Hermes is on the call.",
  "The call is done.",
  "Hermes is calling {name}.",
  "The call to {name} is done.",
  "Nobody picked up.",
  "The call was",
  "cancelled.",
  "Duration",
  "Reason",
  "Result",
  "Assignment",
  "Next step",
  "Next steps",
  "Appointment",
  "Callback",
  "Task",
  "Other",
  "Conversation",
  "Other party",
  "Cancel call",
  "No answer",
  "Busy",
  "Not placed",
  "Unreachable",
  "Result unknown",
  "At capacity",
  "Duration limit",
  "Budget used up",
  "Result being evaluated",
  "No longer updating",
  "Status",
  "Done, confirmed by the other side",
  "Unconfirmed: nothing was confirmed",
  "Not done",
  "Not done: only an automated menu was reached",
  "Not done: only a voicemail box was reached",
  "Not done: nobody answered",
  "Not done: the other side declined",
]);

export const ERGEBNIS_SAETZE = Object.freeze({
  grund: Object.freeze({
    "menu-only": "Not done: only an automated menu was reached, no person.",
    "mailbox": "Not done: only a voicemail box was reached, no person.",
    "declined": "Not done: the other side declined.",
    "content-guardrail": "Not done: the call was ended by the voice service's content check.",
    "provider-error": "Not done: the voice service ended the call because of an error.",
  }),
  terminOffen: "Nothing was confirmed about the appointment. Next step: check the status directly with the other side.",
  terminBestaetigt: "Confirmed by {who}. Appointment date: {date}. Time: {time}.",
  gegenseite: "the other side",
  nichtGenannt: "not stated",
});

export const ERGEBNIS_SCHLUESSEL = Object.freeze([
  ...Object.values(ERGEBNIS_SAETZE.grund),
  ERGEBNIS_SAETZE.terminOffen,
  ERGEBNIS_SAETZE.terminBestaetigt,
  ERGEBNIS_SAETZE.gegenseite,
  ERGEBNIS_SAETZE.nichtGenannt,
]);

export const WIDGET_LOCALE_META_KEY = "hermes/locale";
export const WIDGET_LABELS_META_KEY = "hermes/labels";
export const STIMMEN_ANZAHL_META_KEY = "hermes/stimmen_anzahl";

export function primaryLanguage(tag) {
  return String(tag || "").toLowerCase().split(/[-_]/)[0];
}

export function knownLabels(candidate, keys) {
  const labels = {};
  if (!isObject(candidate)) return labels;
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(candidate, key) && typeof candidate[key] === "string") labels[key] = candidate[key];
  }
  return labels;
}

export function translate(labels, key) {
  if (Object.prototype.hasOwnProperty.call(labels, key)) return labels[key];
  return key;
}

export function localizeStaticLabels(doc, t) {
  const nodes = doc.querySelectorAll("[data-i18n]");
  for (const el of nodes) el.textContent = t(el.getAttribute("data-i18n"));
}

function buildI18nScript() {
  const body = [
    '"use strict";',
    `var DEFAULT_LOCALE = ${JSON.stringify(DEFAULT_LOCALE)};`,
    `var WIDGET_SCHLUESSEL = ${JSON.stringify(WIDGET_SCHLUESSEL)};`,
    `var ERGEBNIS_SAETZE = ${JSON.stringify(ERGEBNIS_SAETZE)};`,
    `var ERGEBNIS_SCHLUESSEL = ${JSON.stringify(ERGEBNIS_SCHLUESSEL)};`,
    `var METHOD_TOOL_RESULT = ${JSON.stringify(METHOD_TOOL_RESULT)};`,
    `var WIDGET_LOCALE_META_KEY = ${JSON.stringify(WIDGET_LOCALE_META_KEY)};`,
    `var WIDGET_LABELS_META_KEY = ${JSON.stringify(WIDGET_LABELS_META_KEY)};`,
    isObject.toString(),
    primaryLanguage.toString(),
    knownLabels.toString(),
    translate.toString(),
    localizeStaticLabels.toString(),
    `var locale = ${JSON.stringify(DEFAULT_LOCALE)};`,
    "var callTag = locale;",
    "var labels = {};",
    "function t(key) { return translate(labels, key); }",
    "function localizeDocument() {",
    "  document.documentElement.lang = callTag;",
    "  localizeStaticLabels(document, t);",
    "}",
    "function observe(meta) {",
    "  if (!isObject(meta) || typeof meta[WIDGET_LOCALE_META_KEY] !== \"string\") return;",
    "  callTag = meta[WIDGET_LOCALE_META_KEY];",
    "  locale = primaryLanguage(callTag) || DEFAULT_LOCALE;",
    "  labels = knownLabels(meta[WIDGET_LABELS_META_KEY], WIDGET_SCHLUESSEL.concat(ERGEBNIS_SCHLUESSEL));",
    "  window.HermesI18n.locale = locale;",
    "  localizeDocument();",
    "}",
    "window.HermesI18n = { locale: locale, t: t, observe: observe, ERGEBNIS_SAETZE: ERGEBNIS_SAETZE };",
    'if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", localizeDocument);',
    "else localizeDocument();",
    "window.addEventListener(\"message\", function (event) {",
    "  var message = event && event.data;",
    "  if (!isObject(message)) return;",
    "  if (message.method === METHOD_TOOL_RESULT && isObject(message.params)) observe(message.params._meta);",
    "});",
  ].join("\n");
  return `<script>\n(function () {\n${body}\n})();\n</script>`;
}

export const I18N_SCRIPT = buildI18nScript();
