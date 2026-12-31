import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import {
  KOPFZEILE,
  PREISE_ALT,
  PREISE_NEU,
  preiseAusDenUsa,
  sendeAnfangUndBrichAb,
  sendeGanz,
  sendeNacheinander,
  ZWEI_FASSUNGEN,
} from "./preisliste-anbieter.js";
import { starteHermesFuerPreislisten } from "./preisliste-hermes.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const HTTP_OK = 200;
const STUNDE_MS = 3_600_000;
const TAG_MS = 24 * STUNDE_MS;
const MIT_KURZWAHL = `${KOPFZEILE}CA,Canada,,1604,Canada,60,60,0.0050,,NO\nCA,Canada,,1XXX311,Canada - N11,60,60,0.7500,,NO\n`;

const gemeinsam = await starteHermesFuerPreislisten(dateiKontext(), {
  beimStart: sendeNacheinander(sendeAnfangUndBrichAb(ZWEI_FASSUNGEN.neu), sendeGanz(ZWEI_FASSUNGEN.neu)),
});
const { srv } = gemeinsam;

const preise = () => preiseAusDenUsa(srv.preisJeMinute);

const beimStart = { stand: await srv.preislisteStand(), healthz: (await abrufMitFrist(`${srv.localUrl}/healthz`)).status };
await gemeinsam.laufNach(STUNDE_MS);
const eineStundeNachDemStart = await preise();

test("Bricht das erste Laden beim Start ab, läuft Hermes trotzdem und lädt die Preisliste eine Stunde später", ZEITGRENZE, () => {
  assert.deepEqual({ beimStart, eineStundeNachDemStart }, { beimStart: { stand: null, healthz: HTTP_OK }, eineStundeNachDemStart: PREISE_NEU });
});

test("Nennt Telnyx nach einem Tag eine neue Preisliste, gelten nur noch deren Preise", ZEITGRENZE, async (t) => {
  const { telnyx, laufNach } = await gemeinsam.geladen(t, sendeGanz(ZWEI_FASSUNGEN.alt));
  assert.deepEqual(await preise(), PREISE_ALT, "zuerst gilt die alte Preisliste");

  await telnyx.nenneNeueFassung(sendeGanz(ZWEI_FASSUNGEN.neu));
  await laufNach(TAG_MS);

  assert.deepEqual(await preise(), PREISE_NEU);
});

test("Nennt Telnyx nach einem Tag dieselbe Preisliste, lädt Hermes sie nicht noch einmal und fragt erst am nächsten Tag wieder", ZEITGRENZE, async (t) => {
  const { telnyx, laufNach, nachfragen } = await gemeinsam.geladen(t, sendeGanz(ZWEI_FASSUNGEN.alt));

  await laufNach(TAG_MS);
  await laufNach(STUNDE_MS);

  assert.deepEqual(
    { nachfragen: await nachfragen(), dateiGeladen: telnyx.datei.anfragen.length, preise: await preise() },
    { nachfragen: 2, dateiGeladen: 1, preise: PREISE_ALT },
  );
});

test("Bricht eine neue Preisliste mitten im Laden ab, gelten die alten Preise weiter, und eine Stunde später gelten die neuen", ZEITGRENZE, async (t) => {
  const { telnyx, laufNach } = await gemeinsam.geladen(t, sendeGanz(ZWEI_FASSUNGEN.alt));
  const { datei } = await telnyx.nenneNeueFassung(
    sendeNacheinander(sendeAnfangUndBrichAb(ZWEI_FASSUNGEN.neu), sendeGanz(ZWEI_FASSUNGEN.neu)),
  );

  await laufNach(TAG_MS);
  assert.deepEqual({ dateiAngefragt: datei.anfragen.length, preise: await preise() }, { dateiAngefragt: 1, preise: PREISE_ALT });

  await laufNach(STUNDE_MS);
  assert.deepEqual(await preise(), PREISE_NEU);
});

test("Eine Zeile für Kurzwahlen wie 1XXX311 zählt zur Preisliste, ergibt aber keinen Preis", ZEITGRENZE, async (t) => {
  await gemeinsam.geladen(t, sendeGanz(MIT_KURZWAHL));

  const { rows } = await srv.sql("SELECT zielvorwahl FROM telnyx_preis");
  assert.deepEqual(
    { zeilen: (await srv.preislisteStand())?.zeilen, zielvorwahlen: rows.map(({ zielvorwahl }) => zielvorwahl) },
    { zeilen: 2, zielvorwahlen: ["1604"] },
  );
});
