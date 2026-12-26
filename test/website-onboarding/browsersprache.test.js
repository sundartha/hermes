import assert from "node:assert/strict";
import { test } from "node:test";

const SPEICHER_SCHLUESSEL = "hermes.lang.v2";
const BROWSER_GLOBALE = ["window", "localStorage", "document", "navigator"];

function speicherMit(eintraege = {}) {
  const daten = new Map(Object.entries(eintraege));
  const schreibzugriffe = [];
  return {
    daten,
    schreibzugriffe,
    getItem: (schluessel) => (daten.has(schluessel) ? daten.get(schluessel) : null),
    setItem: (schluessel, wert) => {
      schreibzugriffe.push(schluessel);
      daten.set(schluessel, String(wert));
    },
    removeItem: (schluessel) => {
      daten.delete(schluessel);
    },
  };
}

function gesperrterSpeicher() {
  const sperre = () => {
    throw new Error("SecurityError: Zugriff auf localStorage verweigert");
  };
  return { getItem: sperre, setItem: sperre, removeItem: sperre };
}

function dokument() {
  return { documentElement: { lang: "en" }, dispatchEvent: () => true };
}

function setzeGlobal(name, wert) {
  Object.defineProperty(globalThis, name, { value: wert, configurable: true, writable: true });
}

async function besuch(t, laden, { fenster, speicher = speicherMit(), navigatorVonNode }) {
  const vorher = new Map(
    BROWSER_GLOBALE.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]),
  );
  t.after(() => {
    for (const [name, beschreibung] of vorher) {
      if (beschreibung) Object.defineProperty(globalThis, name, beschreibung);
      else delete globalThis[name];
    }
  });
  if (fenster === undefined) delete globalThis.window;
  else setzeGlobal("window", fenster);
  if (navigatorVonNode !== undefined) setzeGlobal("navigator", navigatorVonNode);
  setzeGlobal("localStorage", speicher);
  setzeGlobal("document", dokument());
  const modul = await laden();
  return { modul, speicher, dokument: globalThis.document };
}

function browserMitSprache(language) {
  return { navigator: { language } };
}

test("Erster Besuch mit Browsersprache de-AT ohne gespeicherte Wahl startet deutsch", async (t) => {
  const { modul } = await besuch(t, () => import("../../apps/web/src/lib/i18n.js?besuch-1"), { fenster: browserMitSprache("de-AT") });
  assert.equal(modul.getLang(), "de", "Browsersprache de-AT soll ohne gespeicherte Wahl Deutsch ergeben");
  assert.equal(modul.t("cookieSettings"), "Cookie-Einstellungen", "t() soll den deutschen Wortlaut liefern");
});

test("Browsersprache in Großbuchstaben DE ergibt Deutsch", async (t) => {
  const { modul } = await besuch(t, () => import("../../apps/web/src/lib/i18n.js?besuch-2"), { fenster: browserMitSprache("DE") });
  assert.equal(modul.getLang(), "de", "Browsersprache DE soll Deutsch ergeben");
});

test("Browsersprache es-ES ergibt Englisch", async (t) => {
  const { modul } = await besuch(t, () => import("../../apps/web/src/lib/i18n.js?besuch-3"), { fenster: browserMitSprache("es-ES") });
  assert.equal(modul.getLang(), "en");
});

test("Leere Browsersprache ergibt Englisch", async (t) => {
  const { modul } = await besuch(t, () => import("../../apps/web/src/lib/i18n.js?besuch-4"), { fenster: browserMitSprache("") });
  assert.equal(modul.getLang(), "en");
});

test("Fehlende Browsersprache ergibt Englisch", async (t) => {
  const { modul: ohneSprache } = await besuch(t, () => import("../../apps/web/src/lib/i18n.js?besuch-5"), { fenster: { navigator: {} } });
  assert.equal(ohneSprache.getLang(), "en");
});

test("Browser ohne navigator ergibt Englisch", async (t) => {
  const { modul } = await besuch(t, () => import("../../apps/web/src/lib/i18n.js?besuch-6"), { fenster: {} });
  assert.equal(modul.getLang(), "en");
});

test("Ohne window gilt Englisch, auch wenn Node selbst Deutsch als Sprache meldet", async (t) => {
  const { modul } = await besuch(t, () => import("../../apps/web/src/lib/i18n.js?besuch-7"), {
    fenster: undefined,
    navigatorVonNode: { language: "de-DE", languages: ["de-DE"] },
  });
  assert.equal(modul.getLang(), "en", "außerhalb einer Browserseite soll immer Englisch gelten");
});

test("Bloßes Öffnen speichert keine Sprache, auch nicht nach getLang und t", async (t) => {
  const { modul, speicher } = await besuch(t, () => import("../../apps/web/src/lib/i18n.js?besuch-8"), { fenster: browserMitSprache("de-AT") });
  modul.getLang();
  modul.t("cookieSettings");
  assert.equal(modul.getLang(), "de", "Browsersprache de-AT soll Deutsch ergeben");
  assert.equal(speicher.daten.has(SPEICHER_SCHLUESSEL), false, "ohne Umschalten darf hermes.lang.v2 nicht entstehen");
  assert.deepEqual(speicher.schreibzugriffe, []);
});

test("Nach Umschalten auf Englisch bleibt der nächste Besuch englisch trotz deutscher Browsersprache", async (t) => {
  const speicher = speicherMit();
  const ersterBesuch = await besuch(t, () => import("../../apps/web/src/lib/i18n.js?besuch-9"), { fenster: browserMitSprache("de"), speicher });
  ersterBesuch.modul.setLang("en");
  assert.equal(speicher.daten.get(SPEICHER_SCHLUESSEL), "en");
  const zweiterBesuch = await besuch(t, () => import("../../apps/web/src/lib/i18n.js?besuch-10"), { fenster: browserMitSprache("de"), speicher });
  assert.equal(zweiterBesuch.modul.getLang(), "en");
});

test("Gespeicherte Wahl de schlägt Browsersprache es-ES", async (t) => {
  const { modul } = await besuch(t, () => import("../../apps/web/src/lib/i18n.js?besuch-11"), {
    fenster: browserMitSprache("es-ES"),
    speicher: speicherMit({ [SPEICHER_SCHLUESSEL]: "de" }),
  });
  assert.equal(modul.getLang(), "de");
});

test("Gespeicherter unbekannter Wert fr zählt wie keine Wahl, Browsersprache de ergibt Deutsch", async (t) => {
  const { modul } = await besuch(t, () => import("../../apps/web/src/lib/i18n.js?besuch-12"), {
    fenster: browserMitSprache("de"),
    speicher: speicherMit({ [SPEICHER_SCHLUESSEL]: "fr" }),
  });
  assert.equal(modul.getLang(), "de", "ein ungültiger gespeicherter Wert soll der Browsersprache weichen");
});

test("Gesperrter Speicher: Umschalten von deutscher Browsersprache auf Englisch wirkt bis zum Neuladen", async (t) => {
  const { modul, dokument: seite } = await besuch(t, () => import("../../apps/web/src/lib/i18n.js?besuch-13"), {
    fenster: browserMitSprache("de"),
    speicher: gesperrterSpeicher(),
  });
  assert.equal(modul.getLang(), "de", "vor dem Umschalten soll die deutsche Browsersprache gelten");
  modul.setLang("en");
  assert.equal(modul.getLang(), "en");
  assert.equal(seite.documentElement.lang, "en");
});

test("Gesperrter Speicher: Umschalten von englischer Browsersprache auf Deutsch wirkt bis zum Neuladen", async (t) => {
  const { modul, dokument: seite } = await besuch(t, () => import("../../apps/web/src/lib/i18n.js?besuch-14"), {
    fenster: browserMitSprache("en-US"),
    speicher: gesperrterSpeicher(),
  });
  modul.setLang("de");
  assert.equal(modul.getLang(), "de", "die Wahl soll im Modul gemerkt werden, wenn der Speicher gesperrt ist");
  assert.equal(seite.documentElement.lang, "de");
});
