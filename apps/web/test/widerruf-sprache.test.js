import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  WITHDRAW_PAGES,
  chooseLanguage,
  fieldsOf,
  fill,
  hangUp,
  isLocked,
  isShown,
  json,
  languageButtons,
  neverAnswer,
  openPage,
  sendButton,
  sentTo,
  startSite,
  textOf,
  until,
  valuesOf,
  visibleForm,
} from "./widerruf-seite.js";

const RECEIVED_AT = "24 December 2026, 15:10 (German time)";
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVICE_UNAVAILABLE = 503;
const DEADLINE_MS = 30_000;
const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 360, height: 740 },
];
const TEXT_NODE = 3;
const LEGAL_PATHS = new Set(["/legal/imprint", "/legal/privacy", "/legal/terms", "/impressum", "/datenschutz", "/agb"]);
const SAME_IN_BOTH_LANGUAGES = /^(Hermes|by Sundartha|© \d+ Sundartha|Support|Name|Marketing|EN|DE|\P{L}*)$/u;
const INPUT = Object.freeze({ name: "Erika Beispiel", vertrag: "Hermes Starter", email: "erika@example.com" });

const PAGE_IN = {
  en: {
    htmlLang: "en",
    titleNamesWithdrawal: true,
    submit: "Confirm withdrawal",
    pressed: ["EN"],
  },
  de: {
    htmlLang: "de",
    titleNamesWithdrawal: true,
    submit: "Widerruf bestätigen",
    pressed: ["DE"],
  },
};
const TITLE = { en: /withdraw/i, de: /widerruf/i };
const GERMAN_LEGAL_LINKS = { Impressum: "/impressum", Datenschutz: "/datenschutz", AGB: "/agb" };
const GERMAN_TEXTS = ["Preise", "Anmelden", "Kontakt", "Cookie-Einstellungen", "Alle akzeptieren", "Nur notwendige"];
const FRAME_OF = {
  "/widerruf": {
    en: {
      legalLinks: { Imprint: "/legal/imprint", Privacy: "/legal/privacy", Terms: "/legal/terms" },
      menuButton: { closed: "Open menu", open: "Close menu" },
      texts: ["Pricing", "Log in", "Contact", "Cookie settings", "Accept all", "Necessary only"],
    },
    de: {
      legalLinks: GERMAN_LEGAL_LINKS,
      menuButton: { closed: "Menü öffnen", open: "Menü schließen" },
      texts: GERMAN_TEXTS,
    },
  },
  "/neu/widerruf": {
    en: {
      legalLinks: { Imprint: "/impressum", Privacy: "/datenschutz", Terms: "/agb" },
      menuButton: null,
      texts: ["Pricing", "Sign in", "Contact", "Cookie settings", "Accept all", "Necessary only"],
    },
    de: { legalLinks: GERMAN_LEGAL_LINKS, menuButton: null, texts: GERMAN_TEXTS },
  },
};

const GERMAN = /\b(dein|deine|du|wir|bitte|nicht|noch|eingang|eingegangen|widerruf|bestätigung)\b/i;
const SENDING = /being sent/i;
const RECEIVED = /\breceived\b/i;
const MAIL_STILL_COMING = /email[^.]*\bstill\b|\bstill\b[^.]*email/i;
const REJECTED = /not accepted/i;
const CHECK_INPUT = /check/i;
const TRY_LATER = /later/i;
const NO_CONFIRMATION = /\b(no|not)\b[^.]*confirmation/i;
const MAY_HAVE_ARRIVED = /\bmay\b[^.]*arrived/i;
const LOOK_IN_INBOX = /inbox/i;
const GERMAN_SENDING = /wird\b[^.]*\bgesendet/i;
const GERMAN_REJECTED = /nicht angenommen/i;

let site;

before(async () => {
  site = await startSite(".widerruf-sprache-");
});

after(async () => {
  await site?.close();
});

beforeEach(() => {
  site.gateway.requests.length = 0;
  site.gateway.answer = neverAnswer;
});

async function openAt(path, { options, run }) {
  const page = await openPage(site, path, options);
  try {
    page.text = () => textOf(page.window, page.main);
    await run(page);
  } finally {
    await page.window.happyDOM.close();
  }
}

function onEachPage(behaviour, run) {
  for (const { form } of WITHDRAW_PAGES) {
    const withPage = (options, check) => openAt(form, { options, run: check });
    test(`${form}: ${behaviour}`, () => run(withPage, FRAME_OF[form]));
  }
}

function menuButtonNames({ document }) {
  const button = document.querySelector("header button[aria-expanded]");
  if (!button) return null;
  const closed = button.getAttribute("aria-label");
  button.click();
  const open = button.getAttribute("aria-label");
  button.click();
  assert.equal(button.getAttribute("aria-label"), closed, "der Menüknopf heißt nach dem Schließen anders als vorher");
  return { closed, open };
}

function languageState(page, lang) {
  const { window, document } = page;
  const links = [...document.querySelectorAll("footer a")].filter((link) => LEGAL_PATHS.has(link.getAttribute("href")));
  return {
    htmlLang: document.documentElement.lang,
    titleNamesWithdrawal: TITLE[lang].test(document.title),
    submit: textOf(window, sendButton(page)),
    legalLinks: Object.fromEntries(links.map((link) => [textOf(window, link), link.getAttribute("href")])),
    pressed: languageButtons(page)
      .filter((button) => button.getAttribute("aria-pressed") === "true")
      .map((button) => button.textContent.trim()),
    menuButton: menuButtonNames(page),
  };
}

function shownTexts(window, node) {
  if (node.nodeType === TEXT_NODE) return [node.data];
  if (!node.matches || node.matches("script, style, noscript, template") || !isShown(window, node)) return [];
  const names = ["aria-label", "placeholder", "title", "alt"].map((name) => node.getAttribute(name) ?? "");
  return [...names, ...[...node.childNodes].flatMap((child) => shownTexts(window, child))];
}

function allTexts({ window, document }) {
  const texts = new Set([document.title]);
  const menuButton = document.querySelector("header button[aria-expanded]");
  for (const viewport of VIEWPORTS) {
    window.happyDOM.setViewport(viewport);
    menuButton?.click();
    document.querySelector("[data-consent-open]").click();
    if (menuButton?.getAttribute("aria-expanded") === "false") menuButton.click();
    for (const text of shownTexts(window, document.body)) texts.add(text.replace(/\s+/g, " ").trim());
    menuButton?.click();
  }
  return texts;
}

function assertPageIn(lang, page, frame) {
  const { legalLinks, menuButton, texts: frameTexts } = frame[lang];
  assert.deepEqual(languageState(page, lang), { ...PAGE_IN[lang], legalLinks, menuButton });
  const texts = allTexts(page);
  const missing = frameTexts.filter((text) => !texts.has(text));
  assert.deepEqual(missing, [], `auf der Seite fehlen Texte in der Sprache ${lang}`);
  return texts;
}

function assertNothingUntranslated(english, german) {
  const same = [...english].filter((text) => german.has(text) && !SAME_IN_BOTH_LANGUAGES.test(text));
  assert.deepEqual(same, [], "diese Texte stehen auf der deutschen und der englischen Seite gleich da");
}

async function submit(page) {
  fill(page, INPUT);
  sendButton(page).click();
  await until("Anfrage an den Server", () => sentTo(site).length > 0);
}

async function untilAnswered(page) {
  await until(
    "Ergebnis auf der Seite",
    () => ![SENDING, GERMAN_SENDING].some((notice) => notice.test(page.text())) && (!visibleForm(page) || !isLocked(sendButton(page))),
  );
}

onEachPage("Die Seite erscheint ohne gespeicherte Wahl ganz in der Browsersprache, samt Leiste, Fuß und Cookie-Karte", async (withPage, frame) => {
  const texts = {};
  for (const [lang, browserLanguage] of [["en", "en-US"], ["de", "de-DE"]]) {
    await withPage({ lang: null, browserLanguage }, async (page) => {
      texts[lang] = assertPageIn(lang, page, frame);
    });
  }
  assertNothingUntranslated(texts.en, texts.de);
});

onEachPage("EN und DE im Fuß schalten die ganze Seite um, und Eingetipptes bleibt stehen", async (withPage, frame) => {
  await withPage({ lang: null, browserLanguage: "de-DE" }, async (page) => {
    fill(page, INPUT);
    const texts = {};
    for (const lang of ["en", "de", "en"]) {
      chooseLanguage(page, lang);
      texts[lang] = assertPageIn(lang, page, frame);
      assert.deepEqual(valuesOf(page), INPUT, `nach dem Wechsel auf ${lang.toUpperCase()} fehlen Eingaben`);
    }
    assertNothingUntranslated(texts.en, texts.de);
  });
});

for (const [from, to, browserLanguage] of [["de", "en", "de-DE"], ["en", "de", "en-US"]]) {
  onEachPage(`Wer von ${from.toUpperCase()} auf ${to.toUpperCase()} umschaltet und absendet, bekommt die Bestätigung in der Sprache ${to}`, async (withPage) => {
    await withPage({ lang: null, browserLanguage }, async (page) => {
      chooseLanguage(page, to);
      await submit(page);
      const [{ body }] = sentTo(site);
      assert.deepEqual(Object.fromEntries(new URLSearchParams(body)), { ...INPUT, sprache: to });
    });
  });
}

for (const [situation, answer, expected, forbidden] of [
  ["Eingang und verschickte E-Mail", json(HTTP_OK, { receivedAt: RECEIVED_AT, confirmationSent: true }), [RECEIVED], [MAIL_STILL_COMING]],
  ["Eingang und ausstehende E-Mail", json(HTTP_OK, { receivedAt: RECEIVED_AT, confirmationSent: false }), [RECEIVED, MAIL_STILL_COMING], []],
  ["Ablehnung mit 400", json(HTTP_BAD_REQUEST, { error: "invalid_input" }), [REJECTED, CHECK_INPUT], [RECEIVED]],
  ["Ablehnung mit 429", json(HTTP_TOO_MANY_REQUESTS, { error: "rate_limited" }), [REJECTED, TRY_LATER], [RECEIVED]],
  ["Ablehnung mit 503", json(HTTP_SERVICE_UNAVAILABLE, { error: "not_saved" }), [REJECTED, TRY_LATER], [RECEIVED]],
  ["unklarer Ausgang nach Verbindungsabbruch", hangUp, [NO_CONFIRMATION, MAY_HAVE_ARRIVED, LOOK_IN_INBOX], [RECEIVED, REJECTED]],
]) {
  onEachPage(`Auf Englisch: ${situation} steht englisch da`, async (withPage) => {
    await withPage({ lang: "en", browserLanguage: "de-DE" }, async (page) => {
      site.gateway.answer = answer;
      await submit(page);
      await untilAnswered(page);
      const text = page.text();
      for (const pattern of expected) assert.match(text, pattern);
      for (const pattern of forbidden) assert.doesNotMatch(text, pattern);
      assert.doesNotMatch(text, GERMAN, "auf der englischen Seite steht deutscher Text");
      const received = expected.includes(RECEIVED);
      assert.equal(text.includes(RECEIVED_AT), received, `Eingangszeit: ${text}`);
      assert.equal(fieldsOf(page).length === 0, received, "das Formular verschwindet genau dann, wenn der Widerruf eingegangen ist");
    });
  });
}

onEachPage("Auf Englisch: „wird gesendet“ und der unklare Ausgang nach 30 Sekunden stehen englisch da", async (withPage) => {
  await withPage({ lang: "en", browserLanguage: "de-DE" }, async (page) => {
    await submit(page);
    await until("englischer Hinweis, dass gesendet wird", () => SENDING.test(page.text()));
    assert.doesNotMatch(page.text(), GERMAN, "auf der englischen Seite steht deutscher Text");
    page.advance(DEADLINE_MS);
    await untilAnswered(page);
    for (const pattern of [NO_CONFIRMATION, MAY_HAVE_ARRIVED, LOOK_IN_INBOX]) assert.match(page.text(), pattern);
    assert.doesNotMatch(page.text(), GERMAN, "auf der englischen Seite steht deutscher Text");
  });
});

onEachPage("Schaltet jemand während des Sendens oder danach um, wechseln Hinweis und Ergebnis mit", async (withPage) => {
  await withPage({ lang: "en" }, async (page) => {
    let respond;
    site.gateway.answer = (res) => {
      respond = () => json(HTTP_BAD_REQUEST, { error: "invalid_input" })(res);
    };
    await submit(page);
    await until("englischer Hinweis, dass gesendet wird", () => SENDING.test(page.text()));
    chooseLanguage(page, "de");
    assert.match(page.text(), GERMAN_SENDING);
    respond();
    await untilAnswered(page);
    assert.match(page.text(), GERMAN_REJECTED);
    chooseLanguage(page, "en");
    assert.match(page.text(), REJECTED);
    assert.doesNotMatch(page.text(), GERMAN, "nach dem Wechsel auf Englisch steht noch deutscher Text da");
  });
});

test("Die übrigen Unterseiten behalten ihre Sprache und haben keine Umschaltknöpfe, auch wenn eine andere Sprache gewählt ist", async () => {
  for (const [path, own, chosen] of [
    ["/kuendigen", "de", "en"],
    ["/agb", "de", "en"],
    ["/datenschutz", "de", "en"],
    ["/impressum", "de", "en"],
    ["/support", "en", "de"],
    ["/registrieren", "en", "de"],
    ["/legal/terms", "en", "de"],
    ["/legal/privacy", "en", "de"],
    ["/legal/imprint", "en", "de"],
  ]) {
    let delivered;
    const readDelivered = ({ document }) => {
      delivered = { title: document.title, text: document.body.textContent };
    };
    await openAt(path, { options: { scripts: false }, run: readDelivered });
    const assertUnchanged = (page) => {
      const { document } = page;
      assert.equal(document.documentElement.lang, own, path);
      assert.deepEqual({ title: document.title, text: document.body.textContent }, delivered, `${path} hat die Sprache gewechselt`);
      assert.equal(languageButtons(page).length, 0, `${path} hat Umschaltknöpfe`);
    };
    await openAt(path, { options: { lang: chosen }, run: assertUnchanged });
  }
});
