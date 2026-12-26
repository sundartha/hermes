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
const VON_FRUEHER = "call_von_frueher";
const PLATZ_VON_FRUEHER = Object.freeze({ kunde: AUSGEHEND, anruf: VON_FRUEHER });
const VOR_DEM_LAUF = Object.freeze({ kunde: AUSGEHEND, id: VON_FRUEHER, vorMinuten: 300 });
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

test("Lastlauf aufraeumen: haengt bei einem Kunden noch ein Anruf von vor dem Lauf und belegt seinen Leitungsplatz, wird der Lauf trotzdem gruen und wartet nicht darauf", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    weitere: [{ ...VOR_DEM_LAUF, status: "active" }],
    plaetze: [PLATZ_VON_FRUEHER],
  });
  if (!lauf) return;
  istGruen(lauf);
  assert.equal(lauf.gewartetMin, 0);
});

test("Lastlauf aufraeumen: haengt ein Anruf von vor dem Lauf und belegt ein beendeter Anruf desselben Kunden noch einen Leitungsplatz, nennt der Lauf nur den beendeten", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    weitere: [{ ...VOR_DEM_LAUF, status: "active" }],
    plaetze: [PLATZ_VON_FRUEHER, EIGENER_PLATZ],
  });
  if (!lauf) return;
  const grund = einzigerGrund(lauf);
  nenntGenauDieAnrufe(grund, [EIGENER_PLATZ.anruf]);
  assert.match(grund, /platz|plätze/i);
});

test("Lastlauf aufraeumen: belegt ein Anruf noch einen Leitungsplatz, der schon vor dem Lauf beendet war, ist der Lauf rot und nennt ihn", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    weitere: [{ ...VOR_DEM_LAUF, status: "completed" }],
    plaetze: [PLATZ_VON_FRUEHER],
  });
  if (!lauf) return;
  const grund = einzigerGrund(lauf);
  nenntGenauDieAnrufe(grund, [VON_FRUEHER]);
  assert.match(grund, /platz|plätze/i);
});
