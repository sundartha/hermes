import assert from "node:assert/strict";
import { test } from "node:test";

import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { LEERE_PREISLISTE } from "../gemeinsam/preisliste-saat.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import {
  KOPFZEILE,
  PREISLISTE_ERFRAGEN,
  sendeAnfangUndBrichAb,
  sendeGanz,
  sendeNacheinander,
  sendeNichtGefunden,
  starteTelnyxMitPreisliste,
} from "./preisliste-anbieter.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const LAUF = "preisliste";
const KENNUNG = "preisliste:laden";
const STUNDE_MS = 3_600_000;
const TAG_MS = 24 * STUNDE_MS;
const FRIST_FUER_DEN_LINK_MS = 10_000;
const ITALIEN = Object.freeze({ von: "+14155550100", nach: "+393331234567" });
const PREIS_ALT = 250_100;
const PREIS_NEU = 260_000;

const DREI_PREISE = `${KOPFZEILE}IT,Italy,,39,Italy,60,60,0.2501,,NO
FR,France,,33,France,60,60,0.1000,,NO
DE,Germany,,49,Germany,60,60,0.0400,,NO
`;
const DREI_NEUE_PREISE = DREI_PREISE.replace("0.2501", "0.2600");
const NUR_EIN_PREIS = `${KOPFZEILE}IT,Italy,,39,Italy,60,60,0.2600,,NO\n`;
const DREI_KURZWAHLEN = `${KOPFZEILE}CA,Canada,,1XXX211,Canada - N11,60,60,0.7500,,NO
CA,Canada,,1XXX311,Canada - N11,60,60,0.7500,,NO
CA,Canada,,1XXX411,Canada - N11,60,60,0.7500,,NO
`;
const PREIS_IN_WORTEN = `${DREI_NEUE_PREISE}AT,Austria,,43,Festnetz,60,60,einsfünfzig,,NO\n`;

async function starteMitPreisliste(t, sende, env = {}) {
  const betterStack = await starteBetterStackAttrappe();
  t.after(() => betterStack.close());
  const telnyx = await starteTelnyxMitPreisliste(t, sende);
  const srv = await starteHermesAufTestdatenbank({ vorStart: LEERE_PREISLISTE, env: { ...telnyx.umgebung, BETTERSTACK_ALERT_URL: betterStack.url, ...env } });
  t.after(() => srv.stop());
  await srv.hintergrund.abwarten();
  await srv.hintergrund.anhalten();
  await srv.uhr.anhalten();
  return { srv, telnyx, betterStack };
}

async function laufNach({ srv }, ms) {
  await srv.uhr.vorstellen(ms);
  await Promise.allSettled([srv.hintergrund.starte(LAUF)]);
}

const vorfaelle = ({ betterStack }) => betterStack.meldungen.map(({ id, status }) => ({ id, status }));
const texte = ({ betterStack }) => betterStack.meldungen.map(({ text }) => text).join("\n");

async function geltendeListe({ srv }) {
  const stand = await srv.preislisteStand();
  return { preis: await srv.preisJeMinute(ITALIEN), link: stand.link, geprueftAm: stand.geprueftAm };
}

const telnyxAntwortet = (antwort) => async (_t, { telnyx }) => {
  await telnyx.zurueckziehen();
  await telnyx.nachbau.bestelle({ ...PREISLISTE_ERFRAGEN, ...antwort });
};
const dateiKommt = (sende) => (_t, { telnyx }) => telnyx.nenneNeueFassung(sende);

const FEHLER = [
  { was: "Telnyx auf die Frage nach der Preisliste mit 500 antwortet", stoere: telnyxAntwortet({ status: 500, inhalt: "" }), grund: /HTTP 500/ },
  { was: "Telnyx keinen Link zur Preisliste nennt", stoere: telnyxAntwortet({ status: 200, inhalt: JSON.stringify({ data: {} }) }), grund: /ohne Link/ },
  { was: "die Datei der Preisliste mit 404 antwortet", stoere: dateiKommt(sendeNichtGefunden), grund: /HTTP 404/ },
  { was: "die Datei mitten im Laden abbricht", stoere: dateiKommt(sendeAnfangUndBrichAb(DREI_NEUE_PREISE)), grund: /terminated|abgebrochen/i },
  { was: "in Zeile 5 der Datei ein Preis keine Zahl ist", stoere: dateiKommt(sendeGanz(PREIS_IN_WORTEN)), grund: /Zeile 5\b.*Rate/ },
  { was: "die neue Datei nur eine statt bisher drei Zeilen hat", stoere: dateiKommt(sendeGanz(NUR_EIN_PREIS)), grund: /Hälfte/ },
  { was: "die neue Datei nur Kurzwahlen und damit keinen einzigen Preis enthält", stoere: dateiKommt(sendeGanz(DREI_KURZWAHLEN)), grund: /keine Preise|keinen Preis/i },
];

for (const { was, stoere, grund } of FEHLER) {
  test(`Die alten Preise gelten weiter und der Betreiber erfährt den Grund, wenn ${was}`, ZEITGRENZE, async (t) => {
    const hermes = await starteMitPreisliste(t, sendeGanz(DREI_PREISE));
    const vorher = await geltendeListe(hermes);
    await stoere(t, hermes);

    await laufNach(hermes, TAG_MS);

    assert.equal(vorher.preis, PREIS_ALT);
    assert.deepEqual(await geltendeListe(hermes), vorher);
    assert.deepEqual(vorfaelle(hermes), [{ id: KENNUNG, status: "alert" }]);
    assert.match(texte(hermes), grund);
  });
}

test("Die alten Preise gelten weiter und der Betreiber erfährt den Grund, wenn Telnyx zehn Sekunden lang nicht antwortet", ZEITGRENZE, async (t) => {
  const hermes = await starteMitPreisliste(t, sendeGanz(DREI_PREISE));
  const { srv, telnyx } = hermes;
  const vorher = await geltendeListe(hermes);
  await telnyx.zurueckziehen();
  await telnyx.nachbau.bestelle({ ...PREISLISTE_ERFRAGEN, ausbleibt: true });

  const lauf = laufNach(hermes, TAG_MS);
  await telnyx.nachbau.warteAufAnfragen(t, PREISLISTE_ERFRAGEN, 2);
  await srv.uhr.vorstellen(FRIST_FUER_DEN_LINK_MS);
  await lauf;

  assert.deepEqual(await geltendeListe(hermes), vorher);
  assert.deepEqual(vorfaelle(hermes), [{ id: KENNUNG, status: "alert" }]);
  assert.match(texte(hermes), /timeout|Frist/i);
});

test("Scheitert schon das erste Laden der Preisliste, gibt es keinen Preis, und der Betreiber erfährt den Grund", ZEITGRENZE, async (t) => {
  const hermes = await starteMitPreisliste(t, sendeNichtGefunden);

  assert.equal(await hermes.srv.preisJeMinute(ITALIEN), null);
  assert.deepEqual(vorfaelle(hermes), [{ id: KENNUNG, status: "alert" }]);
  assert.match(texte(hermes), /HTTP 404/);
});

test("Scheitert das Laden der Preisliste dreimal innerhalb von zwei Stunden, bekommt der Betreiber eine Meldung", ZEITGRENZE, async (t) => {
  const hermes = await starteMitPreisliste(t, sendeNichtGefunden);

  await laufNach(hermes, STUNDE_MS);
  await laufNach(hermes, STUNDE_MS);

  const { datei } = hermes.telnyx;
  assert.equal(datei.anfragen.length, 3, "Hermes hat dreimal versucht, die Datei zu laden");
  assert.deepEqual(vorfaelle(hermes), [{ id: KENNUNG, status: "alert" }]);
});

test("Gelingt das Laden der Preisliste wieder, erfährt der Betreiber, dass der Vorfall behoben ist, und der nächste Fehler wird sofort neu gemeldet", ZEITGRENZE, async (t) => {
  const laengerAlsDerTest = String(7 * TAG_MS);
  const hermes = await starteMitPreisliste(t, sendeNacheinander(sendeNichtGefunden, sendeGanz(DREI_PREISE)), {
    OUTAGE_ALERT_DEBOUNCE_MS: laengerAlsDerTest,
  });
  await laufNach(hermes, STUNDE_MS);
  assert.deepEqual(vorfaelle(hermes), [
    { id: KENNUNG, status: "alert" },
    { id: KENNUNG, status: "resolved" },
  ]);
  const [, entwarnung] = hermes.betterStack.meldungen;
  assert.match(entwarnung.text, /Preisliste von Telnyx wieder erfolgreich geprüft/);

  await hermes.telnyx.nenneNeueFassung(sendeNichtGefunden);
  await laufNach(hermes, TAG_MS);

  assert.deepEqual(vorfaelle(hermes), [
    { id: KENNUNG, status: "alert" },
    { id: KENNUNG, status: "resolved" },
    { id: KENNUNG, status: "alert" },
  ]);
});

test("Nimmt Better Stack die Entwarnung zur Preisliste nicht an, kommt sie eine Stunde später noch einmal und danach nicht mehr", ZEITGRENZE, async (t) => {
  const hermes = await starteMitPreisliste(t, sendeNacheinander(sendeNichtGefunden, sendeGanz(DREI_NEUE_PREISE)));
  hermes.betterStack.antworteMit(500);
  await laufNach(hermes, STUNDE_MS);
  assert.equal(await hermes.srv.preisJeMinute(ITALIEN), PREIS_NEU, "die Preisliste ist geladen");
  hermes.betterStack.antworteMit(200);

  await laufNach(hermes, STUNDE_MS);
  await laufNach(hermes, STUNDE_MS);

  assert.deepEqual(vorfaelle(hermes), [
    { id: KENNUNG, status: "alert" },
    { id: KENNUNG, status: "resolved" },
    { id: KENNUNG, status: "resolved" },
  ]);
});

test("Die Meldung zu einer fehlerhaften Preisliste enthält weder den Telnyx-Schlüssel noch Inhalt der Datei", ZEITGRENZE, async (t) => {
  const mitSchluessel = `${KOPFZEILE}AT,Austria,,43,${ERSATZ_ZUGANG_TESTWERT},60,60,einsfünfzig,,NO\n`;
  const hermes = await starteMitPreisliste(t, sendeGanz(mitSchluessel));

  assert.deepEqual(vorfaelle(hermes), [{ id: KENNUNG, status: "alert" }]);
  assert.doesNotMatch(texte(hermes), new RegExp(`${ERSATZ_ZUGANG_TESTWERT}|einsfünfzig|Austria`));
});
