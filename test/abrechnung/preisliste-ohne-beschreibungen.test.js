import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { KOPFZEILE, sendeGanz, sendeNichtGefunden } from "./preisliste-anbieter.js";
import { starteHermesFuerPreislisten } from "./preisliste-hermes.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const STUNDE_MS = 3_600_000;
const ITALIENISCHES_HANDY = Object.freeze({ von: "+14155550100", nach: "+393331234567" });
const PREIS_VOM_ALTEN_CODE = 100_000;
const PREIS_AUS_DER_DATEI = 250_100;
const DATEI = `${KOPFZEILE}IT,Italy,,39,Italy - Mobile,60,60,0.2501,,NO\n`;

const gemeinsam = await starteHermesFuerPreislisten(dateiKontext());
const { srv } = gemeinsam;

async function listeVomAltenCodeHeuteGeladen(t, sende) {
  const lage = await gemeinsam.ohnePreise(t, sende);
  await srv.sql("INSERT INTO telnyx_preis (land, zielvorwahl, herkunft, mikro_usd, genau) VALUES ('IT', '39', '{}', $1, false)", [PREIS_VOM_ALTEN_CODE]);
  await srv.sql("INSERT INTO telnyx_preisliste (link, zeilen) VALUES ($1, 1)", [lage.telnyx.datei.link]);
  return lage;
}

const statusDerUebersicht = async () => (await abrufMitFrist(`${srv.localUrl}/api/minutenverbrauch`)).status;

test("Hat eine ältere Fassung von Hermes die Preisliste heute ohne Beschreibungen geladen, lädt Hermes sie sofort neu, obwohl Telnyx denselben Link nennt", ZEITGRENZE, async (t) => {
  const { laufNach } = await listeVomAltenCodeHeuteGeladen(t, sendeGanz(DATEI));

  await laufNach(0);

  assert.deepEqual(
    { preis: await srv.preisJeMinute(ITALIENISCHES_HANDY), uebersicht: await statusDerUebersicht() },
    { preis: PREIS_AUS_DER_DATEI, uebersicht: 200 },
  );
});

test("Scheitert das Neuladen einer Preisliste ohne Beschreibungen, gelten für Anrufe die alten Preise weiter, und der Betreiber erfährt es", ZEITGRENZE, async (t) => {
  const { laufNach, meldungen } = await listeVomAltenCodeHeuteGeladen(t, sendeNichtGefunden);

  await laufNach(0);

  assert.deepEqual(
    {
      preis: await srv.preisJeMinute(ITALIENISCHES_HANDY),
      uebersicht: await statusDerUebersicht(),
      meldungen: meldungen().map(({ id, status }) => ({ id, status })),
    },
    { preis: PREIS_VOM_ALTEN_CODE, uebersicht: 503, meldungen: [{ id: "preisliste:laden", status: "alert" }] },
  );
});

test("Nennt Telnyx in der ganzen Preisliste keine Beschreibung, lädt Hermes sie trotzdem nicht jede Stunde neu", ZEITGRENZE, async (t) => {
  const { laufNach, telnyx } = await gemeinsam.geladen(t, sendeGanz(DATEI.replace("Italy - Mobile", "")));

  await laufNach(STUNDE_MS);

  assert.deepEqual(
    { dateiGeladen: telnyx.datei.anfragen.length, preis: await srv.preisJeMinute(ITALIENISCHES_HANDY), uebersicht: await statusDerUebersicht() },
    { dateiGeladen: 1, preis: PREIS_AUS_DER_DATEI, uebersicht: 503 },
  );
});
