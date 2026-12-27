import assert from "node:assert/strict";
import test from "node:test";

import { postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { FREMDER, HALTEFRIST_MS, KEIN_EREIGNIS, ZEITGRENZE_MS, mitInstanzB } from "./konsult-lesen-instanz-b.js";

const ANRUF = "call_klg_2";
const VERSTECKEN_SQL = "UPDATE call SET tenant_id = $2 WHERE id = $1";

test(
  "Verschwindet der Anruf waehrend des Haltens aus der Lesung, liefert der Abruf none statt des Endes",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitInstanzB(t, { anrufIds: [ANRUF] }, async ({ sql, b, langeAbfrage, abfragenOffen }) => {
      await uhrAnhalten(b);
      const abruf = langeAbfrage(b, ANRUF);
      await abfragenOffen(1);
      await sql(VERSTECKEN_SQL, [ANRUF, FREMDER.id]);
      await uhrVorstellen(b, HALTEFRIST_MS);
      assert.deepEqual(await abruf, KEIN_EREIGNIS);
    });
  },
);
