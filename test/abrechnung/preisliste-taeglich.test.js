import assert from "node:assert/strict";
import { test } from "node:test";

import { LEERE_PREISLISTE } from "../gemeinsam/preisliste-saat.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import {
  anfragenNachDerPreisliste,
  PREISE_ALT,
  PREISE_NEU,
  preiseAusDenUsa,
  sendeAnfangUndBrichAb,
  sendeGanz,
  sendeNacheinander,
  starteTelnyxMitPreisliste,
  ZWEI_FASSUNGEN,
} from "./preisliste-anbieter.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const LAUF = "preisliste";
const STUNDE_MS = 3_600_000;
const TAG_MS = 24 * STUNDE_MS;

async function starteHermes(t, env) {
  const srv = await starteHermesAufTestdatenbank({ env, vorStart: LEERE_PREISLISTE });
  t.after(() => srv.stop());
  await srv.hintergrund.abwarten();
  await srv.hintergrund.anhalten();
  await srv.uhr.anhalten();
  return srv;
}

const preiseVon = (srv) => preiseAusDenUsa(srv.preisJeMinute);

async function laufNach(srv, ms) {
  await srv.uhr.vorstellen(ms);
  await srv.hintergrund.starte(LAUF);
}

async function gescheiterterLaufNach(srv, ms) {
  await srv.uhr.vorstellen(ms);
  await Promise.allSettled([srv.hintergrund.starte(LAUF)]);
}

test("Nennt Telnyx nach einem Tag eine neue Preisliste, gelten nur noch deren Preise", ZEITGRENZE, async (t) => {
  const { umgebung, nenneNeueFassung } = await starteTelnyxMitPreisliste(t, sendeGanz(ZWEI_FASSUNGEN.alt));
  const srv = await starteHermes(t, umgebung);
  assert.deepEqual(await preiseVon(srv), PREISE_ALT, "zuerst gilt die alte Preisliste");

  await nenneNeueFassung(sendeGanz(ZWEI_FASSUNGEN.neu));
  await laufNach(srv, TAG_MS);

  assert.deepEqual(await preiseVon(srv), PREISE_NEU);
});

test("Nennt Telnyx nach einem Tag dieselbe Preisliste, lädt Hermes sie nicht noch einmal und fragt erst am nächsten Tag wieder", ZEITGRENZE, async (t) => {
  const { nachbau, datei, umgebung } = await starteTelnyxMitPreisliste(t, sendeGanz(ZWEI_FASSUNGEN.alt));
  const srv = await starteHermes(t, umgebung);

  await laufNach(srv, TAG_MS);
  await laufNach(srv, STUNDE_MS);

  assert.deepEqual(
    { nachfragen: await anfragenNachDerPreisliste(nachbau), dateiGeladen: datei.anfragen.length, preise: await preiseVon(srv) },
    { nachfragen: 2, dateiGeladen: 1, preise: PREISE_ALT },
  );
});

test("Ist die Preisliste vor weniger als einem Tag geprüft worden, fragt Hermes Telnyx nicht", ZEITGRENZE, async (t) => {
  const { nachbau, umgebung } = await starteTelnyxMitPreisliste(t, sendeGanz(ZWEI_FASSUNGEN.alt));
  const srv = await starteHermes(t, umgebung);

  await laufNach(srv, 23 * STUNDE_MS);

  assert.equal(await anfragenNachDerPreisliste(nachbau), 1, "nur der Start hat nach der Preisliste gefragt");
});

test("Bricht das erste Laden beim Start ab, lädt Hermes die Preisliste eine Stunde später", ZEITGRENZE, async (t) => {
  const { umgebung } = await starteTelnyxMitPreisliste(
    t,
    sendeNacheinander(sendeAnfangUndBrichAb(ZWEI_FASSUNGEN.neu), sendeGanz(ZWEI_FASSUNGEN.neu)),
  );
  const srv = await starteHermes(t, umgebung);
  assert.equal(await srv.preislisteStand(), null, "beim Start ist das Laden gescheitert");

  await laufNach(srv, STUNDE_MS);

  assert.deepEqual(await preiseVon(srv), PREISE_NEU);
});

test("Bricht eine neue Preisliste mitten im Laden ab, gelten die alten Preise weiter, und eine Stunde später gelten die neuen", ZEITGRENZE, async (t) => {
  const { umgebung, nenneNeueFassung } = await starteTelnyxMitPreisliste(t, sendeGanz(ZWEI_FASSUNGEN.alt));
  const srv = await starteHermes(t, umgebung);
  const { datei } = await nenneNeueFassung(
    sendeNacheinander(sendeAnfangUndBrichAb(ZWEI_FASSUNGEN.neu), sendeGanz(ZWEI_FASSUNGEN.neu)),
  );

  await gescheiterterLaufNach(srv, TAG_MS);
  assert.deepEqual(
    { dateiAngefragt: datei.anfragen.length, preise: await preiseVon(srv) },
    { dateiAngefragt: 1, preise: PREISE_ALT },
  );

  await laufNach(srv, STUNDE_MS);
  assert.deepEqual(await preiseVon(srv), PREISE_NEU);
});
