import assert from "node:assert/strict";
import test from "node:test";

import { postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { HALTEFRIST_MS, KEIN_EREIGNIS, ZEITGRENZE_MS, mitInstanzB } from "./konsult-lesen-instanz-b.js";

const BEENDEN_SQL = "UPDATE call SET status = 'completed' WHERE id = $1";
const ENDE_DES_ANRUFS = Object.freeze({ event: "done", eventId: null, questions: [] });

test(
  "Auf echtem Postgres endet die lange Abfrage eines laufenden Anrufs mit none, sobald die Testuhr 22 Sekunden weiter steht",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzB(t, { anrufIds: ["call_lp_1"] }, async ({ b, wartendeAbfrage }) => {
      await uhrAnhalten(b);
      const { abruf } = await wartendeAbfrage(b, "call_lp_1");
      await uhrVorstellen(b, HALTEFRIST_MS);
      assert.deepEqual(await abruf, KEIN_EREIGNIS);
    });
  },
);

test(
  "Laufen zwei Instanzen auf derselben Datenbank, beendet die Testuhr der einen nur deren lange Abfrage, die der anderen wartet auf ihre eigene Uhr",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzB(t, { anrufIds: ["call_lp_2", "call_lp_3", "call_lp_4"] }, async ({ sql, b, starte, wartendeAbfrage }) => {
      const a = await starte();
      await uhrAnhalten(a);
      await uhrAnhalten(b);
      const beiA = await wartendeAbfrage(a, "call_lp_2");
      const ersteBeiB = await wartendeAbfrage(b, "call_lp_3");
      const zweiteBeiB = await wartendeAbfrage(b, "call_lp_4");

      await uhrVorstellen(a, HALTEFRIST_MS);
      assert.deepEqual(await beiA.abruf, KEIN_EREIGNIS, "A ist 22 Sekunden weiter, ihre Abfrage ist abgelaufen");

      await sql(BEENDEN_SQL, ["call_lp_4"]);
      assert.deepEqual(await zweiteBeiB.abruf, ENDE_DES_ANRUFS, "B war noch offen und meldet deshalb das spaetere Ende des Anrufs");
      await sql(BEENDEN_SQL, ["call_lp_3"]);
      assert.deepEqual(await ersteBeiB.abruf, ENDE_DES_ANRUFS, "B war auch eine Leserunde spaeter noch offen");

      const letzteBeiB = await wartendeAbfrage(b, "call_lp_2");
      await uhrVorstellen(b, HALTEFRIST_MS);
      assert.deepEqual(await letzteBeiB.abruf, KEIN_EREIGNIS, "B ist jetzt selbst 22 Sekunden weiter");
    });
  },
);
