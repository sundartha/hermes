import { test } from "node:test";
import assert from "node:assert/strict";

import { runnerWieNodePostgres } from "../gemeinsam/bigint-als-text.js";
import { legeAnrufeAn, makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

test("Minutenfaktor, Kosten, Schweigezähler und Abfragezeitpunkt eines gespeicherten Anrufs sind Zahlen, obwohl der Datenbanktreiber sie als Text liefert", async () => {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const speicher = makePgStore(runnerWieNodePostgres(db));
  await speicher.init();
  await legeAnrufeAn(db, [
    {
      id: "call_zahlen",
      tenantId: "t_anrufzahlen",
      direction: "outbound",
      endedAt: "2026-03-01T08:19:49.000Z",
      minutenfaktor: 2,
      actualCostMicroCents: 4102,
      noSpeechStreak: 3,
      consultPolledAtMs: 1760000000063,
    },
  ]);

  const { minutenfaktor, actualCostMicroCents, noSpeechStreak, consultPolledAtMs } = await speicher.leseCallUngebunden("call_zahlen");

  assert.deepStrictEqual(
    { minutenfaktor, actualCostMicroCents, noSpeechStreak, consultPolledAtMs },
    { minutenfaktor: 2, actualCostMicroCents: 4102, noSpeechStreak: 3, consultPolledAtMs: 1760000000063 },
  );
});
