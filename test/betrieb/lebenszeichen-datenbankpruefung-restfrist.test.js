import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";

import { starteLebenszeichen } from "../../src/betrieb/eingang.ts";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";

const HERZSCHLAG_TAKT_MS = 20;
const VERZUG_GRENZE_MS = 60_000;
const PRUEFFRIST_MS = 1000;
const VERBINDUNGSAUFBAU_MS = 250;
const RESTFRIST_MS = PRUEFFRIST_MS - VERBINDUNGSAUFBAU_MS;
const MONOTONER_BEGINN_MS = 5000;
const ADRESSE = "http://127.0.0.1:9/herzschlag";
const PRUEFABFRAGE = "SELECT 1";
const UNERREICHBARE_DATENBANK = "postgres://hermes@127.0.0.1:9/hermes";

function gestellterTakt() {
  const takte = new Map();
  return {
    zeit: {
      jetzt: () => MONOTONER_BEGINN_MS,
      planeTakt: (aufgabe, abstandMs) => takte.set(abstandMs, aufgabe),
    },
    takt: (abstandMs) => takte.get(abstandMs),
  };
}

test("lebenszeichen-datenbankpruefung-restfrist: dauert der Verbindungsaufbau 250 ms der monotonen Uhr, bekommt die Pruefabfrage genau die restlichen 750 ms der Frist von 1000 ms", async (t) => {
  const monoton = { ms: MONOTONER_BEGINN_MS };
  t.mock.method(performance, "now", () => monoton.ms);
  t.mock.method(pg.Client.prototype, "connect", async () => {
    monoton.ms += VERBINDUNGSAUFBAU_MS;
  });
  const abfrageFristen = [];
  t.mock.method(pg.Client.prototype, "query", async (abfrage) => {
    if (abfrage.text === PRUEFABFRAGE) abfrageFristen.push(abfrage.query_timeout);
    return { rows: [{ "?column?": 1 }] };
  });
  const meldungen = [];
  t.mock.method(globalThis, "fetch", async (adresse) => {
    meldungen.push(String(adresse));
    return new Response(null, { status: 200 });
  });
  const uhr = gestellterTakt();
  starteLebenszeichen(
    {
      herzschlagUrl: ADRESSE,
      herzschlagTaktMs: HERZSCHLAG_TAKT_MS,
      herzschlagVerzugGrenzeMs: VERZUG_GRENZE_MS,
      herzschlagFristMs: PRUEFFRIST_MS,
    },
    pgSpeicherKonfiguration(UNERREICHBARE_DATENBANK),
    uhr.zeit,
  );

  await uhr.takt(HERZSCHLAG_TAKT_MS)();

  assert.deepEqual(meldungen, [ADRESSE], "nach gelungener Datenbankpruefung meldet das Lebenszeichen den Herzschlag");
  assert.deepEqual(
    abfrageFristen,
    [RESTFRIST_MS],
    "die Pruefabfrage bekommt als query_timeout die Frist abzueglich der auf der monotonen Uhr verstrichenen Zeit des Verbindungsaufbaus",
  );
});
