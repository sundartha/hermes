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
    await mitInstanzB(t, { anrufIds: ["call_lp_1"] }, async ({ b, langeAbfrage, abfragenOffen }) => {
      await uhrAnhalten(b);
      const abfrage = langeAbfrage(b, "call_lp_1");
      await abfragenOffen(1);
      await uhrVorstellen(b, HALTEFRIST_MS);
      assert.deepEqual(await abfrage, KEIN_EREIGNIS);
    });
  },
);

test(
  "Laufen zwei Instanzen auf derselben Datenbank, beendet die Testuhr der einen nur deren lange Abfrage, die der anderen wartet auf ihre eigene Uhr",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzB(t, { anrufIds: ["call_lp_2", "call_lp_3", "call_lp_4"] }, async ({ sql, b, starte, langeAbfrage, abfragenOffen }) => {
      const a = await starte();
      await uhrAnhalten(a);
      await uhrAnhalten(b);
      const beiA = langeAbfrage(a, "call_lp_2");
      const ersteBeiB = langeAbfrage(b, "call_lp_3");
      const zweiteBeiB = langeAbfrage(b, "call_lp_4");
      await abfragenOffen(3);

      await uhrVorstellen(a, HALTEFRIST_MS);
      assert.deepEqual(await beiA, KEIN_EREIGNIS, "A ist 22 Sekunden weiter, ihre Abfrage ist abgelaufen");

      await sql(BEENDEN_SQL, ["call_lp_4"]);
      assert.deepEqual(await zweiteBeiB, ENDE_DES_ANRUFS, "B war noch offen und meldet deshalb das spaetere Ende des Anrufs");
      await sql(BEENDEN_SQL, ["call_lp_3"]);
      assert.deepEqual(await ersteBeiB, ENDE_DES_ANRUFS, "B war auch eine Leserunde spaeter noch offen");

      const letzteBeiB = langeAbfrage(b, "call_lp_2");
      await abfragenOffen(1);
      await uhrVorstellen(b, HALTEFRIST_MS);
      assert.deepEqual(await letzteBeiB, KEIN_EREIGNIS, "B ist jetzt selbst 22 Sekunden weiter");
    });
  },
);
