import assert from "node:assert/strict";
import { test } from "node:test";

import { STRINGS, applyStaticTranslations, t } from "../../apps/web/src/lib/i18n.js";
import { PLAN_CATALOG } from "../../apps/web/src/lib/plans.js";

function teilAlsHtml(teil) {
  if (typeof teil === "string") return teil;
  const klasse = teil.className ? ` class="${teil.className}"` : "";
  const ziel = teil.href ? ` href="${teil.href}"` : "";
  return `<${teil.tag}${klasse}${ziel}>${teil.text}</${teil.tag}>`;
}

function alsHtml(wert) {
  return [wert].flat().map(teilAlsHtml).join("");
}

function istLeer(wert) {
  const teile = [wert].flat();
  const text = teile.map((teil) => (typeof teil === "string" ? teil : (teil?.text ?? ""))).join("");
  return text.trim() === "";
}

class Textknoten {
  constructor(text) {
    this.nodeType = 3;
    this.textContent = String(text);
  }
  get outerHTML() {
    return this.textContent;
  }
  cloneNode() {
    return new Textknoten(this.textContent);
  }
  isEqualNode(anderer) {
    return this.outerHTML === anderer?.outerHTML && this.nodeType === anderer.nodeType;
  }
}

class Elementknoten {
  constructor(tag, { attribute = {}, kinder = [] } = {}) {
    this.nodeType = 1;
    this.tag = tag;
    this.attribute = new Map(Object.entries(attribute));
    this.childNodes = kinder;
    this.inhaltswechsel = 0;
  }
  get ownerDocument() {
    return globalThis.document;
  }
  get dataset() {
    return { i18n: this.attribute.get("data-i18n"), i18nAttr: this.attribute.get("data-i18n-attr") };
  }
  get className() {
    return this.attribute.get("class") ?? "";
  }
  set className(wert) {
    this.attribute.set("class", String(wert));
  }
  get textContent() {
    return this.childNodes.map((kind) => kind.textContent).join("");
  }
  set textContent(wert) {
    this.replaceChildren(new Textknoten(wert));
  }
  get innerHTML() {
    return this.childNodes.map((kind) => kind.outerHTML).join("");
  }
  get outerHTML() {
    const sortiert = [...this.attribute].sort();
    const attribute = sortiert.map(([name, wert]) => ` ${name}="${wert}"`).join("");
    return `<${this.tag}${attribute}>${this.innerHTML}</${this.tag}>`;
  }
  getAttribute(name) {
    return this.attribute.get(name) ?? null;
  }
  hasAttribute(name) {
    return this.attribute.has(name);
  }
  setAttribute(name, wert) {
    this.attribute.set(name, String(wert));
  }
  append(...kinder) {
    this.replaceChildren(...this.childNodes, ...kinder);
  }
  replaceChildren(...kinder) {
    this.inhaltswechsel += 1;
    this.childNodes = kinder.map((kind) => (typeof kind === "string" ? new Textknoten(kind) : kind));
  }
  cloneNode() {
    return new Elementknoten(this.tag, {
      attribute: Object.fromEntries(this.attribute),
      kinder: this.childNodes.map((kind) => kind.cloneNode(true)),
    });
  }
  isEqualNode(anderer) {
    return this.outerHTML === anderer?.outerHTML;
  }
}

function seiteMit(...knoten) {
  return {
    querySelectorAll: (auswahl) => {
      const namen = auswahl.split(",").map((teil) => teil.trim().replace(/^\[|\]$/g, ""));
      return knoten.filter((einer) => namen.some((name) => einer.hasAttribute(name)));
    },
  };
}

function mitDokument(testkontext) {
  const vorher = Object.getOwnPropertyDescriptor(globalThis, "document");
  testkontext.after(() => {
    if (vorher) Object.defineProperty(globalThis, "document", vorher);
    else delete globalThis.document;
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    writable: true,
    value: {
      documentElement: { lang: "en" },
      createTextNode: (text) => new Textknoten(text),
      createElement: (tag) => new Elementknoten(tag),
    },
  });
}

const ENGLISCHE_STARTSEITE = {
  skip: "Skip to content",
  navMain: "Main",
  navClose: "Give your AI wings",
  heroTitle: "Give your AI a <em>phone number.</em>",
  heroLead: "Hermes answers calls and handles them for you — so your AI finally has a voice.",
  heroLead2: " It takes messages, books appointments and calls businesses on your behalf.",
  newTab: " (opens in new tab)",
  ideaTitle: "Your AI already writes, plans and searches. <em>Now it can pick up the phone.</em>",
  idea1: "<b>Get a number.</b> A real phone number. Monthly, cancel any time.",
  idea2: "<b>Connect your AI.</b> One tap in Claude. Works with ChatGPT, Gemini and Copilot too.",
  idea3: "<b>Let it answer.</b> It picks up, books and calls for you.",
  usesTitle: "What Hermes <em>does for you.</em>",
  uc1Label: "I · Hermes answers",
  uc1s2n: "“Tell Mara the contract is ready. She can call me back after 4 pm.”",
  uc2Title: "Anna wants a meeting. Hermes books it.",
  uc2s2n: "Wednesday is full, Thursday morning is taken. “Thursday 14:30 instead?”",
  uc3s2n: "“Hi, I'm Hermes, an AI assistant calling for Mara.”",
  uc3p2: "Confirmed",
  uc4s2: "Every call Hermes took or made, in a few lines.",
  dashMeta: "Today · 3 calls",
  pricingTitle: "Two plans, <em>no surprises.</em>",
  pricingLead: "Cancel any month. Running low on minutes? We'll let you know – never an automatic surcharge.",
  perMonth: "per month, incl. VAT",
  rowSummaries: "Call summaries",
  supportPriority: "Priority",
  setupTitle: "Set up in <em>two minutes.</em>",
  chatgptCopies: ", copies the Hermes URL",
  opt1Step2: "ChatGPT: + → “Add custom MCP server”.",
  firstAsk: "Then just ask: “Who called today, and what did they want?”",
  closeTitle: "Give your AI <em>wings.</em>",
  closeText: 'Keep your time for what matters. <em class="serif">Hermes takes the calls.</em>',
  imprint: "Imprint",
  aiNote: "Images and videos are AI-generated.",
};

const ENGLISCHE_COOKIE_KARTE = {
  ckTitle: "Cookies & privacy",
  ckText:
    'Only what the site needs. Analytics or marketing only with your consent. <a href="/legal/privacy">Privacy policy</a>',
  ckNecessaryDesc: "Language choice, login in the customer area and this setting. Always on.",
  ckStats: "Analytics",
  ckAcceptAll: "Accept all",
  ckNecessaryOnly: "Necessary only",
  ckSave: "Save selection",
  ckSettings: "Settings",
};

const BEDIENTEXTE = {
  openMenu: { en: "Open menu", de: "Menü öffnen" },
  closeMenu: { en: "Close menu", de: "Menü schließen" },
  pause: { en: "Pause video: ", de: "Video pausieren: " },
  play: { en: "Play video: ", de: "Video abspielen: " },
  useCases: { en: "Use cases", de: "Anwendungsfälle" },
  setupOptions: { en: "Ways to set up", de: "Wege zur Einrichtung" },
  copied: { en: "Copied", de: "Kopiert" },
  copyFailed: { en: "Copy failed", de: "Kopieren fehlgeschlagen" },
  selectCopy: { en: "Select and copy", de: "Markieren und kopieren" },
  liveOk: { en: "Copied to clipboard", de: "In die Zwischenablage kopiert" },
  liveFail: {
    en: "Copy failed. Select the text and copy it manually.",
    de: "Kopieren hat nicht geklappt. Markier den Text und kopier ihn selbst.",
  },
  pageTitle: {
    en: "Hermes — Give your AI a phone number",
    de: "Hermes — Gib deiner KI eine Telefonnummer",
  },
};

test("Wörterbuch: jeder deutsche Text hat einen nicht leeren englischen Text", () => {
  const ohneEnglisch = Object.keys(STRINGS.de).filter(
    (key) => !Object.hasOwn(STRINGS.en, key) || istLeer(STRINGS.en[key]),
  );
  assert.deepEqual(ohneEnglisch, [], "diese Schlüssel aus STRINGS.de haben keinen englischen Text");
});

test("Startseite: englische Texte kommen wortgleich mit Auszeichnung und Leerzeichen über t(key, \"en\")", () => {
  for (const [key, erwartet] of Object.entries(ENGLISCHE_STARTSEITE)) {
    assert.equal(alsHtml(t(key, "en")), erwartet, `t("${key}", "en") soll der englische Text der Startseite sein`);
  }
});

test("Cookie-Karte: englische Texte kommen wortgleich über t(key, \"en\")", () => {
  for (const [key, erwartet] of Object.entries(ENGLISCHE_COOKIE_KARTE)) {
    assert.equal(alsHtml(t(key, "en")), erwartet, `t("${key}", "en") soll der englische Text der Cookie-Karte sein`);
  }
});

test("Startseite: jeder Tarif hat seinen englischen Wählen-Knopf", () => {
  for (const plan of PLAN_CATALOG) {
    assert.equal(
      alsHtml(t(`choose_${plan.slug}`, "en")),
      `Choose<span class="hidem"> ${plan.name}</span>`,
      `der Knopf für ${plan.name} soll auf Englisch „Choose ${plan.name}“ heißen`,
    );
    assert.equal(t(`chooseAria_${plan.slug}`, "en"), `Choose ${plan.name}`);
  }
});

test("Startseite: Menü-, Video- und Kopiertexte und der Seitentitel stehen in beiden Sprachen im Wörterbuch", () => {
  for (const [key, { en, de }] of Object.entries(BEDIENTEXTE)) {
    assert.equal(t(key, "en"), en, `t("${key}", "en") soll „${en}“ sein`);
    assert.equal(t(key, "de"), de, `t("${key}", "de") soll „${de}“ sein`);
  }
});

test("Einsetzen: Text- und Listenwerte folgen der übergebenen Sprache, auch beim Zurückschalten", (testkontext) => {
  mitDokument(testkontext);
  const link = new Elementknoten("a", { attribute: { "data-i18n": "skip" } });
  const titel = new Elementknoten("h1", { attribute: { "data-i18n": "heroTitle" } });
  const cookieText = new Elementknoten("p", { attribute: { "data-i18n": "ckText" } });
  const schluss = new Elementknoten("p", { attribute: { "data-i18n": "closeText" } });
  const seite = seiteMit(link, titel, cookieText, schluss);

  applyStaticTranslations(seite, "de");
  assert.equal(link.innerHTML, "Zum Inhalt springen", "der Textwert soll auf Deutsch eingesetzt sein");
  assert.equal(titel.innerHTML, "Gib deiner KI eine <em>Telefon­nummer.</em>");
  assert.match(cookieText.innerHTML, /<a href="\/datenschutz">Datenschutz<\/a>$/);
  assert.match(schluss.innerHTML, /<em class="serif">Hermes übernimmt die Anrufe\.<\/em>$/);

  applyStaticTranslations(seite, "en");
  assert.equal(link.innerHTML, "Skip to content");
  assert.equal(titel.innerHTML, "Give your AI a <em>phone number.</em>");
  assert.match(cookieText.innerHTML, /<a href="\/legal\/privacy">Privacy policy<\/a>$/);
  assert.match(schluss.innerHTML, /<em class="serif">Hermes takes the calls\.<\/em>$/);
});

test("Einsetzen: mehrere Attribute je Knoten werden in der übergebenen Sprache gesetzt", (testkontext) => {
  mitDokument(testkontext);
  const bild = new Elementknoten("img", { attribute: { "data-i18n-attr": "alt:statueAlt; title:language" } });

  applyStaticTranslations(seiteMit(bild), "de");
  assert.equal(
    bild.getAttribute("alt"),
    "Eine Marmorstatue des Hermes in einem Museumssaal",
    "das erste Attribut soll auf Deutsch gesetzt sein",
  );
  assert.equal(bild.getAttribute("title"), "Sprache");

  applyStaticTranslations(seiteMit(bild), "en");
  assert.equal(bild.getAttribute("alt"), "A marble statue of Hermes in a museum gallery");
  assert.equal(bild.getAttribute("title"), "Language");
});

test("Einsetzen: Knoten mit gleichem Inhalt bleiben unverändert", (testkontext) => {
  mitDokument(testkontext);
  const knopf = new Elementknoten("a", {
    attribute: { "data-i18n": "signIn" },
    kinder: [new Textknoten("Sign in")],
  });
  const titel = new Elementknoten("h1", {
    attribute: { "data-i18n": "heroTitle" },
    kinder: [
      new Textknoten("Give your AI a "),
      new Elementknoten("em", { kinder: [new Textknoten("phone number.")] }),
    ],
  });

  applyStaticTranslations(seiteMit(knopf, titel), "en");
  assert.equal(knopf.inhaltswechsel, 0, "ein Knoten mit gleichem Text soll nicht neu geschrieben werden");
  assert.equal(titel.inhaltswechsel, 0, "ein Knoten mit gleichem Listenwert soll nicht neu geschrieben werden");
});
