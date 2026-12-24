import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { findChrome, gatewayCsp, serveSite, startBrowser } from "./neue-seite-im-browser.js";

const GATEWAY = "https://app.sundartha.com";
const LOGIN_TARGET = `${GATEWAY}/auth/login`;
const PAGE = "/neu/app";
const PAGE_BEFORE = "/neu/404";
const PAYMENT_PATH = "/app/bezahlen";
const STATE_PATH = "/api/self-service/state";
const HELP_TARGET = "mailto:kontakt@sundartha.com";
const CANCEL_WITHOUT_LOGIN = "/kuendigen";
const CANCEL_IN_ACCOUNT = `${PAYMENT_PATH}#kuendigen`;

const NUMBER = "+14155550123";
const NUMBER_SHOWN = "+1 415 555 0123";
const EMAIL = "kunde@example.com";
const LONG_EMAIL = "katharina.mustermann-schulze@beispielunternehmen.example";

const SMALL_PHONE = Object.freeze({ width: 320, height: 640 });
const PHONE = Object.freeze({ width: 390, height: 844 });
const DESKTOP = Object.freeze({ width: 1280, height: 800 });
const BROWSER_LANGUAGE = Object.freeze({ de: "de-DE", en: "en-US" });
const SMALLEST_TOUCH_HEIGHT = 44;
const HALF = 0.5;
const PERIOD_END_S = 1_800_000_000;
const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;

const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";

const ANSWERS = "Hermes geht ran, wenn hier jemand anruft.";
const COPIED = "Kopiert";
const SIGN_IN = "Melde dich an";

const FOOTER = {
  de: {
    help: "Hilfe",
    invoices: "Rechnungen",
    legal: { AGB: "/agb", Datenschutz: "/datenschutz", Impressum: "/impressum" },
    cancel: "Verträge hier kündigen",
    withdraw: "Vertrag widerrufen",
  },
  en: {
    help: "Help",
    invoices: "Invoices",
    legal: { Terms: "/legal/terms", Privacy: "/legal/privacy", Imprint: "/legal/imprint" },
    cancel: "Cancel contracts here",
    withdraw: "Withdraw from contract",
  },
};

const SAME_IN_BOTH_LANGUAGES = [NUMBER_SHOWN, EMAIL, "DE", "EN", "Hermes"];

function json(status, body) {
  return { status, type: "application/json", body: JSON.stringify(body) };
}

function account({ zustand = "aktiv", number = NUMBER, accountEmail = EMAIL } = {}) {
  const booked = zustand === "aktiv" || zustand === "zahlung_offen";
  return json(HTTP_OK, {
    accountEmail,
    privateNumber: "",
    agent: { number, numberStatus: number ? "active" : "none", numberStatusText: "" },
    subscription: {
      planSlug: booked ? "business" : null,
      currentPeriodEnd: booked ? PERIOD_END_S : null,
      cancelAtPeriodEnd: false,
      zustand,
    },
    quota: booked ? { includedMinutes: 120, usedMinutes: 47, remainingMinutes: 73, exhausted: false } : null,
    calls: [],
  });
}

const signedOut = () => json(HTTP_UNAUTHORIZED, { error: "unauthorized" });
const notActivated = () => json(HTTP_FORBIDDEN, { error: "tenant_not_active" });

function oneLine(text) {
  return text.replace(/\s+/g, " ").trim();
}

function shownTexts() {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) {
    const text = oneLine(walker.currentNode.data);
    const parent = walker.currentNode.parentElement;
    if (text && !parent.closest("script, style, noscript") && isShown(parent)) texts.push(text);
  }
  return texts;
}

function isShown(element) {
  if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  const box = element.getBoundingClientRect();
  return box.width > 0 && box.height > 0;
}

function boxOf(element) {
  const { top, bottom, left, right, height } = element.getBoundingClientRect();
  return { top, bottom, left, right, height };
}

function shownElements(selector) {
  return [...document.querySelectorAll(selector)].filter(isShown).map((element) => ({
    text: oneLine(element.innerText),
    href: element.href ?? null,
    label: element.getAttribute("aria-label"),
    ...boxOf(element),
  }));
}

function boxOfText(wanted) {
  const holders = [...document.body.querySelectorAll("*")].filter((element) => isShown(element) && oneLine(element.textContent).includes(wanted));
  return holders.length ? boxOf(holders.at(-1)) : null;
}

function isAccountAreaShown() {
  return /\bkopieren\b|\bcopy\b|nummer deines assistenten|your assistant.s number/i.test(shownTexts().join(" "));
}

function whatIsShown(number) {
  return {
    lang: document.documentElement.lang,
    title: document.title,
    path: location.pathname,
    texts: shownTexts(),
    area: isAccountAreaShown(),
    number: boxOfText(number),
    links: shownElements("a[href]"),
    footerLinks: shownElements("footer a[href]"),
    buttons: shownElements("button"),
    scrollWidth: document.documentElement.scrollWidth,
    viewport: { width: innerWidth, height: innerHeight },
    robots: document.querySelector('meta[name="robots"]')?.content ?? null,
  };
}

const IN_PAGE = [oneLine, shownTexts, isShown, boxOf, shownElements, boxOfText, isAccountAreaShown, whatIsShown].map(String).join("\n");
const SHOWN = `(() => { ${IN_PAGE}; return whatIsShown(${JSON.stringify(NUMBER_SHOWN)}); })()`;

const AREA_SEEN = "bereichGesehen";
const WATCH_FOR_ACCOUNT_AREA = `if (location.pathname.startsWith("${PAGE}")) {
  ${IN_PAGE}
  const look = () => {
    if (document.body && isAccountAreaShown()) sessionStorage.setItem("${AREA_SEEN}", "ja");
  };
  const lookEveryFrame = () => {
    look();
    requestAnimationFrame(lookEveryFrame);
  };
  requestAnimationFrame(lookEveryFrame);
  addEventListener("pagehide", look);
}`;

const RECORD_COPIED = `window.__kopiert = [];
const copiedBySelection = () => {
  const field = document.activeElement;
  if (field && typeof field.selectionStart === "number") return field.value.slice(field.selectionStart, field.selectionEnd);
  return String(getSelection());
};`;
const setClipboard = (value) => `Object.defineProperty(Navigator.prototype, "clipboard", { configurable: true, get: () => (${value}) });`;
const CLIPBOARD_ALLOWED = `${RECORD_COPIED}
${setClipboard("{ writeText: async (text) => { window.__kopiert.push(text); } }")}`;
const CLIPBOARD_MISSING = `${RECORD_COPIED}
${setClipboard("undefined")}
document.execCommand = () => { window.__kopiert.push(copiedBySelection()); return true; };`;
const CLIPBOARD_REFUSED = `${RECORD_COPIED}
${setClipboard('{ writeText: async () => { throw new DOMException("denied", "NotAllowedError"); } }')}
document.execCommand = () => false;`;

const CLICK_COPY = `(() => {
  const button = [...document.querySelectorAll("button")].find((candidate) => candidate.checkVisibility() && /kopieren/i.test(candidate.innerText));
  button?.click();
  return Boolean(button);
})()`;

function clickLanguage(label) {
  return `(() => {
    const button = [...document.querySelectorAll("footer button")].find((candidate) => candidate.checkVisibility() && candidate.innerText.trim() === "${label}");
    button?.click();
    return Boolean(button);
  })()`;
}

function textIsShown(text) {
  return `(() => { ${IN_PAGE}; return shownTexts().join(" ").includes(${JSON.stringify(text)}); })()`;
}

function linkIsShown(href) {
  return `(() => { ${IN_PAGE}; return shownElements("a[href]").some((link) => link.href === ${JSON.stringify(href)}); })()`;
}

const VIEWS = [
  { name: "angemeldet mit Nummer", reply: account, ready: textIsShown(NUMBER_SHOWN) },
  { name: "nicht angemeldet", reply: signedOut, ready: linkIsShown(LOGIN_TARGET) },
];

function linkNamed(links, label) {
  return links.find((link) => link.text.toLowerCase() === label.toLowerCase());
}

function assertFooterLink(seen, label, href) {
  const link = linkNamed(seen.footerLinks, label);
  assert.ok(link, `Fuß: kein sichtbarer Verweis „${label}“ (gesehen: ${seen.footerLinks.map((one) => one.text).join(" | ")})`);
  assert.equal(link.href, href, `Fuß: „${label}“ führt auf ${link.href} statt auf ${href}`);
  return link;
}

function onSameLine(one, other) {
  const middleIn = ({ top, bottom }, inner) => inner.top + inner.height * HALF > top && inner.top + inner.height * HALF < bottom;
  return middleIn(one, other) || middleIn(other, one);
}

function assertFooter(seen, { origin, lang, cancelTarget }) {
  const words = FOOTER[lang];
  const ordinary = [
    assertFooterLink(seen, words.help, HELP_TARGET),
    assertFooterLink(seen, words.invoices, `${origin}${PAYMENT_PATH}`),
    ...Object.entries(words.legal).map(([label, path]) => assertFooterLink(seen, label, `${origin}${path}`)),
  ];
  const legalRights = [
    assertFooterLink(seen, words.cancel, `${origin}${cancelTarget}`),
    assertFooterLink(seen, words.withdraw, `${origin}/widerruf`),
  ];
  for (const right of legalRights) {
    const neighbour = ordinary.find((link) => onSameLine(link, right));
    assert.equal(neighbour, undefined, `Fuß: „${right.text}“ steht in einer Zeile mit „${neighbour?.text}“ statt für sich`);
  }
  for (const label of ["DE", "EN"]) assert.ok(linkNamed(seen.buttons, label), `Fuß: kein Knopf „${label}“`);
}

function assertTranslated(seen, other) {
  const everything = ({ title, texts, buttons, links }) => [title, ...texts, ...[...buttons, ...links].map(({ label }) => label).filter(Boolean)];
  const before = new Set(everything(other));
  const untranslated = everything(seen).filter((text) => /\p{L}/u.test(text) && before.has(text) && !SAME_IN_BOTH_LANGUAGES.includes(text));
  assert.deepEqual(untranslated, [], `Diese Texte stehen auf „${other.lang}“ und „${seen.lang}“ gleich da, sind also nicht übersetzt`);
}

let site;
let server;
let browser;
let answerState;

const PAYMENT_PAGE = { status: HTTP_OK, type: "text/html; charset=utf-8", body: "<!doctype html><title>Bezahlen</title><p>Bezahlen</p>" };

function respond({ path }) {
  if (path === STATE_PATH) return answerState();
  if (path === PAYMENT_PATH) return PAYMENT_PAGE;
  if (path.startsWith("/api/") || path.startsWith("/auth/")) return json(HTTP_NOT_FOUND, { error: "not_found" });
  return null;
}

async function withTab({ size = DESKTOP, lang = "de", beforeScripts, reply = account }, check) {
  answerState = reply;
  const tab = await browser.openTab({ ...size, browserLanguage: BROWSER_LANGUAGE[lang], beforeScripts });
  try {
    await check(tab);
  } finally {
    await tab.close();
  }
}

async function openPage(tab) {
  assert.equal(await tab.open(PAGE), HTTP_OK, `Die gebaute Website hat keine Seite ${PAGE}`);
}

async function lookWhen(tab, what, condition) {
  await tab.until(what, condition);
  await tab.settle();
  return tab.evaluate(SHOWN);
}

async function openWithNumber(tab) {
  await openPage(tab);
  return lookWhen(tab, `Die Nummer steht als „${NUMBER_SHOWN}“ da`, textIsShown(NUMBER_SHOWN));
}

function numberTests() {
  for (const [name, size] of [["390 px", PHONE], ["1280 px", DESKTOP]]) {
    test(`${name}: Ein Kunde mit Abo sieht oben seine Nummer und seine E-Mail`, async () => {
      await withTab({ size }, async (tab) => {
        const seen = await openWithNumber(tab);
        assert.ok(seen.number.top >= 0 && seen.number.bottom <= seen.viewport.height, "Die Nummer ist ohne Scrollen nicht zu sehen");
        assert.ok(seen.texts.includes(EMAIL), `Die E-Mail des Kontos fehlt (gesehen: ${seen.texts.join(" | ")})`);
        assert.ok(seen.area, "Bei der Nummer fehlen Überschrift und Kopierknopf");
        assert.equal(seen.path, PAGE);
      });
    });
  }

  test("Unter der Nummer eines laufenden Abos steht, dass Hermes rangeht", async () => {
    await withTab({}, async (tab) => {
      await openWithNumber(tab);
      const seen = await lookWhen(tab, `„${ANSWERS}“ steht da`, textIsShown(ANSWERS));
      const sentence = await tab.evaluate(`(() => { ${IN_PAGE}; return boxOfText(${JSON.stringify(ANSWERS)}); })()`);
      assert.ok(sentence.top >= seen.number.top, "Der Satz steht über der Nummer statt darunter");
    });
  });

  test("Ein Konto ohne E-Mail zeigt an ihrer Stelle nichts, auch keinen Beispielwert", async () => {
    await withTab({ reply: () => account({ accountEmail: null }) }, async (tab) => {
      const { texts } = await openWithNumber(tab);
      assert.deepEqual(texts.filter((text) => /@|\bnull\b|undefined/.test(text)), []);
    });
  });
}

function copyTests() {
  for (const [name, clipboard] of [["", CLIPBOARD_ALLOWED], [", auch in einem Browser ohne navigator.clipboard", CLIPBOARD_MISSING]]) {
    test(`Kopieren legt die Nummer ohne Leerzeichen in die Zwischenablage und sagt „Kopiert“${name}`, async () => {
      await withTab({ beforeScripts: [clipboard] }, async (tab) => {
        await openWithNumber(tab);
        assert.ok(await tab.evaluate(CLICK_COPY), "Bei der Nummer ist kein Knopf „Kopieren“ zu sehen");
        await tab.until("Die Seite sagt „Kopiert“", textIsShown(COPIED));
        assert.deepEqual(await tab.evaluate("window.__kopiert"), [NUMBER]);
      });
    });
  }

  test("Verweigert der Browser das Kopieren, ist die Nummer markiert, und die Seite sagt das statt „Kopiert“", async () => {
    await withTab({ beforeScripts: [CLIPBOARD_REFUSED] }, async (tab) => {
      await openWithNumber(tab);
      assert.ok(await tab.evaluate(CLICK_COPY), "Bei der Nummer ist kein Knopf „Kopieren“ zu sehen");
      const seen = await lookWhen(tab, "Die Seite sagt, dass die Nummer markiert ist", `(() => { ${IN_PAGE}; return /markiert/i.test(shownTexts().join(" ")); })()`);
      assert.ok(!seen.texts.join(" ").includes(COPIED), "Die Seite sagt „Kopiert“, obwohl nichts kopiert wurde");
      assert.equal((await tab.evaluate("String(getSelection())")).replace(/\s/g, ""), NUMBER, "Die Nummer ist nicht markiert");
    });
  });
}

function redirectTests() {
  for (const [name, reply] of [
    ["Konto nicht freigeschaltet (403)", notActivated],
    ["Abo beendet, keine Nummer", () => account({ zustand: "beendet", number: "" })],
    ["nie gebucht, keine Nummer", () => account({ zustand: "ohne_abo", number: "" })],
  ]) {
    test(`${name}: Der Kunde kommt zu /app/bezahlen, ohne einen leeren Bereich zu sehen, und „Zurück“ führt auf die Seite davor`, async () => {
      await withTab({ size: PHONE, beforeScripts: [WATCH_FOR_ACCOUNT_AREA] }, async (tab) => {
        const state = Promise.withResolvers();
        answerState = () => state.promise;
        try {
          await tab.open(PAGE_BEFORE);
          await openPage(tab);
        } finally {
          state.resolve(reply());
        }
        await tab.until(`Der Browser steht auf ${PAYMENT_PATH}`, `location.href === "${server.origin}${PAYMENT_PATH}" && document.readyState === "complete"`);
        assert.equal(await tab.evaluate(`sessionStorage.getItem("${AREA_SEEN}")`), null, "Vor der Weiterleitung war ein leerer Kundenbereich zu sehen");
        const [, ...visited] = await tab.visited();
        assert.deepEqual(visited, [`${server.origin}${PAGE_BEFORE}`, `${server.origin}${PAYMENT_PATH}`], "„Zurück“ führt nicht auf die Seite vor dem Kundenbereich");
      });
    });
  }
}

function accessTests() {
  test("Wer ohne Abo eine Nummer hat, bleibt in seinem Bereich, und die Seite verspricht nicht, dass Hermes rangeht", async () => {
    await withTab({ reply: () => account({ zustand: "ohne_abo" }) }, async (tab) => {
      const seen = await openWithNumber(tab);
      assert.ok(!seen.texts.join(" ").includes(ANSWERS), `Ohne Abo steht „${ANSWERS}“ da`);
      assert.equal(seen.path, PAGE);
      assert.deepEqual(tab.requests.filter((url) => new URL(url).pathname === PAYMENT_PATH), [], "Der Browser wurde zum Bezahlen geschickt");
    });
  });

  test("Wer nicht angemeldet ist, sieht „Melde dich an“ mit dem Weg zur Anmeldung und keinen Kundenbereich", async () => {
    await withTab({ reply: signedOut }, async (tab) => {
      await openPage(tab);
      const seen = await lookWhen(tab, `Ein Verweis auf ${LOGIN_TARGET} ist zu sehen`, linkIsShown(LOGIN_TARGET));
      assert.ok(seen.texts.join(" ").includes(SIGN_IN), `„${SIGN_IN}“ fehlt (gesehen: ${seen.texts.join(" | ")})`);
      assert.equal(seen.area, false, "Ohne Anmeldung ist der Kundenbereich zu sehen");
    });
  });
}

function footerTests() {
  for (const { name, reply, ready, cancelTarget } of [
    { name: "nicht angemeldet", reply: signedOut, ready: linkIsShown(LOGIN_TARGET), cancelTarget: CANCEL_WITHOUT_LOGIN },
    { name: "Nummer ohne Abo", reply: () => account({ zustand: "ohne_abo" }), ready: textIsShown(NUMBER_SHOWN), cancelTarget: CANCEL_WITHOUT_LOGIN },
    { name: "laufendes Abo", reply: account, ready: textIsShown(NUMBER_SHOWN), cancelTarget: CANCEL_IN_ACCOUNT },
    { name: "Zahlung offen", reply: () => account({ zustand: "zahlung_offen" }), ready: textIsShown(NUMBER_SHOWN), cancelTarget: CANCEL_IN_ACCOUNT },
  ]) {
    for (const [lang, size] of [["de", PHONE], ["en", DESKTOP]]) {
      test(`Fuß (${name}, ${lang}, ${size.width} px): alle Verweise stimmen, Kündigen führt auf ${cancelTarget} und steht wie Widerrufen für sich`, async () => {
        await withTab({ lang, size, reply }, async (tab) => {
          await openPage(tab);
          assertFooter(await lookWhen(tab, `Ansicht „${name}“ steht da`, ready), { origin: server.origin, lang, cancelTarget });
        });
      });
    }
  }
}

function viewTests() {
  for (const { name, reply, ready } of VIEWS) {
    test(`DE/EN schaltet alle Texte um, und die Wahl gilt nach dem Neuladen (${name})`, async () => {
      await withTab({ lang: "en", reply }, async (tab) => {
        await openPage(tab);
        const english = await lookWhen(tab, `Ansicht „${name}“ steht da`, ready);
        assert.equal(english.lang, "en", "Ein englischer Browser bekommt die Seite nicht auf Englisch");

        assert.ok(await tab.evaluate(clickLanguage("DE")), "Im Fuß ist kein Knopf „DE“ zu sehen");
        const german = await lookWhen(tab, "Nach dem Umschalten steht die Ansicht noch da", ready);
        assert.equal(german.lang, "de");
        assertTranslated(german, english);

        await tab.reload();
        const reloaded = await lookWhen(tab, "Nach dem Neuladen steht die Ansicht wieder da", ready);
        assert.equal(reloaded.lang, "de", "Nach dem Neuladen gilt die gewählte Sprache nicht mehr");
        assertTranslated(reloaded, english);

        assert.ok(await tab.evaluate(clickLanguage("EN")), "Im Fuß ist kein Knopf „EN“ zu sehen");
        const back = await lookWhen(tab, "Nach dem Zurückschalten steht die Ansicht noch da", ready);
        assertTranslated(back, german);
      });
    });

    for (const size of [SMALL_PHONE, PHONE, DESKTOP]) {
      test(`${size.width} px (${name}): nichts ragt seitlich heraus, Knöpfe sind am Handy groß genug, keine Suchmaschine, keine fremde Anfrage`, async () => {
        const wideReply = reply === account ? () => account({ accountEmail: LONG_EMAIL }) : reply;
        await withTab({ size, reply: wideReply }, async (tab) => {
          await openPage(tab);
          const seen = await lookWhen(tab, `Ansicht „${name}“ steht da`, ready);
          assert.ok(seen.scrollWidth <= size.width, `waagrechter Überlauf: ${seen.scrollWidth} px bei ${size.width} px Breite`);
          if (seen.number) assert.ok(seen.number.left >= 0 && seen.number.right <= size.width, "Die Nummer ist seitlich abgeschnitten");
          assert.equal(seen.robots, "noindex", "Die Seite trägt kein noindex");
          assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy des Gateways");
          assert.deepEqual(tab.foreign, [], "Die Seite fragt einen fremden Ursprung an");
          if (size === DESKTOP) return;
          const pressable = [...seen.buttons, ...seen.links.filter((link) => link.href === LOGIN_TARGET)];
          const tooSmall = pressable.filter(({ height }) => Math.round(height) < SMALLEST_TOUCH_HEIGHT).map(({ text, height }) => `„${text}“ ${height} px`);
          assert.deepEqual(tooSmall, [], `Diese Knöpfe sind niedriger als ${SMALLEST_TOUCH_HEIGHT} px`);
        });
      });
    }
  }
}

describe("Neuer Kundenbereich /neu/app: Nummer, Weiterleitung ohne Abo, Anmelden, Fuß", { skip: SKIP }, () => {
  before(async () => {
    site = buildSite("neuer-kundenbereich-nummer-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: GATEWAY } });
    server = await serveSite(site.distDir, { csp: gatewayCsp(), respond });
    browser = await startBrowser(CHROME, server.origin);
  });

  after(async () => {
    await browser?.stop();
    await server?.close();
    removeBuild(site?.workDir);
  });

  numberTests();
  copyTests();
  redirectTests();
  accessTests();
  footerTests();
  viewTests();
});
