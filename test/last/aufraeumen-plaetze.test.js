import assert from "node:assert/strict";
import { test } from "node:test";

import {
  anrufVon,
  AUSGEHEND,
  EINGEHEND,
  einzigerGrund,
  istGruen,
  laufeAufraeumen,
  nenntGenauDieAnrufe,
  OBERGRENZE_MIN,
} from "./aufraeumen-welt.js";

const TAKT_HOECHSTENS_MIN = 5;
const FREMDER = "k6-bestand-7@last.invalid";
const EIGENER_PLATZ = Object.freeze({ kunde: AUSGEHEND, anruf: anrufVon(AUSGEHEND) });

for (const [name, plaetze] of [
  ["ein Anruf", [EIGENER_PLATZ]],
  [
    "ein Anruf mit Plaetzen bei zwei Anbietern",
    [{ ...EIGENER_PLATZ, anbieter: ["elevenlabs", "telnyx"] }],
  ],
  [
    "zwei Anrufe",
    [EIGENER_PLATZ, { kunde: EINGEHEND, anruf: anrufVon(EINGEHEND), richtung: "eingehend" }],
  ],
  ["ein Anruf, den Hermes nicht mehr kennt", [{ kunde: AUSGEHEND, anruf: "call_ohne_zeile" }]],
]) {
  test(`Lastlauf aufraeumen: sind alle Anrufe beendet, aber ein Kunde belegt ${OBERGRENZE_MIN} Minuten nach der Last noch einen Leitungsplatz, ist er rot und nennt Zahl und Kennungen der Anrufe: ${name}`, async (t) => {
    const lauf = await laufeAufraeumen(t, { plaetze });
    if (!lauf) return;
    const grund = einzigerGrund(lauf);
    nenntGenauDieAnrufe(
      grund,
      plaetze.map(({ anruf }) => anruf),
    );
    assert.match(grund, /platz|plätze/i);
    assert.equal(lauf.gewartetMin, OBERGRENZE_MIN);
  });
}

test("Lastlauf aufraeumen: wird der letzte Leitungsplatz erst waehrend der Nachschau frei, wartet er darauf, wird gruen und hoert dann auf", async (t) => {
  const minute = 12;
  const lauf = await laufeAufraeumen(t, {
    plaetze: [EIGENER_PLATZ],
    platzFreiNachMin: { [EIGENER_PLATZ.anruf]: minute },
  });
  if (!lauf) return;
  istGruen(lauf);
  assert.ok(
    lauf.gewartetMin >= minute && lauf.gewartetMin <= minute + TAKT_HOECHSTENS_MIN,
    `gewartet: ${lauf.gewartetMin} Minuten`,
  );
});

test("Lastlauf aufraeumen: der Leitungsplatz eines fremden Kunden und ein abgelaufener Warteplatz zaehlen nicht, nur der belegte eigene", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    plaetze: [
      EIGENER_PLATZ,
      { email: FREMDER, anruf: "call_eines_fremden" },
      {
        kunde: AUSGEHEND,
        anruf: "call_abgelaufen",
        richtung: "wartend",
        ablauf: "2026-01-01T00:00:00Z",
      },
    ],
  });
  if (!lauf) return;
  nenntGenauDieAnrufe(einzigerGrund(lauf), [EIGENER_PLATZ.anruf]);
});
