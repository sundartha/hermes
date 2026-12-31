import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { uhrAnhalten, uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import { builtSite, GATEWAY_URL as GATEWAY, removeBuild } from "./gebaute-seite.js";
import { findChrome, gatewayCsp, isShown, NO_ANSWER, serveSite, shownText, startBrowser, websiteCsp } from "./neue-seite-im-browser.js";
import { RESTORED_FROM_CACHE } from "./neuer-kundenbereich-im-browser.js";

const WEBSITE = "https://sundartha.com";
const ACCOUNT_STATUS_PATH = "/api/self-service/billing/status";
const WITHDRAWAL_PREFILL_PATH = "/api/widerruf/angaben";

const CHROME = findChrome();
const SKIP = CHROME ? false : "kein Chromium gefunden (CHROME_BIN setzen)";
const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_SERVER_ERROR = 500;
const PHONE = Object.freeze({ width: 320, height: 640 });
const JUST_BEFORE_THE_LIMIT_MS = 2_999;
const REST_OF_THE_LIMIT_MS = 1;
const SCRIPTS_ARRIVE_AFTER_MS = 300;
const TABS_PAST_THE_HEADER = 4;

const DASHBOARD = Object.freeze({ text: "Dashboard", href: "https://app.sundartha.com/app" });
const SIGN_IN = Object.freeze({
  de: { text: "Anmelden", href: "https://app.sundartha.com/auth/login" },
  en: { text: "Sign in", href: "https://app.sundartha.com/auth/login" },
});
const BROWSER_LANGUAGE = Object.freeze({ de: "de-DE", en: "en-US" });

const PAGES = [
  { path: "/agb", lang: "de" },
  { path: "/agb", lang: "en" },
  { path: "/datenschutz", lang: "de" },
  { path: "/datenschutz", lang: "en" },
  { path: "/impressum", lang: "de" },
  { path: "/impressum", lang: "en" },
  { path: "/widerruf", lang: "de" },
  { path: "/widerruf", lang: "en" },
  { path: "/kuendigen", lang: "de" },
  { path: "/kuendigen", lang: "en" },
  { path: "/support", lang: "de" },
  { path: "/support", lang: "en" },
];

const json = (status, body) => ({ status, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const signedIn = () => json(HTTP_OK, { statusLine: "Aktiv", hasCard: true, planSlug: "business", zustand: "aktiv", status: "active", numberSetupFeeCents: 0, currency: "eur" });
const signedOut = () => json(HTTP_UNAUTHORIZED, { error: "unauthorized" });
const serverError = () => json(HTTP_SERVER_ERROR, { error: "internal" });
const noConnection = () => NO_ANSWER;

const HEADER = `(() => {
  const isShown = ${isShown};
  const shownText = ${shownText};
  const header = document.querySelector("header");
  const box = (element) => { const { left, top, width, height } = element.getBoundingClientRect(); return { left, top, width, height }; };
  return {
    besideTheBrand: [...header.querySelectorAll("a")].filter((link) => isShown(link) && !link.querySelector("img")).map((link) => ({ text: shownText(link), href: link.href })),
    place: { header: box(header), brand: box(header.querySelector("a:has(img)")) },
    headingShown: isShown(document.querySelector("main h1")),
  };
})()`;

const FOCUSED_IN_HEADER = `document.activeElement.closest("header") ? [document.activeElement.textContent.replace(/\\s+/g, " ").trim()] : []`;

const RECORD_DRAWN_HEADER_LINKS = `
window.__gezeichnet = [];
(() => {
  const isShown = ${isShown};
  const nextFrame = window.__testuhr?.requestRealFrame ?? requestAnimationFrame;
  const look = () => {
    for (const link of document.querySelectorAll("header a:not(:has(img))")) {
      if (isShown(link) && !window.__gezeichnet.includes(link.innerText)) window.__gezeichnet.push(link.innerText);
    }
    nextFrame(look);
  };
  nextFrame(look);
})();`;

function answerLater() {
  let arrive;
  const answer = new Promise((resolve) => {
    arrive = resolve;
  });
  return { answer: () => answer, arrive };
}

function startSite() {
  let site;
  let appServer;
  let websiteServer;
  let app;
  let website;

  before(async () => {
    site = builtSite();
    appServer = await serveSite(site.distDir, { csp: gatewayCsp() });
    websiteServer = await serveSite(site.distDir, { csp: websiteCsp() });
    app = { browser: await startBrowser(CHROME, GATEWAY), origin: GATEWAY, files: appServer.origin };
    website = { browser: await startBrowser(CHROME, WEBSITE), origin: WEBSITE, files: websiteServer.origin };
  });

  after(async () => {
    await app?.browser.stop();
    await website?.browser.stop();
    await appServer?.close();
    await websiteServer?.close();
    removeBuild(site?.workDir);
  });

  async function fileOfTheSite(address, pathname, scriptsArriveAfterMs) {
    if (pathname.endsWith(".js")) await new Promise((resolve) => setTimeout(resolve, scriptsArriveAfterMs));
    const file = await fetch(`${address.files}${pathname}`);
    return {
      status: file.status,
      headers: { "Content-Type": file.headers.get("content-type"), "Content-Security-Policy": file.headers.get("content-security-policy") },
      body: await file.arrayBuffer(),
    };
  }

  async function visit({ onWebsite = false, path, lang = "de", status, scripts = true, scriptsArriveAfterMs = 0, beforeScripts = [] }, check) {
    const address = onWebsite ? website : app;
    let accountStatus = status;
    const answer = ({ url }) => {
      const { origin, pathname } = new URL(url);
      if (origin === GATEWAY && pathname === ACCOUNT_STATUS_PATH) return accountStatus();
      if (pathname.startsWith("/api/")) return signedOut();
      return origin === address.origin ? fileOfTheSite(address, pathname, scriptsArriveAfterMs) : null;
    };
    const tab = await address.browser.openTab({ ...PHONE, browserLanguage: BROWSER_LANGUAGE[lang], reducedMotion: true, answer, beforeScripts });
    try {
      await uhrAnhalten(tab);
      assert.equal(await tab.open(path, { scripts }), HTTP_OK, `${path} ist ohne Anmeldung nicht erreichbar`);
      await tab.ruhe();
      await check({
        tab,
        header: () => tab.evaluate(HEADER),
        asked: () => tab.requests.map((url) => new URL(url).pathname).filter((pathname) => pathname.startsWith("/api/") && pathname !== WITHDRAWAL_PREFILL_PATH),
        returnWithBackButton: async (nextStatus) => {
          accountStatus = nextStatus;
          await tab.evaluate(RESTORED_FROM_CACHE);
          await tab.ruhe();
        },
      });
    } finally {
      await tab.close();
    }
  }

  return { visit };
}

const assertAsked = (asked) => assert.notDeepEqual(asked(), [], "Die Seite hat nicht gefragt, ob der Kunde angemeldet ist");

function signedInCustomers({ visit }) {
  for (const { path, lang } of PAGES) {
    test(`Ein angemeldeter Kunde sieht auf ${path} (${lang}) im Kopf nur „Dashboard“ und kommt damit nach /app`, () =>
      visit({ path, lang, status: signedIn }, async ({ tab, header }) => {
        assert.deepEqual((await header()).besideTheBrand, [DASHBOARD]);
        assert.deepEqual(await tab.violations(), [], "Die Content-Security-Policy des Gateways blockiert etwas");
      }));
  }

  test("Mit der Tabulatortaste erreicht ein angemeldeter Kunde im Kopf die Marke und „Dashboard“, nicht „Anmelden“", () =>
    visit({ path: "/agb", status: signedIn }, async ({ tab }) => {
      const reached = [];
      for (let step = 0; step < TABS_PAST_THE_HEADER; step += 1) {
        await tab.press("Tab");
        reached.push(...(await tab.evaluate(FOCUSED_IN_HEADER)));
      }
      assert.deepEqual(reached, ["Hermes von Sundartha", "Dashboard"]);
    }));
}

function everyoneElse({ visit }) {
  for (const lang of ["de", "en"]) {
    test(`Wer abgemeldet ist oder dessen Anmeldung abgelaufen ist, sieht „${SIGN_IN[lang].text}“ (${lang})`, () =>
      visit({ path: "/agb", lang, status: signedOut }, async ({ header, asked }) => {
        assertAsked(asked);
        assert.deepEqual((await header()).besideTheBrand, [SIGN_IN[lang]]);
      }));
  }

  for (const { what, status } of [
    { what: "der Server einen Fehler meldet", status: serverError },
    { what: "die Verbindung abreißt", status: noConnection },
  ]) {
    test(`Wenn ${what}, steht „Anmelden“ da`, () =>
      visit({ path: "/agb", status }, async ({ header, asked }) => {
        assertAsked(asked);
        assert.deepEqual((await header()).besideTheBrand, [SIGN_IN.de]);
      }));
  }

  test("Kommt drei Sekunden lang keine Antwort, steht „Anmelden“ da und bleibt auch bei einer späteren Antwort", async () => {
    const late = answerLater();
    await visit({ path: "/agb", status: late.answer }, async ({ tab, header }) => {
      await uhrVorstellen(tab, JUST_BEFORE_THE_LIMIT_MS);
      assert.deepEqual((await header()).besideTheBrand, [], "kurz vor Ablauf der drei Sekunden");
      await uhrVorstellen(tab, REST_OF_THE_LIMIT_MS);
      assert.deepEqual((await header()).besideTheBrand, [SIGN_IN.de], "nach drei Sekunden");
      late.arrive(signedIn());
      await tab.ruhe();
      assert.deepEqual((await header()).besideTheBrand, [SIGN_IN.de], "nach der späten Antwort");
    });
  });

  test("Ohne JavaScript steht „Sign in“ da", () =>
    visit({ path: "/agb", lang: "en", status: signedIn, scripts: false }, async ({ header }) => {
      assert.deepEqual((await header()).besideTheBrand, [SIGN_IN.en]);
    }));
}

function whileLoading({ visit }) {
  test("Solange die Antwort aussteht, ist die Seite zu lesen und die Stelle neben der Marke leer", () =>
    visit({ path: "/agb", status: answerLater().answer }, async ({ header }) => {
      const { besideTheBrand, headingShown } = await header();
      assert.deepEqual({ besideTheBrand, headingShown }, { besideTheBrand: [], headingShown: true });
    }));

  for (const { who, status, link } of [
    { who: "angemeldeten Kunden", status: signedIn, link: DASHBOARD },
    { who: "abgemeldeten Besuchern", status: signedOut, link: SIGN_IN.de },
  ]) {
    test(`Bei ${who} bleiben Marke und Kopf an ihrem Platz, wenn die Antwort kommt`, async () => {
      const later = answerLater();
      await visit({ path: "/agb", status: later.answer }, async ({ tab, header }) => {
        const waiting = await header();
        later.arrive(status());
        await tab.ruhe();
        const answered = await header();
        assert.deepEqual({ before: waiting.besideTheBrand, after: answered.besideTheBrand }, { before: [], after: [link] });
        assert.deepEqual(answered.place, waiting.place);
      });
    });
  }

  test("Ein angemeldeter Kunde sieht beim Laden nie zuerst „Anmelden“, auch wenn die Skripte langsam ankommen", () =>
    visit({ path: "/agb", status: signedIn, scriptsArriveAfterMs: SCRIPTS_ARRIVE_AFTER_MS, beforeScripts: [RECORD_DRAWN_HEADER_LINKS] }, async ({ tab }) => {
      assert.deepEqual(await tab.evaluate("window.__gezeichnet"), ["Dashboard"]);
    }));
}

function pagesThatDoNotAsk({ visit }) {
  for (const { path, lang } of PAGES) {
    test(`Unter sundartha.com steht auf ${path} (${lang}) „${SIGN_IN[lang].text}“, und der Kopf fragt nichts ab`, () =>
      visit({ onWebsite: true, path, lang, status: signedIn }, async ({ header, asked }) => {
        assert.deepEqual((await header()).besideTheBrand, [SIGN_IN[lang]]);
        assert.deepEqual(asked(), []);
      }));
  }

  for (const { path, lang } of [
    { path: "/", lang: "en" },
    { path: "/de/", lang: "de" },
  ]) {
    test(`Auf der Startseite ${path} unter app.sundartha.com bleibt „${SIGN_IN[lang].text}“, ohne Abfrage`, () =>
      visit({ path, lang, status: signedIn }, async ({ header, asked }) => {
        const { besideTheBrand } = await header();
        assert.deepEqual(besideTheBrand.filter(({ href }) => [SIGN_IN[lang].href, DASHBOARD.href].includes(href)), [SIGN_IN[lang]]);
        assert.deepEqual(asked(), []);
      }));
  }
}

function backButton({ visit }) {
  test("Wer sich abmeldet und mit „Zurück“ auf die Seite kommt, sieht „Anmelden“", () =>
    visit({ path: "/agb", status: signedIn }, async ({ header, returnWithBackButton }) => {
      assert.deepEqual((await header()).besideTheBrand, [DASHBOARD], "vor dem Abmelden");
      await returnWithBackButton(signedOut);
      assert.deepEqual((await header()).besideTheBrand, [SIGN_IN.de], "nach „Zurück“");
    }));

  test("Nach „Zurück“ zählt nur die neue Antwort: Ein verspätetes Ja von vor dem Abmelden zeigt kein „Dashboard“", async () => {
    const overtaken = answerLater();
    await visit({ path: "/agb", status: overtaken.answer }, async ({ tab, header, asked, returnWithBackButton }) => {
      await returnWithBackButton(signedOut);
      overtaken.arrive(signedIn());
      await tab.ruhe();
      assertAsked(asked);
      assert.deepEqual((await header()).besideTheBrand, [SIGN_IN.de]);
    });
  });

  test("Nach „Zurück“ bleibt „Dashboard“ stehen, auch wenn die Frage davor nie beantwortet wird", () =>
    visit({ path: "/agb", status: answerLater().answer }, async ({ tab, header, returnWithBackButton }) => {
      await returnWithBackButton(signedIn);
      await uhrVorstellen(tab, JUST_BEFORE_THE_LIMIT_MS + REST_OF_THE_LIMIT_MS);
      assert.deepEqual((await header()).besideTheBrand, [DASHBOARD]);
    }));
}

describe("Kopf der Unterseiten: Dashboard oder Anmelden", { skip: SKIP }, () => {
  const site = startSite();
  signedInCustomers(site);
  everyoneElse(site);
  whileLoading(site);
  pagesThatDoNotAsk(site);
  backButton(site);
});
