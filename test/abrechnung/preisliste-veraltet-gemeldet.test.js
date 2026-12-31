import assert from "node:assert/strict";
import { test } from "node:test";

import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { preislisteSaat } from "../gemeinsam/preisliste-saat.js";
import { PREISLISTE_ERFRAGEN, sendeGanz, sendeNichtGefunden, telnyxNenntPreisliste, ZWEI_FASSUNGEN } from "./preisliste-anbieter.js";
import { starteHermesFuerPreislisten } from "./preisliste-hermes.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const KENNUNG = "preisliste:veraltet";
const STUNDE_MS = 3_600_000;
const TAG_MS = 24 * STUNDE_MS;

const VOR_VIER_TAGEN_GEPRUEFT = [
  ...preislisteSaat([{ land: "IT", zielvorwahl: "39", mikroUsd: 250_100, beschreibung: "Italy" }]),
  { text: "UPDATE telnyx_preisliste SET geprueft_am = geprueft_am - interval '4 days'", werte: [] },
];

const gemeinsam = await starteHermesFuerPreislisten(dateiKontext());

const mitGeladenerPreisliste = (t) => gemeinsam.geladen(t, sendeGanz(ZWEI_FASSUNGEN.alt));

async function telnyxFaelltAus({ zurueckziehen, nachbau }) {
  await zurueckziehen();
  const ausfall = await nachbau.bestelle({ ...PREISLISTE_ERFRAGEN, status: 500, inhalt: "", anzahl: "alle" });
  return {
    async beenden(t) {
      await nachbau.nimmZurueck(ausfall);
      return telnyxNenntPreisliste(t, nachbau, sendeGanz(ZWEI_FASSUNGEN.neu));
    },
  };
}

const zumAlter = ({ meldungen }) => meldungen().filter(({ id }) => id === KENNUNG);
const stati = (hermes) => zumAlter(hermes).map(({ status }) => status);

test("Scheitert die Prüfung der Preisliste länger als drei Tage, erfährt es der Betreiber genau einmal", ZEITGRENZE, async (t) => {
  const hermes = await mitGeladenerPreisliste(t);
  await telnyxFaelltAus(hermes.telnyx);

  await hermes.laufNach(71 * STUNDE_MS);
  assert.deepEqual(stati(hermes), [], "nach 71 Stunden gilt die Preisliste noch nicht als veraltet");
  await hermes.laufNach(2 * STUNDE_MS);
  assert.deepEqual(stati(hermes), ["alert"], "nach 73 Stunden erfährt es der Betreiber");
  assert.match(zumAlter(hermes)[0].text, /Preisliste[^]*drei Tage/);

  await hermes.laufNach(STUNDE_MS);
  await hermes.laufNach(7 * STUNDE_MS);
  await hermes.laufNach(30 * TAG_MS);
  assert.deepEqual(stati(hermes), ["alert"], "spätere Läufe melden es nicht noch einmal");
});

test("Hat ein Server die veraltete Preisliste gemeldet, meldet ein anderer sie nicht noch einmal", ZEITGRENZE, async (t) => {
  const hermes = await starteHermesFuerPreislisten(t, { vorStart: VOR_VIER_TAGEN_GEPRUEFT, beimStart: sendeNichtGefunden });
  assert.deepEqual(stati(hermes), ["alert"], "der erste Server meldet die veraltete Preisliste");

  const zweiter = await hermes.srv.neustart();
  t.after(() => zweiter.stop());
  await zweiter.hintergrund.abwarten();

  assert.deepEqual(stati(hermes), ["alert"]);
});

test("Eine unveränderte Preisliste, die Hermes täglich erfolgreich prüft, gilt auch nach fünf Tagen nicht als veraltet", ZEITGRENZE, async (t) => {
  const hermes = await mitGeladenerPreisliste(t);

  for (const pruefung of [TAG_MS, TAG_MS, TAG_MS, TAG_MS, TAG_MS]) await hermes.laufNach(pruefung);

  const { datei } = hermes.telnyx;
  assert.equal(datei.anfragen.length, 1, "Telnyx nennt immer dieselbe Datei");
  assert.deepEqual(stati(hermes), []);
});

test("Gelingt die erste Prüfung der Preisliste nach vier Tagen Pause, bekommt der Betreiber keine Meldung", ZEITGRENZE, async (t) => {
  const hermes = await mitGeladenerPreisliste(t);

  await hermes.laufNach(4 * TAG_MS);

  assert.deepEqual(stati(hermes), []);
});

test("Gelingt die Prüfung der veralteten Preisliste wieder, ist der Vorfall behoben, und veraltet sie erneut, erfährt es der Betreiber wieder", ZEITGRENZE, async (t) => {
  const hermes = await mitGeladenerPreisliste(t);
  const ausfall = await telnyxFaelltAus(hermes.telnyx);
  await hermes.laufNach(4 * TAG_MS);

  const wiederDa = await ausfall.beenden(t);
  await hermes.laufNach(STUNDE_MS);
  assert.deepEqual(stati(hermes), ["alert", "resolved"]);

  await telnyxFaelltAus(wiederDa);
  await hermes.laufNach(4 * TAG_MS);
  assert.deepEqual(stati(hermes), ["alert", "resolved", "alert"]);
});

test("Nimmt Better Stack die Entwarnung zur veralteten Preisliste nicht an, kommt sie eine Stunde später noch einmal und danach nicht mehr", ZEITGRENZE, async (t) => {
  const hermes = await mitGeladenerPreisliste(t);
  const ausfall = await telnyxFaelltAus(hermes.telnyx);
  await hermes.laufNach(4 * TAG_MS);
  await ausfall.beenden(t);
  hermes.betterStackAntwortet(500);
  await hermes.laufNach(STUNDE_MS);
  hermes.betterStackAntwortet(200);

  await hermes.laufNach(STUNDE_MS);
  await hermes.laufNach(STUNDE_MS);

  assert.deepEqual(stati(hermes), ["alert", "resolved", "resolved"]);
});

test("Fehlt der Telnyx-Schlüssel, erfährt der Betreiber trotzdem, dass die Preisliste veraltet ist", ZEITGRENZE, async (t) => {
  const hermes = await starteHermesFuerPreislisten(t, { vorStart: VOR_VIER_TAGEN_GEPRUEFT, env: { TELNYX_API_KEY: "" } });

  assert.deepEqual(stati(hermes), ["alert"]);
});
