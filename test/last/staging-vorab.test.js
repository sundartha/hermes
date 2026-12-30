import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { oeffneBestandDatenbank } from "../../scripts/last/bestand-datenbank.mjs";
import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { DATENBANK_ADRESSE, DATENBANK_KENNWORT, UNERREICHBARE_DATENBANK } from "./bestand-adressen.js";
import { gestellterBestand, statistikErlaubt } from "./bestand-welt.js";
import { ARTEN, echterErsatzNachLetztemLauf, gruende, maengel, starteLauf, VOM_LETZTEN_LAUF } from "./staging-welt.js";
import { messwertAntwort, ZUGAENGE } from "./staging-zugaenge.js";

const HTTP_UNAUTHORIZED = 401;
const HTTP_NICHT_BEREIT = 503;
const FALSCHER_ZUGANG = "falscher-ersatz-zugang-nur-im-test";
const GEHEIM = [ZUGAENGE.STAGING_STATUS_TOKEN, ZUGAENGE.STAGING_ERSATZ_ZUGANG, ZUGAENGE.STAGING_METRIK_TOKEN, ZUGAENGE.RENDER_API_KEY, DATENBANK_KENNWORT, FALSCHER_ZUGANG, "postgres://"];
const UNLESBARE_METRIK_ADRESSE = `https://nutzer:${ZUGAENGE.STAGING_METRIK_TOKEN}@`;
const UNLESBARE_DATENBANK_ADRESSE = `postgres://hermes:${DATENBANK_KENNWORT}@`;
const DATENBANK_AUS = { umgebung: { STAGING_DATENBANK_URL: UNERREICHBARE_DATENBANK }, oeffneDatenbank: oeffneBestandDatenbank };

function ohneGeheimnis(text) {
  for (const geheim of GEHEIM) assert.ok(!text.includes(geheim), `${geheim} steht in: ${text}`);
}

async function endetVorK6(t, fall) {
  const lauf = await starteLauf(t, fall);
  assert.deepEqual(lauf.k6, [], "k6 startet nicht, es entsteht kein Kunde und kein Anruf");
  assert.ok(!lauf.datenbankSchritte.includes("gezählt"), "der Bestand wird nicht gezählt");
  ohneGeheimnis(lauf.meldung);
  return lauf;
}

const genannt = (meldung) => Object.keys(ZUGAENGE).filter((name) => new RegExp(`\\b${name}(?![A-Z])`).test(meldung));
const ohne = (namen) => Object.fromEntries(namen.map((name) => [name, "  "]));

for (const namen of [["STAGING_METRIK_TOKEN", "STAGING_DATENBANK_URL"], ...Object.keys(ZUGAENGE).map((name) => [name])]) {
  test(`Lastlauf jeder Art: fehlt ${namen.join(" und ")}, nennt eine Meldung genau das, und niemand bekommt eine Anfrage`, async (t) => {
    for (const art of ARTEN) {
      const { meldung, angefragt, datenbankSchritte } = await endetVorK6(t, { art, umgebung: ohne(namen) });
      assert.deepEqual(genannt(meldung).toSorted(), namen.toSorted(), `${art}: ${meldung}`);
      maengel(meldung);
      assert.deepEqual([angefragt, datenbankSchritte], [[], []], `${art}: weder Staging, Ersatz-Server, Servermesswerte und Render noch die Datenbank werden angesprochen`);
    }
  });
}

const keineVerbindung = () => Promise.reject(new TypeError("fetch failed", { cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }) }));
const abgelehnt = async () => new Response(await messwertAntwort().text(), { status: HTTP_UNAUTHORIZED });
const ohneReihe = () => Response.json({ status: "success", data: { resultType: "vector", result: [] } });
const MESSWERTE_NICHT_LESBAR = [
  ["nicht erreichbar sind", keineVerbindung, "metrik_nicht_erreichbar"],
  ["den Zugang mit 401 ablehnen", abgelehnt, "metrik_unlesbar"],
  ["keine Reihe von Staging enthalten", ohneReihe, "metrik_unlesbar"],
];

const treiberfehler = (code) => Object.assign(new Error(`Treiberfehler an ${DATENBANK_ADRESSE}`), { code });
const scheitertBei = (muster, code) => async (text) => {
  if (muster.test(text)) throw treiberfehler(code);
  return statistikErlaubt();
};
const DATENBANK_NICHT_BEREIT = [
  ["die Datenbank nicht erreichbar ist", DATENBANK_AUS, "datenbank_nicht_erreichbar"],
  ["pg_stat_statements fehlt", { datenbank: { statistik: scheitertBei(/pg_stat_statements(?!_reset)/, "58P01") } }, "abfragen_erweiterung_fehlt"],
  ["die Rolle die Abfragestatistik nicht lesen darf", { datenbank: { statistik: async () => ({ rows: [{ darf: false }] }) } }, "abfragen_leserecht_fehlt"],
  ["die Rolle die Abfragestatistik nicht zurücksetzen darf", { datenbank: { statistik: scheitertBei(/pg_stat_statements_reset/, "42501") } }, "abfragen_ruecksetzrecht_fehlt"],
];

for (const art of ARTEN) {
  for (const [name, metrik, grund] of MESSWERTE_NICHT_LESBAR) {
    test(`Lastlauf ${art}: wenn die Servermesswerte ${name}, endet er vor dem ersten Kunden mit ${grund} und sagt, was zu tun ist`, async (t) => {
      const { meldung } = await endetVorK6(t, { art, staging: { metrik } });
      assert.deepEqual(gruende(meldung), [grund]);
    });
  }

  for (const [name, fall, grund] of DATENBANK_NICHT_BEREIT) {
    test(`Lastlauf ${art}: wenn ${name}, endet er vor dem ersten Kunden mit ${grund} und sagt, was zu tun ist`, async (t) => {
      const { meldung } = await endetVorK6(t, { art, ...fall });
      assert.deepEqual(gruende(meldung), [grund]);
    });
  }
}

test("Lastlauf: ist hermes_last erreichbar, die normale Datenbank aber nicht, endet er vor dem ersten Kunden mit datenbank_nicht_erreichbar und ohne Zugangsdaten", async (t) => {
  const nurHermesLast = (adresse) => (new URL(adresse).pathname === "/hermes_last" ? gestellterBestand() : oeffneBestandDatenbank)(adresse);
  const { meldung } = await endetVorK6(t, { art: "last", umgebung: { STAGING_DATENBANK_URL: UNERREICHBARE_DATENBANK }, oeffneDatenbank: nurHermesLast });
  assert.deepEqual(gruende(meldung), ["datenbank_nicht_erreichbar"]);
  assert.ok(!meldung.includes("127.0.0.1"), `der Rechner steht in: ${meldung}`);
});

test("Lastlauf: lehnt Staging den Status-Token mit 401 ab, nennt die Meldung STAGING_STATUS_TOKEN als zu prüfen, statt die Telefonie zu verdächtigen", async (t) => {
  const { meldung } = await endetVorK6(t, { staging: { statusHttp: HTTP_UNAUTHORIZED, anrufe: null } });
  const [mangel, ...weitere] = maengel(meldung);
  assert.equal(mangel.grund, "status_token_abgelehnt");
  assert.match(mangel.satz, /\bSTAGING_STATUS_TOKEN\b/);
  assert.deepEqual(weitere, []);
});

test("SG-30 Lastlauf: antwortet Staging mit 503 und nennt die Anruflage nicht, gilt echte Telefonie als nicht ausgeschlossen", async (t) => {
  const { meldung } = await endetVorK6(t, { staging: { statusHttp: HTTP_NICHT_BEREIT, anrufe: null } });
  assert.deepEqual(gruende(meldung), ["anrufe_nicht_belegt_ohne_echte_telefonie"]);
});

test("Lastlauf: lehnt der echte Ersatz-Server den Zugang ab, steht das neben den anderen Mängeln, und STAGING_ERSATZ_ZUGANG ist als zu prüfen genannt", async (t) => {
  const ersatz = await echterErsatzNachLetztemLauf(t);
  const { meldung } = await endetVorK6(t, { umgebung: { STAGING_ERSATZ_ZUGANG: FALSCHER_ZUGANG }, ersatz: ersatz.abfrage, staging: { metrik: keineVerbindung } });
  assert.deepEqual(gruende(meldung).toSorted(), ["ersatz_zugang_abgelehnt", "metrik_nicht_erreichbar"]);
  assert.match(maengel(meldung).find(({ grund }) => grund === "ersatz_zugang_abgelehnt").satz, /\bSTAGING_ERSATZ_ZUGANG\b/);
  assert.deepEqual(await ersatz.werte(), VOM_LETZTEN_LAUF);
});

test("Lastlauf: sind Servermesswerte und Datenbank nicht erreichbar und meldet Staging echte Telefonie, nennt eine Zeile alle drei Gründe, und am echten Ersatz-Server ist nichts verstellt", async (t) => {
  const ersatz = await echterErsatzNachLetztemLauf(t);
  const { meldung } = await endetVorK6(t, { ...DATENBANK_AUS, ersatz: ersatz.abfrage, staging: { metrik: keineVerbindung, anrufe: "echt" } });
  assert.deepEqual(gruende(meldung).toSorted(), ["anrufe_nicht_belegt_ohne_echte_telefonie", "datenbank_nicht_erreichbar", "metrik_nicht_erreichbar"]);
  assert.deepEqual(await ersatz.werte(), VOM_LETZTEN_LAUF, "Fehlerquote, Rückfrage-Anteil und Gesprächsdauer gelten weiter");
});

test("Lastlauf: enthält eine unlesbare Metrik-Adresse das Token, nennt die Meldung STAGING_METRIK_URL, aber nicht die Adresse", async (t) => {
  const { meldung } = await endetVorK6(t, { umgebung: { STAGING_METRIK_URL: UNLESBARE_METRIK_ADRESSE } });
  const [{ grund, satz }] = maengel(meldung);
  assert.match(grund, /^metrik_(nicht_erreichbar|unlesbar)$/);
  assert.match(satz, /\bSTAGING_METRIK_URL\b/);
});

test("Lastlauf: enthält eine unlesbare Datenbankadresse das Kennwort, nennt die Meldung einen festen Grund, aber nicht die Adresse", async (t) => {
  const { meldung } = await endetVorK6(t, { umgebung: { STAGING_DATENBANK_URL: UNLESBARE_DATENBANK_ADRESSE }, oeffneDatenbank: oeffneBestandDatenbank });
  const gemeldet = gruende(meldung);
  assert.equal(gemeldet.length, 1);
  assert.match(gemeldet[0], /^datenbank_/);
});

test("Lastlauf als Programm: endet er an mehreren Mängeln, steht die Meldung in genau einer Zeile und nirgends in der Ausgabe ein Geheimnis", async () => {
  const pfad = (name) => fileURLToPath(new URL(name, import.meta.url));
  const env = {
    ...ZUGAENGE,
    PATH: process.env.PATH,
    STAGING_METRIK_URL: UNLESBARE_METRIK_ADRESSE,
    TEST_STAGING_ADRESSE: STAGING_ADRESSE,
    TEST_ANRUFE: "echt",
    TEST_DATENBANK_FEHLER: `keine Verbindung zu ${DATENBANK_ADRESSE}`,
  };
  const vorspann = new URL("./staging-netz-vorspann.mjs", import.meta.url).href;
  const { status, stderr, ausgabe } = await skriptLauf("Lastlauf gegen Staging", [process.execPath, "--import", vorspann, pfad("../../scripts/last/staging.mjs"), "k6-darf-nicht-starten"], { env });
  assert.equal(status, 1, ausgabe);
  ohneGeheimnis(ausgabe);
  const zeilen = stderr.split("\n").filter((zeile) => zeile.includes("abgebrochen"));
  assert.equal(zeilen.length, 1, ausgabe);
  const gemeldet = gruende(zeilen[0]);
  assert.equal(gemeldet.length, 3, zeilen[0]);
  for (const grund of ["anrufe_nicht_belegt_ohne_echte_telefonie", "datenbank_nicht_erreichbar"]) assert.ok(gemeldet.includes(grund), zeilen[0]);
});

test("Lastlauf: scheitert das Zurücksetzen der Abfragestatistik erst nach dem Zählen des Bestands, startet k6 nicht", async (t) => {
  let gezaehlt = false;
  const statistik = async (text) => (gezaehlt ? scheitertBei(/pg_stat_statements_reset/, "ECONNRESET")(text) : statistikErlaubt());
  const zaehlung = () => {
    gezaehlt = true;
    return { bereiche: [] };
  };
  const { meldung, k6 } = await starteLauf(t, { datenbank: { statistik, zaehlung } });
  assert.deepEqual(k6, [], "ohne frische Statistik gibt es nichts zu messen");
  assert.match(meldung, /datenbank_nicht_erreichbar/);
  ohneGeheimnis(meldung);
});
