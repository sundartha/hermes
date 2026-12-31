import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { builtSite, removeBuild } from "./gebaute-seite.js";
import { sharedPages } from "./gemeinsame-seite.js";
import { assertClean, clickByText, findChrome, gatewayCsp, serveSite, startBrowser } from "./neue-seite-im-browser.js";
import { DESKTOP, IN_PAGE, LOGIN_TARGET, PHONE, SKIP, account, json, linkIsShown, noConnection, serverError, signedOut, textIsShown } from "./neuer-kundenbereich-im-browser.js";

const SEITE = "/app/wuensche";
const HALBER_BILDSCHIRM = Object.freeze({ width: 900, height: 1043 });
const API = "/api/admin/wuensche";
const DASHBOARD = "/app";
const DASHBOARD_STAND = "/api/self-service/state";
const GROESSEN = [
  { name: "Vollbild", size: DESKTOP },
  { name: "halber Bildschirm", size: HALBER_BILDSCHIRM },
  { name: "Handy", size: PHONE },
];
const OFT = 6;
const LOESCHEN = /^\/api\/admin\/wuensche\/(\d+)\/loeschen$/;
const HTTP_OK = 200;
const HTTP_NO_CONTENT = 204;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const GESPERRT = () => json(HTTP_FORBIDDEN, { error: "forbidden" });

const entfernt = () => ({ status: HTTP_NO_CONTENT, type: "text/plain" });

const SMS = Object.freeze({ id: "12", eingegangenAt: "2026-12-28T14:10:00.000Z", wunsch: "Hermes soll auch\nSMS schreiben.", email: "erika@kunde.example", sprache: "de" });
const KALENDER = Object.freeze({ id: "11", eingegangenAt: "2026-12-27T08:05:00.000Z", wunsch: "Please add <b>my</b> calendar.", email: null, sprache: "en" });
const ALT = Object.freeze({ id: "3", eingegangenAt: "2026-12-01T08:05:00.000Z", wunsch: "Ein älterer Wunsch.", email: null, sprache: "de" });

const AUS_DEM_CHAT = Object.freeze({ id: "14", eingegangenAt: "2026-12-31T09:00:00.000Z", wunsch: "Die Karte ist klasse.", email: null, sprache: "de", herkunft: "chat" });
const AUS_DEM_CHAT_SPANISCH = Object.freeze({ ...AUS_DEM_CHAT, id: "13", wunsch: "Más idiomas, por favor.", sprache: "es-MX" });

const seite = (wuensche, weitere = false) => () => json(HTTP_OK, { wuensche, weitere });

const GEZEIGT = `(() => { ${IN_PAGE};
  return [...document.querySelectorAll("main li")].map((eintrag) => ({
    text: shownTexts(eintrag).filter((text) => text !== "Löschen"),
    mail: eintrag.querySelector("a:not([hidden])")?.getAttribute("href") ?? null,
  }));
})()`;

let gebaut;
let server;
let browser;
let antworten;
let geloescht;

const dashboardFuer = (kennzeichen) => () => json(HTTP_OK, { ...JSON.parse(account().body), ...kennzeichen });

function antworte({ method, path, query }) {
  if (path === DASHBOARD_STAND) return antworten.dashboard();
  if (path === API) return antworten.lesen(query.get("vor"));
  const [, id] = (method === "POST" && LOESCHEN.exec(path)) || [];
  if (!id) return null;
  geloescht.push(id);
  return antworten.loeschen(id);
}

async function starten() {
  gebaut = builtSite();
  server = await serveSite(gebaut.distDir, { csp: gatewayCsp(), respond: antworte });
  browser = await startBrowser(findChrome(), server.origin);
}

async function beenden() {
  await browser?.stop();
  await server?.close();
  removeBuild(gebaut?.workDir);
}

async function oeffne({ lesen, dashboard, loeschen = entfernt, size = DESKTOP, pfad = SEITE }) {
  antworten = { lesen, loeschen, dashboard };
  geloescht = [];
  const tab = await browser.openTab({ ...size, browserLanguage: "de-DE" });
  assert.equal(await tab.open(pfad), HTTP_OK);
  return tab;
}

async function aufDerSeite(besuch, pruefe) {
  const tab = await oeffne(besuch);
  try {
    await pruefe(tab);
    await assertClean(tab);
  } finally {
    await tab.close();
  }
}

const steht = (tab, text) => tab.until(`„${text}“ steht da`, textIsShown(text));
const klicke = async (tab, name) => assert.equal(await tab.evaluate(clickByText("main button", name)), true, `Der Knopf „${name}“ ist da`);

function lesenUndLoeschen() {
  test("Der Betreiber liest Eingang, Text und Adresse; was ein Besucher als HTML schreibt, bleibt Text", async () => {
    await aufDerSeite({ lesen: seite([SMS, KALENDER]) }, async (tab) => {
      await steht(tab, "SMS schreiben.");
      const tageszeit = await tab.evaluate(`[...document.querySelectorAll("main time")].map((zeit) => zeit.dateTime)`);
      assert.deepEqual(tageszeit, [SMS.eingegangenAt, KALENDER.eingegangenAt]);
      const [erster, zweiter] = await tab.evaluate(GEZEIGT);
      assert.match(erster.text[0], /^28\. Dezember 2026 um \d\d:\d\d$/);
      assert.deepEqual(erster.text.slice(1), ["Hermes soll auch SMS schreiben.", "erika@kunde.example"]);
      assert.equal(erster.mail, "mailto:erika@kunde.example");
      assert.deepEqual(zweiter.text.slice(1), ["auf der englischen Seite geschrieben", "Please add <b>my</b> calendar.", "Ohne E-Mail-Adresse"]);
      assert.equal(zweiter.mail, null);
    });
  });

  test("Bei Feedback aus dem Chat liest der Betreiber, woher es kommt, und die Sprache, wenn es nicht deutsch ist", async () => {
    await aufDerSeite({ lesen: seite([AUS_DEM_CHAT, AUS_DEM_CHAT_SPANISCH, { ...SMS, herkunft: "startseite" }]) }, async (tab) => {
      await steht(tab, "SMS schreiben.");
      const ohneZeit = (await tab.evaluate(GEZEIGT)).map(({ text }) => text.slice(1, -1));
      assert.deepEqual(ohneZeit, [["aus dem Chat", "Die Karte ist klasse."], ["aus dem Chat, auf Spanisch", "Más idiomas, por favor."], ["Hermes soll auch SMS schreiben."]]);
    });
  });

  test("Löschen fragt nach: „Behalten“ löscht nichts, „Endgültig löschen“ nimmt nur diesen Wunsch heraus", async () => {
    await aufDerSeite({ lesen: seite([SMS, KALENDER]) }, async (tab) => {
      await steht(tab, "SMS schreiben.");
      await klicke(tab, "Löschen");
      await klicke(tab, "Behalten");
      assert.deepEqual(geloescht, []);
      await klicke(tab, "Löschen");
      await klicke(tab, "Endgültig löschen");
      await steht(tab, "Der Wunsch ist gelöscht.");
      assert.deepEqual(geloescht, [SMS.id]);
      assert.deepEqual((await tab.evaluate(GEZEIGT)).map(({ text }) => text[2]), ["Please add <b>my</b> calendar."]);
    });
  });

  test("Nach dem letzten Wunsch steht da, dass es keine gibt; hat ihn schon jemand anderes gelöscht, ist er auch hier weg", async () => {
    await aufDerSeite({ lesen: seite([SMS]), loeschen: () => json(HTTP_NOT_FOUND, { error: "not_found" }) }, async (tab) => {
      await steht(tab, "SMS schreiben.");
      await klicke(tab, "Löschen");
      await klicke(tab, "Endgültig löschen");
      await steht(tab, "Noch keine Wünsche.");
    });
  });

  test("Lässt sich ein Wunsch nicht löschen, bleibt er stehen, und ein zweiter Versuch klappt", async () => {
    let gestoert = true;
    await aufDerSeite({ lesen: seite([SMS]), loeschen: () => (gestoert ? serverError() : entfernt()) }, async (tab) => {
      await steht(tab, "SMS schreiben.");
      await klicke(tab, "Löschen");
      await klicke(tab, "Endgültig löschen");
      await steht(tab, "Der Wunsch ließ sich nicht löschen.");
      assert.equal((await tab.evaluate(GEZEIGT)).length, 1);
      gestoert = false;
      await klicke(tab, "Endgültig löschen");
      await steht(tab, "Noch keine Wünsche.");
    });
  });

  test("„Ältere Wünsche“ hängt die nächste Seite unten an und verschwindet danach", async () => {
    const lesen = (vor) => (vor === KALENDER.id ? seite([ALT])() : seite([SMS, KALENDER], true)());
    await aufDerSeite({ lesen }, async (tab) => {
      await steht(tab, "SMS schreiben.");
      await klicke(tab, "Ältere Wünsche");
      await steht(tab, ALT.wunsch);
      assert.deepEqual(await tab.evaluate(`[...document.querySelectorAll("main li [data-text]")].map((text) => text.textContent)`), [SMS, KALENDER, ALT].map(({ wunsch }) => wunsch));
      assert.equal(await tab.evaluate(textIsShown("Ältere Wünsche")), false);
    });
  });
}

function zugangAusfallUndGroessen() {
  const { onShared, describePages } = sharedPages((size) => oeffne({ lesen: seite([SMS, KALENDER]), size }));

  const mitZweiWuenschen = (name, size, pruefe) =>
    onShared(name, size, async (tab) => {
      await steht(tab, "SMS schreiben.");
      await pruefe(tab);
      await assertClean(tab);
    });

  for (const { wer, lesen, text } of [
    { wer: "Wer nicht angemeldet ist, bekommt den Weg zur Anmeldung", lesen: signedOut, text: "Bitte melde dich an." },
    { wer: "Ein Kunde erfährt, dass die Seite nicht für ihn ist", lesen: GESPERRT, text: "Diese Seite ist nur für das Team von Hermes." },
  ]) {
    test(wer, async () => {
      await aufDerSeite({ lesen }, async (tab) => {
        await steht(tab, text);
        const anmelden = await tab.evaluate(`(() => { ${IN_PAGE}; return shownElements("main a").map(({ href }) => href); })()`);
        assert.deepEqual(anmelden, lesen === signedOut ? [LOGIN_TARGET] : []);
      });
    });
  }

  test("Antwortet der Server nicht, steht da kein „Noch keine Wünsche“, und „Noch einmal versuchen“ lädt die Liste", async () => {
    let erreichbar = false;
    await aufDerSeite({ lesen: () => (erreichbar ? seite([SMS])() : noConnection()) }, async (tab) => {
      await steht(tab, "Die Wünsche lassen sich gerade nicht laden.");
      assert.equal(await tab.evaluate(textIsShown("Noch keine Wünsche.")), false);
      erreichbar = true;
      await klicke(tab, "Noch einmal versuchen");
      await steht(tab, "SMS schreiben.");
    });
  });

  for (const { name, size } of GROESSEN) {
    mitZweiWuenschen(`${name}: Der Betreiber liest den neuesten Wunsch, ohne zu scrollen`, size, async (tab) => {
      const unterkante = await tab.evaluate(`document.querySelector("main li [data-text]").getBoundingClientRect().bottom`);
      assert.ok(unterkante <= size.height, `Der Text endet bei ${unterkante} px, das Fenster bei ${size.height} px`);
    });

    mitZweiWuenschen(`${name}: Überschrift und Weg zum Dashboard stehen ganz sichtbar über den Wünschen`, size, async (tab) => {
      const verdeckt = await tab.evaluate(`(() => {
        const rand = document.querySelector("main").getBoundingClientRect();
        const links = document.querySelector("main li").getBoundingClientRect().left;
        return ["h1", "header a[href='/app']"].filter((wahl) => {
          const ziel = document.querySelector(wahl);
          const { left, right, top, bottom } = ziel.getBoundingClientRect();
          const oben = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
          const text = document.createRange();
          text.selectNodeContents(ziel);
          return oben !== ziel || bottom > rand.top || text.getBoundingClientRect().right > innerWidth - links;
        });
      })()`);
      assert.deepEqual(verdeckt, []);
    });

    test(`${name}: Auch ein sehr langes Wort und eine lange Adresse ragen nicht über den Rand`, async () => {
      const lang = { ...SMS, wunsch: "Donaudampfschifffahrtsgesellschaft".repeat(OFT), email: `${"langername".repeat(OFT)}@kunde.example` };
      await aufDerSeite({ lesen: seite([lang]), size }, async (tab) => {
        await steht(tab, lang.wunsch);
        await klicke(tab, "Löschen");
        assert.equal(await tab.evaluate("document.documentElement.scrollWidth"), size.width);
      });
    });
  }

  describePages();
}

function wegAusDemDashboard() {
  for (const { name, size } of GROESSEN) {
    test(`${name}: Ein Betreiber kommt mit einem Klick im Fuß des Dashboards zu den Wünschen`, async () => {
      await aufDerSeite({ pfad: DASHBOARD, dashboard: dashboardFuer({ betreiber: true }), lesen: seite([SMS]), size }, async (tab) => {
        await steht(tab, "Kundenwünsche");
        assert.equal(await tab.evaluate("document.documentElement.scrollWidth"), size.width);
        await tab.evaluate(clickByText("footer a", "Kundenwünsche"));
        await steht(tab, "SMS schreiben.");
      });
    });
  }

  test("Ein Kunde sieht im Dashboard keinen Verweis auf die Wünsche", async () => {
    await aufDerSeite({ pfad: DASHBOARD, dashboard: dashboardFuer({}), lesen: GESPERRT }, async (tab) => {
      await steht(tab, "Abmelden");
      assert.equal(await tab.evaluate(linkIsShown(`${server.origin}${SEITE}`)), false);
    });
  });
}

describe("Kundenwünsche für Betreiber", { skip: SKIP }, () => {
  before(starten);
  after(beenden);

  describe("Lesen und löschen", lesenUndLoeschen);
  describe("Zugang, Ausfall und Größen", zugangAusfallUndGroessen);
  describe("Der Weg aus dem Dashboard", wegAusDemDashboard);
});
