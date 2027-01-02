import rahmen from "./texte/rahmen.js";
import startseite from "./texte/startseite.js";
import geschichte from "./texte/geschichte.js";
import gespraech from "./texte/gespraech.js";
import unterseiten from "./texte/unterseiten.js";
import kundenbereich from "./texte/kundenbereich.js";
import minuten from "./texte/minuten.js";
import bezahlen from "./texte/bezahlen.js";

const LANG_KEY = "hermes.lang.v2";
const LEGACY_LANG_KEY = "hermes.lang";

try {
  localStorage.removeItem(LEGACY_LANG_KEY);
} catch {
}
const SUPPORTED_LANGS = new Set(["de", "en"]);

export const LANG_EVENT = "hermes:lang";

let chosenLang = null;

function browserLang() {
  const language = globalThis.window?.navigator?.language;
  if (typeof language !== "string") return "en";
  return language.split("-")[0].toLowerCase() === "de" ? "de" : "en";
}

export function festeSprache() {
  const wurzel = globalThis.document?.documentElement;
  const sprache = wurzel?.dataset?.festeSprache;
  return SUPPORTED_LANGS.has(sprache) ? sprache : null;
}

export function spracheAus(suche) {
  const sprache = new URLSearchParams(suche).get("sprache");
  return SUPPORTED_LANGS.has(sprache) ? sprache : null;
}

export function getLang() {
  const fest = festeSprache();
  if (fest) return fest;
  let saved = null;
  try {
    saved = localStorage.getItem(LANG_KEY);
  } catch {
  }
  if (SUPPORTED_LANGS.has(saved)) return saved;
  return chosenLang ?? browserLang();
}

export function merkeSprache(lang) {
  chosenLang = lang;
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
  }
}

export function setLang(lang) {
  const next = SUPPORTED_LANGS.has(lang) ? lang : "en";
  merkeSprache(next);
  document.documentElement.lang = next;
  document.dispatchEvent(new CustomEvent(LANG_EVENT));
  return next;
}

export function t(key, lang = getLang()) {
  return STRINGS[lang]?.[key] ?? STRINGS.en[key] ?? key;
}

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

function richNode(part, parent) {
  const { ownerDocument } = parent;
  if (typeof part === "string") return ownerDocument.createTextNode(part);
  const element =
    parent.namespaceURI === SVG_NAMESPACE
      ? ownerDocument.createElementNS(SVG_NAMESPACE, part.tag)
      : ownerDocument.createElement(part.tag);
  element.textContent = part.text;
  if (part.className) element.className = part.className;
  if (part.href) element.setAttribute("href", part.href);
  return element;
}

function showsChildren(node, children) {
  return (
    node.childNodes.length === children.length &&
    children.every((child, index) => child.isEqualNode(node.childNodes[index]))
  );
}

function plainText(value) {
  return typeof value === "string" ? value : value.map((part) => (typeof part === "string" ? part : part.text)).join("");
}

function applyContent(node, value) {
  const children = (typeof value === "string" ? [value] : value).map((part) => richNode(part, node));
  if (!showsChildren(node, children)) node.replaceChildren(...children);
}

export function fuelleText(node, key, werte) {
  const fuelle = (text) => text.replace(/\{(\w+)\}/g, (platzhalter, name) => werte[name] ?? platzhalter);
  const value = t(key);
  const parts = Array.isArray(value) ? value : [value];
  applyContent(node, parts.map((part) => (typeof part === "string" ? fuelle(part) : { ...part, text: fuelle(part.text) })));
}

function applyAttributes(node, lang) {
  for (const pair of (node.dataset.i18nAttr || "").split(";")) {
    const [attr, key] = pair.split(":").map((part) => (part || "").trim());
    const value = attr && key ? t(key, lang) : key;
    if (value !== key) node.setAttribute(attr, plainText(value));
  }
}

export function applyStaticTranslations(root = document, lang = getLang()) {
  for (const node of root.querySelectorAll("[data-i18n]")) {
    const key = node.dataset.i18n;
    const value = t(key, lang);
    if (value !== key) applyContent(node, value);
  }
  for (const node of root.querySelectorAll("[data-i18n-attr]")) applyAttributes(node, lang);
}

const WIDERRUF_CONTACT = "kontakt@sundartha.com";
const WIDERRUF_CONTACT_LINK = { tag: "a", text: WIDERRUF_CONTACT, href: `mailto:${WIDERRUF_CONTACT}` };

const NEUE_TEXTE = Object.fromEntries(
  ["en", "de"].map((lang) => [
    lang,
    Object.assign({}, ...[rahmen, startseite, geschichte, gespraech, unterseiten, kundenbereich, minuten, bezahlen].map((datei) => datei[lang])),
  ]),
);

export const STRINGS = {
  en: {
    skip: "Skip to content",
    cookieSettings: "Cookie settings",

    ckTitle: "Cookies & privacy",
    ckQuote: "“May we count visits? Only if you say yes.”",
    ckText: ["Socrates ", { tag: "a", href: "/legal/privacy/", text: "Privacy policy" }],
    ckNecessary: "Necessary",
    ckNecessaryDesc: "Language, login, this choice.",
    ckNecessaryAria: "Necessary — always on",
    ckStats: "Analytics",
    ckStatsDesc: "Pirsch (Germany), without cookies.",
    ckMarketing: "Marketing",
    ckMarketingDesc: "Advertising. Not active yet.",
    ckAcceptAll: "Accept all",
    ckNecessaryOnly: "Necessary only",
    ckSave: "Save selection",
    ckSettings: "Settings",

    dashNumNone: "No number assigned yet",
    dashNumSettingUp: "Your number is being set up.",
    dashNumFailed: "We couldn't set up your number. We're on it and will get back to you.",

    widerrufTitle: "Withdraw from contract — Hermes by Sundartha",
    widerrufIntro: "You hereby withdraw from your contract with Sundartha UG (haftungsbeschränkt).",
    widerrufName: "Name",
    widerrufContract: "Contract details (e.g. your plan)",
    widerrufEmail: "Email address",
    widerrufSending: "Your withdrawal is being sent …",
    widerrufReceived: "Your withdrawal has been received.",
    widerrufReceivedAt: "Time of receipt:",
    widerrufMailSent: "We have sent the confirmation to this address:",
    widerrufMailPending: "The confirmation email is still on its way.",
    widerrufRejected: "Your withdrawal was not accepted.",
    widerrufCheckInput: "Please check your details.",
    widerrufTryLater: "Please try again later.",
    widerrufUnclear: "We did not get a confirmation.",
    widerrufMayHaveArrived: "Your withdrawal may have arrived anyway. Check your inbox before you send it again.",
    widerrufContact: ["You can also reach us at ", WIDERRUF_CONTACT_LINK, "."],
    widerrufUndoTitle: "Undo withdrawal — Hermes by Sundartha",
    widerrufUndoButton: "Undo withdrawal",
    widerrufUndoIntro: "Use the button to undo your withdrawal.",
    widerrufUndoSending: "Your request is being sent …",
    widerrufUndone:
      "This withdrawal has been undone. If you sent more than one, undo each using the link in its email.",
    widerrufUndoEnded: "Your subscription has already ended. You can subscribe again.",
    widerrufUndoInvalid: "This link is not valid.",
    widerrufUndoUnavailable: "This is not possible right now.",

    ...NEUE_TEXTE.en,
  },
  de: {
    skip: "Zum Inhalt springen",
    cookieSettings: "Cookie-Einstellungen",

    ckTitle: "Cookies & Datenschutz",
    ckQuote: "„Dürfen wir Besuche zählen? Nur mit deinem Ja.“",
    ckText: ["Sokrates ", { tag: "a", href: "/datenschutz/", text: "Datenschutz" }],
    ckNecessary: "Notwendig",
    ckNecessaryDesc: "Sprache, Login, diese Auswahl.",
    ckNecessaryAria: "Notwendig — immer aktiv",
    ckStats: "Statistik",
    ckStatsDesc: "Pirsch (Deutschland), ohne Cookies.",
    ckMarketing: "Marketing",
    ckMarketingDesc: "Werbung. Noch nicht aktiv.",
    ckAcceptAll: "Alle akzeptieren",
    ckNecessaryOnly: "Nur notwendige",
    ckSave: "Auswahl speichern",
    ckSettings: "Einstellungen",

    dashNumNone: "Noch keine Nummer zugewiesen",
    dashNumSettingUp: "Deine Nummer wird eingerichtet.",
    dashNumFailed: "Wir konnten deine Nummer nicht einrichten. Wir kümmern uns darum und melden uns bei dir.",

    widerrufTitle: "Vertrag widerrufen — Hermes von Sundartha",
    widerrufIntro: "Hiermit widerrufst du deinen Vertrag mit der Sundartha UG (haftungsbeschränkt).",
    widerrufName: "Name",
    widerrufContract: "Angabe zum Vertrag (z. B. dein Tarif)",
    widerrufEmail: "E-Mail-Adresse",
    widerrufSending: "Dein Widerruf wird gesendet …",
    widerrufReceived: "Dein Widerruf ist eingegangen.",
    widerrufReceivedAt: "Eingang:",
    widerrufMailSent: "Die Bestätigung haben wir an diese Adresse geschickt:",
    widerrufMailPending: "Die E-Mail mit der Bestätigung kommt noch.",
    widerrufRejected: "Dein Widerruf wurde nicht angenommen.",
    widerrufCheckInput: "Bitte prüfe deine Angaben.",
    widerrufTryLater: "Bitte versuche es später noch einmal.",
    widerrufUnclear: "Wir haben keine Bestätigung bekommen.",
    widerrufMayHaveArrived: "Dein Widerruf kann trotzdem angekommen sein. Schau zuerst in dein Postfach, bevor du noch einmal sendest.",
    widerrufContact: ["Du erreichst uns auch unter ", WIDERRUF_CONTACT_LINK, "."],
    widerrufUndoTitle: "Widerruf rückgängig machen — Hermes von Sundartha",
    widerrufUndoButton: "Widerruf rückgängig machen",
    widerrufUndoIntro: "Mit dem Knopf machst du deinen Widerruf rückgängig.",
    widerrufUndoSending: "Deine Anfrage wird gesendet …",
    widerrufUndone:
      "Dieser Widerruf ist rückgängig gemacht. Hast du mehrere abgeschickt, mach jeden über den Link in seiner E-Mail rückgängig.",
    widerrufUndoEnded: "Dein Abo ist schon beendet. Du kannst neu abschließen.",
    widerrufUndoInvalid: "Dieser Link ist ungültig.",
    widerrufUndoUnavailable: "Das ist gerade nicht möglich.",

    ...NEUE_TEXTE.de,
  },
};
