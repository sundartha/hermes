import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Window } from "happy-dom";
import { buildSite, removeBuild } from "./gebaute-seite.js";

const ORIGIN = "https://sundartha.test";
const DEADLINE_MS = 10_000;
const POLL_MS = 10;
const TITLE_EN = "Hermes — Give your AI a phone number";
const TITLE_DE = "Hermes — Gib deiner KI eine Telefonnummer";

const HOME_IN = {
  en: {
    htmlLang: "en",
    title: TITLE_EN,
    footerLinks: { Imprint: "/legal/imprint", Privacy: "/legal/privacy", Terms: "/legal/terms" },
    footerName: "Footer",
    menuButton: "Open menu",
    pressed: ["EN"],
  },
  de: {
    htmlLang: "de",
    title: TITLE_DE,
    footerLinks: { Impressum: "/impressum", Datenschutz: "/datenschutz", AGB: "/agb" },
    footerName: "Fußzeile",
    menuButton: "Menü öffnen",
    pressed: ["DE"],
  },
};

let workDir;
let distDir;

before(() => {
  ({ workDir, distDir } = buildSite(".home-menue-titel-", "dist"));
});

after(() => {
  removeBuild(workDir);
});

async function settle(window, ready) {
  const end = Date.now() + DEADLINE_MS;
  for (;;) {
    await window.happyDOM.waitUntilComplete();
    if (ready()) return;
    if (Date.now() > end) throw new Error(`Startseite nicht binnen ${DEADLINE_MS} ms bereit`);
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

function storedEntries(window) {
  const { localStorage } = window;
  return Array.from({ length: localStorage.length }, (_unused, index) => localStorage.key(index)).map((name) => [name, localStorage.getItem(name)]);
}

async function openHome({ stored = [], browserLanguage = "en-US" } = {}) {
  const window = new Window({
    url: `${ORIGIN}/`,
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      navigation: {
        disableMainFrameNavigation: true,
        disableChildFrameNavigation: true,
        disableChildPageNavigation: true,
      },
      fetch: { virtualServers: [{ url: `${ORIGIN}/`, directory: distDir }] },
    },
  });
  window.navigator.sendBeacon = () => true;
  Object.defineProperty(window.navigator, "language", { value: browserLanguage });
  for (const [name, value] of stored) window.localStorage.setItem(name, value);
  window.document.write(readFileSync(join(distDir, "index.html"), "utf8"));
  const { document } = window;
  await settle(window, () => document.styleSheets.length > 0 && document.querySelector('.sdots a[aria-current="true"]') !== null);
  return window;
}

function pageScrolls(window) {
  return window.getComputedStyle(window.document.documentElement).overflow !== "hidden";
}

test("Startseite: offenes Mobil-Menue sperrt das Scrollen der Seite dahinter, geschlossen scrollt sie wieder", async () => {
  const window = await openHome();
  try {
    const { document } = window;
    const button = document.querySelector(".navmenu");
    const sheet = document.getElementById("m-menu");
    assert.equal(pageScrolls(window), true, "Seite schon vor dem Oeffnen gesperrt");
    button.click();
    assert.equal(sheet.hidden, false, "Menue geht nicht auf");
    assert.equal(pageScrolls(window), false, "Seite scrollt hinter dem offenen Menue weiter");
    button.click();
    assert.equal(sheet.hidden, true, "Menue geht nicht zu");
    assert.equal(pageScrolls(window), true, "Seite bleibt nach dem Schliessen gesperrt");
    button.click();
    document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(pageScrolls(window), true, "Seite bleibt nach Escape gesperrt");
    button.click();
    sheet.querySelector("a").click();
    assert.equal(pageScrolls(window), true, "Seite bleibt nach einem Menuelink gesperrt");
  } finally {
    await window.happyDOM.close();
  }
});

test("Startseite: Seitentitel folgt dem Sprachwechsel", async () => {
  const window = await openHome();
  try {
    const { document } = window;
    assert.equal(document.title, TITLE_EN);
    document.querySelector('[data-lang="de"]').click();
    assert.equal(document.documentElement.lang, "de", "Sprachwechsel greift nicht");
    assert.equal(document.title, TITLE_DE, "Titel bleibt nach Wechsel auf Deutsch englisch");
    document.querySelector('[data-lang="en"]').click();
    assert.equal(document.title, TITLE_EN, "Titel bleibt nach Wechsel auf Englisch deutsch");
  } finally {
    await window.happyDOM.close();
  }
});

test("Startseite: nach der Wahl von Deutsch ist der Seitentitel auch beim naechsten Laden deutsch", async () => {
  const first = await openHome();
  let stored;
  try {
    first.document.querySelector('[data-lang="de"]').click();
    stored = storedEntries(first);
  } finally {
    await first.happyDOM.close();
  }
  assert.ok(stored.length > 0, "Sprachwahl wird nicht gespeichert");
  const window = await openHome({ stored });
  try {
    assert.equal(window.document.documentElement.lang, "de", "gespeicherte Sprache greift nicht");
    assert.equal(window.document.title, TITLE_DE);
  } finally {
    await window.happyDOM.close();
  }
});

function languageState({ document }) {
  const footer = document.querySelector("footer nav");
  const legalLinks = [...footer.querySelectorAll(".f-imp, .f-priv, .f-terms")];
  const languageButtons = [...document.querySelectorAll("footer [data-lang]")];
  return {
    htmlLang: document.documentElement.lang,
    title: document.title,
    footerLinks: Object.fromEntries(legalLinks.map((link) => [link.textContent.trim(), link.getAttribute("href")])),
    footerName: footer.getAttribute("aria-label"),
    menuButton: document.querySelector(".navmenu").getAttribute("aria-label"),
    pressed: languageButtons.filter((button) => button.getAttribute("aria-pressed") === "true").map((button) => button.textContent.trim()),
  };
}

function chooseLanguage({ document }, lang) {
  document.querySelector(`footer [data-lang="${lang}"]`).click();
}

test("Startseite: DE und EN im Fuss schalten Texte, Titel, Rechtslinks und gedrueckten Knopf hin und zurueck", async () => {
  const window = await openHome();
  try {
    assert.deepEqual(languageState(window), HOME_IN.en, "vor der Wahl");
    for (const lang of ["de", "en", "de"]) {
      chooseLanguage(window, lang);
      assert.deepEqual(languageState(window), HOME_IN[lang], `nach Klick auf ${lang.toUpperCase()}`);
    }
  } finally {
    await window.happyDOM.close();
  }
});

test("Startseite: nach dem Wechsel auf Deutsch bleibt der Menueknopf beim Oeffnen und Schliessen deutsch", async () => {
  const window = await openHome();
  try {
    chooseLanguage(window, "de");
    const button = window.document.querySelector(".navmenu");
    button.click();
    assert.equal(button.getAttribute("aria-label"), "Menü schließen");
    button.click();
    assert.equal(button.getAttribute("aria-label"), "Menü öffnen");
  } finally {
    await window.happyDOM.close();
  }
});

for (const { chosen, browserLanguage } of [
  { chosen: "de", browserLanguage: "en-US" },
  { chosen: "en", browserLanguage: "de-DE" },
]) {
  test(`Startseite: die Wahl ${chosen.toUpperCase()} gilt beim naechsten Besuch, auch im Browser mit ${browserLanguage}`, async () => {
    const first = await openHome({ browserLanguage });
    let stored;
    try {
      assert.notEqual(first.document.documentElement.lang, chosen, "ohne Wahl gilt die Browsersprache nicht");
      chooseLanguage(first, chosen);
      stored = storedEntries(first);
    } finally {
      await first.happyDOM.close();
    }
    const next = await openHome({ stored, browserLanguage });
    try {
      assert.deepEqual(languageState(next), HOME_IN[chosen]);
    } finally {
      await next.happyDOM.close();
    }
  });
}
