import assert from "node:assert/strict";
import { test } from "node:test";

import { fuehreBestandAus } from "../../scripts/last/bestand.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { baueErsatz, ersatzWerteDerArt, WERTE_DER_LASTLAEUFE } from "./ersatz-attrappe.js";
import { ARTEN as ALLE_ARTEN, baueStaging, echterErsatzNachLetztemLauf, K6_GESTARTET, starteLauf, VOM_LETZTEN_LAUF } from "./staging-welt.js";
import { UMGEBUNG } from "./staging-zugaenge.js";

const HTTP_UNGUELTIG = 400;
const HTTP_SERVERFEHLER = 500;
const ARTEN = [undefined, ...ALLE_ARTEN];

async function abbruchVorDerLast(t, { art, fall, staging }) {
  const ersatz = baueErsatz({ vorher: VOM_LETZTEN_LAUF, ...fall });
  const { meldung, k6, render } = await starteLauf(t, { art, ersatz: ersatz.abfrage, staging });
  assert.deepEqual(k6, [], "k6 startet nicht, es entsteht kein Kunde und kein Anruf");
  assert.deepEqual(render, [], "Staging wird nicht neu gestartet");
  assert.match(meldung, /^Staging-Lastlauf abgebrochen: [^\n]+$/);
  assert.ok(!meldung.includes(ERSATZ_ZUGANG_TESTWERT), "die Meldung verraet den Zugang des Ersatzes nicht");
  return { meldung, ersatz };
}

for (const art of ARTEN) {
  test(`Lastlauf ${art ?? "ohne Art"}: stellt den echten Ersatz-Server selbst auf Fehlerquote ${ersatzWerteDerArt(art).fehlerquote} und die Werte der Lastlaeufe, egal was vom letzten Lauf uebrig ist`, async (t) => {
    const ersatz = await echterErsatzNachLetztemLauf(t);
    let beimStart;
    const beiK6 = async () => {
      beimStart = await ersatz.werte();
    };
    const { meldung } = await starteLauf(t, { art, ersatz: ersatz.abfrage, beiK6 });
    assert.equal(meldung, K6_GESTARTET.message, "der Lauf erreicht k6");
    assert.deepEqual(beimStart, ersatzWerteDerArt(art), "diese Werte gelten am Ersatz-Server, wenn k6 startet");
  });
}

test("Bestand Teil: stellt den echten Ersatz-Server selbst auf kurze Gespraeche ohne Wartezeiten, egal was vom letzten Lauf uebrig ist", async (t) => {
  const ersatz = await echterErsatzNachLetztemLauf(t, { wartezeiten: "echt" });
  let beimStart;
  const lauf = fuehreBestandAus("teil", {
    umgebung: { ...UMGEBUNG, BESTAND: "S1", TEIL: "0", KUNDEN_VORHER: "0", NUMMER_AB: "0", STAGING_DATENBANK_URL: "postgres://datenbank.example.invalid/hermes" },
    abfrage: baueStaging({ ersatz: ersatz.abfrage }),
    oeffneDatenbank: async () => ({ groesse: async () => 0, schliessen: async () => {} }),
    haengeAn: () => {},
    ausgabe: () => {},
    fuehreAus: async () => {
      beimStart = await ersatz.werte();
    },
  });
  await lauf.catch((fehler) => assert.fail(`der Teil erreicht k6, brach aber ab: ${fehler.message}`));
  assert.deepEqual(beimStart, { fehlerquote: 0, rueckfrageAnteil: 10, gespraechMs: 2000, wartezeiten: "aus" }, "diese Werte gelten am Ersatz-Server, wenn k6 startet");
});

const NICHT_BESTAETIGT = [
  ["eine andere Fehlerquote", "fehlerquote", 2],
  ["eine Fehlerquote von nur 0,1", "fehlerquote", 0.1],
  ["keine Fehlerquote", "fehlerquote", undefined],
  ["null als Fehlerquote", "fehlerquote", null],
  ["die Fehlerquote als Text", "fehlerquote", "0"],
  ["einen anderen Rueckfrage-Anteil", "rueckfrageAnteil", 20],
  ["keinen Rueckfrage-Anteil", "rueckfrageAnteil", undefined],
  ["den Rueckfrage-Anteil als Text", "rueckfrageAnteil", "10"],
  ["eine andere Gespraechsdauer", "gespraechMs", 2000],
  ["keine Gespraechsdauer", "gespraechMs", undefined],
  ["die Gespraechsdauer als Text", "gespraechMs", "50000"],
  ["ausgeschaltete Wartezeiten", "wartezeiten", "aus"],
  ["keine Wartezeiten", "wartezeiten", undefined],
];

for (const [name, feld, ist] of NICHT_BESTAETIGT) {
  test(`Lastlauf: meldet der Ersatz-Server nach dem Setzen ${name}, endet der Lauf vor k6 und nennt Name, Soll und Ist`, async (t) => {
    const { meldung } = await abbruchVorDerLast(t, { fall: { status: (stand) => Response.json({ ...stand, [feld]: ist }) } });
    assert.match(meldung, /abgebrochen: ersatz_einstellungen_nicht_bestaetigt: /);
    assert.match(meldung, new RegExp(`\\b${feld}\\b`));
    assert.match(meldung, new RegExp(`\\bsoll\\D*${WERTE_DER_LASTLAEUFE[feld]}(?![\\d.])`, "i"));
    if (ist !== undefined && ist !== null) assert.match(meldung, new RegExp(`\\bist\\D*${ist}(?![\\d.])`, "i"));
  });
}

for (const [name, ist] of [["0", 0], ["keine", undefined]]) {
  test(`Lastlauf aufraeumen: meldet der Ersatz-Server nach dem Setzen ${name} als Fehlerquote, endet der Lauf vor dem ersten Anruf, denn er wuerde nichts pruefen`, async (t) => {
    const { meldung } = await abbruchVorDerLast(t, { art: "aufraeumen", fall: { status: (stand) => Response.json({ ...stand, fehlerquote: ist }) } });
    assert.match(meldung, /abgebrochen: ersatz_einstellungen_nicht_bestaetigt: /);
    assert.match(meldung, /\bfehlerquote\b\W*soll\D*5(?![\d.])/i);
    if (ist !== undefined) assert.match(meldung, /\bist\D*0(?![\d.])/i);
  });
}

const antwortetMit = (status) => new Response("{}", { status });
const nurDieProbeGelingt = ({ body }) => antwortetMit(body === "{}" ? HTTP_UNGUELTIG : HTTP_SERVERFEHLER);

test("Lastlauf: lehnt der Ersatz-Server erst das Setzen mit 500 ab, endet der Lauf vor k6 und nennt den HTTP-Status, auch wenn die Werte zufaellig stimmen", async (t) => {
  const { meldung } = await abbruchVorDerLast(t, { fall: { vorher: WERTE_DER_LASTLAEUFE, setzen: nurDieProbeGelingt } });
  assert.match(meldung, /abgebrochen: ersatz_einstellungen_nicht_bestaetigt: /);
  assert.match(meldung, /\b500\b/);
});

test("Lastlauf: antwortet der Ersatz-Server auf jede Einstellung mit 500, endet der Lauf vor k6 mit ersatz_nicht_erreichbar und nennt den HTTP-Status", async (t) => {
  const { meldung } = await abbruchVorDerLast(t, { fall: { setzen: () => antwortetMit(HTTP_SERVERFEHLER) } });
  assert.match(meldung, /abgebrochen: ersatz_nicht_erreichbar\b.*\b500\b/);
});

test("Lastlauf: ist der Ersatz-Server beim Setzen nicht erreichbar, endet der Lauf vor k6 mit ersatz_nicht_erreichbar", async (t) => {
  const setzen = () => {
    throw new TypeError("fetch failed");
  };
  const { meldung } = await abbruchVorDerLast(t, { fall: { setzen } });
  assert.match(meldung, /abgebrochen: ersatz_nicht_erreichbar/);
});

test("SG-30 Lastlauf: meldet Staging echte Telefonie, veraendert der Lauf am Ersatz-Server nichts", async (t) => {
  const { meldung, ersatz } = await abbruchVorDerLast(t, { staging: { anrufe: "echt" } });
  assert.match(meldung, /anrufe_nicht_belegt_ohne_echte_telefonie/);
  assert.deepEqual(ersatz.werte(), VOM_LETZTEN_LAUF);
});
