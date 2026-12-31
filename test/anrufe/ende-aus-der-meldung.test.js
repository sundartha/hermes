import assert from "node:assert/strict";
import { test } from "node:test";

import { endeUmAus } from "../../src/anrufe/anruf-abschluss.ts";

const JETZT = "2026-12-31T10:05:00.000Z";
const ABGEHOBEN = "2026-12-31T10:00:00.000Z";
const ZEHN_MINUTEN_S = 600;
const EINE_MINUTE_S = 60;

for (const { fall, gemeldetUm, hoechstdauerS = ZEHN_MINUTEN_S, endeUm } of [
  { fall: "zwischen Abheben und jetzt gilt", gemeldetUm: "2026-12-31T10:03:20.000Z", endeUm: "2026-12-31T10:03:20.000Z" },
  { fall: "in der Zukunft gilt nicht, der Anruf endet jetzt", gemeldetUm: "2026-12-31T11:00:00.000Z", endeUm: JETZT },
  { fall: "vor dem Abheben gilt nicht, der Anruf endet mit dem Abheben", gemeldetUm: "2026-12-31T09:50:00.000Z", endeUm: ABGEHOBEN },
  { fall: "fehlt oder ist unlesbar, der Anruf endet jetzt", gemeldetUm: undefined, endeUm: JETZT },
  { fall: "nach der Hoechstdauer gilt nicht, der Anruf endet an der Hoechstdauer", gemeldetUm: "2026-12-31T10:03:20.000Z", hoechstdauerS: EINE_MINUTE_S, endeUm: "2026-12-31T10:01:00.000Z" },
  { fall: "fehlt nach der Hoechstdauer, der Anruf endet an der Hoechstdauer", gemeldetUm: undefined, hoechstdauerS: EINE_MINUTE_S, endeUm: "2026-12-31T10:01:00.000Z" },
])
  test(`Meldet Telnyx das Ende eines Anrufs: die Zeitangabe ${fall}`, (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse(JETZT) });
    assert.equal(endeUmAus({ startedAt: "2026-12-31T09:59:50.000Z", answeredAt: ABGEHOBEN, maxDurationS: hoechstdauerS }, gemeldetUm), endeUm);
  });
