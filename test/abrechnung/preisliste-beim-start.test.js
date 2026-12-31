import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { LEERE_PREISLISTE } from "../gemeinsam/preisliste-saat.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { anfragenNachDerPreisliste, DREI_ZEILEN, sendeGanz, starteTelnyxMitPreisliste } from "./preisliste-anbieter.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const HTTP_OK = 200;

async function starteHermes(t, env) {
  const srv = await starteHermesAufTestdatenbank({ env, vorStart: LEERE_PREISLISTE });
  t.after(() => srv.stop());
  await srv.hintergrund.abwarten();
  return srv;
}

async function zweimalGestartet(kontext) {
  const { nachbau, datei, umgebung } = await starteTelnyxMitPreisliste(kontext, sendeGanz(DREI_ZEILEN));
  const erster = await starteHermes(kontext, umgebung);
  const { link, zeilen } = (await erster.preislisteStand()) ?? {};
  const zweiter = await erster.neustart();
  kontext.after(() => zweiter.stop());
  await zweiter.hintergrund.abwarten();
  return { datei, nachDemErstenStart: { link, zeilen }, nachfragenBeiBeidenStarts: await anfragenNachDerPreisliste(nachbau) };
}

const { datei, nachDemErstenStart, nachfragenBeiBeidenStarts } = await zweimalGestartet(dateiKontext());

test("Startet Hermes ohne Preisliste, lädt es sie von der Adresse, die Telnyx nennt", () => {
  assert.deepEqual(nachDemErstenStart, { link: datei.link, zeilen: 3 });
});

test("Der Telnyx-Schlüssel geht beim Laden der Preisliste nicht an die Adresse der Datei", () => {
  assert.deepEqual(datei.anfragen, [{ pfad: "/preise/fassung-2026-12-28.csv", authorization: undefined }]);
});

test("Ist die Preisliste schon geladen, fragt Hermes beim nächsten Start nicht wieder danach", () => {
  assert.equal(nachfragenBeiBeidenStarts, 1, "nur der erste Start fragt Telnyx nach der Preisliste");
});

test("Ohne Telnyx-Schlüssel startet Hermes und fragt nicht nach der Preisliste", ZEITGRENZE, async (t) => {
  const { nachbau, umgebung } = await starteTelnyxMitPreisliste(t, sendeGanz(DREI_ZEILEN));
  const srv = await starteHermes(t, { ...umgebung, TELNYX_API_KEY: "" });
  assert.deepEqual(
    { healthz: (await abrufMitFrist(`${srv.localUrl}/healthz`)).status, anfragen: await anfragenNachDerPreisliste(nachbau) },
    { healthz: HTTP_OK, anfragen: 0 },
  );
});
