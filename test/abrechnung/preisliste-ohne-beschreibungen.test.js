import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { LEERE_PREISLISTE } from "../gemeinsam/preisliste-saat.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { KOPFZEILE, sendeGanz, sendeNichtGefunden, starteTelnyxMitPreisliste } from "./preisliste-anbieter.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const STUNDE_MS = 3_600_000;
const ITALIENISCHES_HANDY = Object.freeze({ von: "+14155550100", nach: "+393331234567" });
const PREIS_VOM_ALTEN_CODE = 100_000;
const PREIS_AUS_DER_DATEI = 250_100;
const DATEI = `${KOPFZEILE}IT,Italy,,39,Italy - Mobile,60,60,0.2501,,NO\n`;

const vomAltenCodeHeuteGeladen = (link) => [
  ...LEERE_PREISLISTE,
  {
    text: "INSERT INTO telnyx_preis (land, zielvorwahl, herkunft, mikro_usd, genau) VALUES ('IT', '39', '{}', $1, false)",
    werte: [PREIS_VOM_ALTEN_CODE],
  },
  { text: "INSERT INTO telnyx_preisliste (link, zeilen) VALUES ($1, 1)", werte: [link] },
];

async function starteMitListeVomAltenCode(t, sende) {
  const betterStack = await starteBetterStackAttrappe();
  t.after(() => betterStack.close());
  const { datei, umgebung } = await starteTelnyxMitPreisliste(t, sende);
  const srv = await starteHermes(t, { env: { ...umgebung, BETTERSTACK_ALERT_URL: betterStack.url }, vorStart: vomAltenCodeHeuteGeladen(datei.link) });
  return { srv, betterStack };
}

async function starteHermes(t, optionen) {
  const srv = await starteHermesAufTestdatenbank(optionen);
  t.after(() => srv.stop());
  await srv.hintergrund.abwarten();
  return srv;
}

const statusDerUebersicht = async (srv) => (await abrufMitFrist(`${srv.localUrl}/api/minutenverbrauch`)).status;

test("Hat eine ältere Fassung von Hermes die Preisliste heute ohne Beschreibungen geladen, lädt Hermes sie beim Start neu, obwohl Telnyx denselben Link nennt", ZEITGRENZE, async (t) => {
  const { srv } = await starteMitListeVomAltenCode(t, sendeGanz(DATEI));

  assert.deepEqual(
    { preis: await srv.preisJeMinute(ITALIENISCHES_HANDY), uebersicht: await statusDerUebersicht(srv) },
    { preis: PREIS_AUS_DER_DATEI, uebersicht: 200 },
  );
});

test("Scheitert das Neuladen einer Preisliste ohne Beschreibungen, gelten für Anrufe die alten Preise weiter, und der Betreiber erfährt es", ZEITGRENZE, async (t) => {
  const { srv, betterStack } = await starteMitListeVomAltenCode(t, sendeNichtGefunden);

  assert.deepEqual(
    {
      preis: await srv.preisJeMinute(ITALIENISCHES_HANDY),
      uebersicht: await statusDerUebersicht(srv),
      meldungen: betterStack.meldungen.map(({ id, status }) => ({ id, status })),
    },
    { preis: PREIS_VOM_ALTEN_CODE, uebersicht: 503, meldungen: [{ id: "preisliste:laden", status: "alert" }] },
  );
});

test("Nennt Telnyx in der ganzen Preisliste keine Beschreibung, lädt Hermes sie trotzdem nicht jede Stunde neu", ZEITGRENZE, async (t) => {
  const { datei, umgebung } = await starteTelnyxMitPreisliste(t, sendeGanz(DATEI.replace("Italy - Mobile", "")));
  const srv = await starteHermes(t, { env: umgebung, vorStart: LEERE_PREISLISTE });
  await srv.hintergrund.anhalten();
  await srv.uhr.anhalten();

  await srv.uhr.vorstellen(STUNDE_MS);
  await srv.hintergrund.starte("preisliste");

  assert.deepEqual(
    { dateiGeladen: datei.anfragen.length, preis: await srv.preisJeMinute(ITALIENISCHES_HANDY), uebersicht: await statusDerUebersicht(srv) },
    { dateiGeladen: 1, preis: PREIS_AUS_DER_DATEI, uebersicht: 503 },
  );
});
