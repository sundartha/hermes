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
  urteilVon,
} from "./aufraeumen-welt.js";

const TAKT_HOECHSTENS_MIN = 5;
const ZWEITER_AUSGEHENDER = 2;
const DRITTER_AUSGEHENDER = 3;
const FUENF_MINUTEN_S = 300;
const GESPRAECH_61_S = Object.freeze({ abgehoben: true, klingeltS: 60, dauerS: 61 });
const UNBEKANNTER_ANRUF = "call_ohne_zeile";

const alleWerte = (text, wort) => [
  ...new Set(
    [...text.matchAll(new RegExp(`${wort}:? ([-−+]?\\d+)`, "gi"))].map(([, wert]) =>
      Number(wert.replace("−", "-")),
    ),
  ),
];

function nenntDieAbweichung(lauf, grund, { kunde, gebucht, erwartet, unterschied }) {
  const genannt = [...lauf.emails].filter(([, email]) => grund.includes(email));
  assert.deepEqual(
    genannt.map(([nummer]) => nummer),
    [kunde],
    `der Grund nennt genau den betroffenen Kunden, war: ${grund}`,
  );
  assert.deepEqual(
    {
      gebucht: alleWerte(grund, "gebucht"),
      erwartet: alleWerte(grund, "erwartet"),
      unterschied: alleWerte(grund, "unterschied"),
    },
    { gebucht: [gebucht], erwartet: [erwartet], unterschied: [unterschied] },
    `der Grund nennt genau diese Abweichung, war: ${grund}`,
  );
}

test("Lastlauf aufraeumen: sind fuer 61 Sekunden ab dem Abheben 2 Minuten gebucht, ohne das Klingeln mitzuzaehlen, ist er ohne Warten gruen, auch wenn daneben andere Verbrauchsbelege stehen", async (t) => {
  const gespraech = { ...GESPRAECH_61_S, gebucht: 2 };
  const lauf = await laufeAufraeumen(t, {
    anrufe: { [AUSGEHEND]: gespraech, [EINGEHEND]: gespraech },
    belege: [
      { kunde: AUSGEHEND, anruf: anrufVon(AUSGEHEND), id: "ue_ki", art: "ai_token", minuten: 900 },
    ],
  });
  if (!lauf) return;
  istGruen(lauf);
  assert.equal(lauf.gewartetMin, 0);
});

test("Lastlauf aufraeumen: sind fuer 61 Sekunden mit Minutenfaktor 3 genau 6 Minuten gebucht, ist er gruen", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    anrufe: { [AUSGEHEND]: { ...GESPRAECH_61_S, minutenfaktor: 3, gebucht: 6 } },
  });
  if (!lauf) return;
  istGruen(lauf);
});

const anrufDes = (kunde, eigenes) => ({ anrufe: { [kunde]: eigenes } });
const ABWEICHUNGEN = [
  [
    "fuer 61 Sekunden ist nur 1 Minute gebucht",
    anrufDes(AUSGEHEND, { ...GESPRAECH_61_S, gebucht: 1 }),
    { kunde: AUSGEHEND, gebucht: 1, erwartet: 2, unterschied: -1 },
  ],
  [
    "fuer 61 Sekunden sind 3 Minuten gebucht",
    anrufDes(AUSGEHEND, { ...GESPRAECH_61_S, gebucht: 3 }),
    { kunde: AUSGEHEND, gebucht: 3, erwartet: 2, unterschied: 1 },
  ],
  [
    "zu einem abgehobenen ausgehenden Anruf fehlt der Beleg",
    anrufDes(AUSGEHEND, GESPRAECH_61_S),
    { kunde: AUSGEHEND, gebucht: 0, erwartet: 2, unterschied: -2 },
  ],
  [
    "zu einem abgehobenen eingehenden Anruf fehlt der Beleg",
    anrufDes(EINGEHEND, GESPRAECH_61_S),
    { kunde: EINGEHEND, gebucht: 0, erwartet: 2, unterschied: -2 },
  ],
  [
    "ein nie abgehobener Anruf hat einen Beleg",
    anrufDes(AUSGEHEND, { status: "failed", dauerS: 61, gebucht: 1 }),
    { kunde: AUSGEHEND, gebucht: 1, erwartet: 0, unterschied: 1 },
  ],
  [
    "zu einem Beleg gibt es keinen Anruf",
    { belege: [{ kunde: AUSGEHEND, anruf: UNBEKANNTER_ANRUF, minuten: 4 }] },
    { kunde: AUSGEHEND, gebucht: 4, erwartet: 0, unterschied: 4 },
  ],
  [
    "der Anruf zu einem Beleg gehoert einem anderen Kunden",
    {
      belege: [
        { kunde: AUSGEHEND, anruf: anrufVon(ZWEITER_AUSGEHENDER), id: "ue_vertauscht", minuten: 4 },
      ],
    },
    { kunde: AUSGEHEND, gebucht: 4, erwartet: 0, unterschied: 4 },
  ],
];

for (const [name, fall, abweichung] of ABWEICHUNGEN) {
  test(`Lastlauf aufraeumen: passen die gebuchten Minuten nicht zum Gespraech, ist er rot und nennt Kunde, gebuchte und erwartete Minuten und den Unterschied: ${name}`, async (t) => {
    const lauf = await laufeAufraeumen(t, fall);
    if (!lauf) return;
    nenntDieAbweichung(lauf, einzigerGrund(lauf), abweichung);
  });
}

test("Lastlauf aufraeumen: ist ein Gespraech doppelt gebucht, ist er rot und nennt den Kunden und den Unterschied", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    ...anrufDes(AUSGEHEND, { ...GESPRAECH_61_S, gebucht: 2 }),
    belege: [{ kunde: AUSGEHEND, anruf: anrufVon(AUSGEHEND), id: "ue_doppelt", minuten: 2 }],
  });
  if (!lauf) return;
  const grund = einzigerGrund(lauf);
  assert.ok(grund.includes(lauf.emails.get(AUSGEHEND)), grund);
  assert.deepEqual(alleWerte(grund, "unterschied"), [2], grund);
});

test("Lastlauf aufraeumen: ist bei einem Kunden ein Anruf eine Minute zu hoch und einer eine Minute zu niedrig gebucht, ist er rot und nennt beide Unterschiede", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    ...anrufDes(AUSGEHEND, { ...GESPRAECH_61_S, gebucht: 3 }),
    weitere: [{ kunde: AUSGEHEND, id: "call_zu_niedrig", ...GESPRAECH_61_S, gebucht: 1 }],
  });
  if (!lauf) return;
  const { gruen, gruende } = urteilVon(lauf);
  const text = gruende.join(" | ");
  assert.equal(gruen, false);
  assert.ok(text.includes(lauf.emails.get(AUSGEHEND)), text);
  assert.deepEqual(
    alleWerte(text, "unterschied").toSorted((links, rechts) => links - rechts),
    [-1, 1],
    text,
  );
});

test("Lastlauf aufraeumen: Belege aus frueheren Laeufen desselben Kunden zaehlen nicht mit, auch wenn es ihren Anruf nicht mehr gibt", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    ...anrufDes(AUSGEHEND, { ...GESPRAECH_61_S, gebucht: 1 }),
    weitere: [
      { kunde: AUSGEHEND, id: "call_von_frueher", vorMinuten: 5, ...GESPRAECH_61_S, gebucht: 7 },
    ],
    belege: [{ kunde: AUSGEHEND, anruf: UNBEKANNTER_ANRUF, minuten: 9, vorMinuten: 5 }],
  });
  if (!lauf) return;
  nenntDieAbweichung(lauf, einzigerGrund(lauf), {
    kunde: AUSGEHEND,
    gebucht: 1,
    erwartet: 2,
    unterschied: -1,
  });
});

test("Lastlauf aufraeumen: begann ein Anruf vor dem Lauf und wurde erst danach abgehoben, gilt sein richtiger Beleg nicht als Beleg ohne Anruf", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    weitere: [
      {
        kunde: AUSGEHEND,
        id: "call_von_frueher",
        vorMinuten: 5,
        ...GESPRAECH_61_S,
        klingeltS: FUENF_MINUTEN_S,
        gebucht: 2,
      },
    ],
  });
  if (!lauf) return;
  istGruen(lauf);
});

test("Lastlauf aufraeumen: kommt der fehlende Beleg erst waehrend der Nachschau, wartet er darauf, wird gruen und hoert dann auf", async (t) => {
  const minute = 12;
  const lauf = await laufeAufraeumen(t, {
    ...anrufDes(AUSGEHEND, { ...GESPRAECH_61_S, nachgebucht: 2 }),
    belegNachMin: { [anrufVon(AUSGEHEND)]: minute },
  });
  if (!lauf) return;
  istGruen(lauf);
  assert.ok(
    lauf.gewartetMin >= minute && lauf.gewartetMin <= minute + TAKT_HOECHSTENS_MIN,
    `gewartet: ${lauf.gewartetMin} Minuten`,
  );
});

test("Lastlauf aufraeumen: treffen mehrere Maengel zugleich zu, nennt das Urteil jeden mit seinem Anruf oder Kunden", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    kunden: [EINGEHEND, AUSGEHEND, ZWEITER_AUSGEHENDER, DRITTER_AUSGEHENDER],
    gescheiterteAuflegebefehle: 0,
    anrufe: {
      [EINGEHEND]: { status: "active" },
      [AUSGEHEND]: { abgehoben: true, ergebnis: { auswertung: "offen" } },
      [DRITTER_AUSGEHENDER]: { ...GESPRAECH_61_S, gebucht: 1 },
    },
    plaetze: [{ kunde: ZWEITER_AUSGEHENDER, anruf: anrufVon(ZWEITER_AUSGEHENDER) }],
  });
  if (!lauf) return;
  const { gruen, gruende } = urteilVon(lauf);
  assert.equal(gruen, false);
  assert.equal(gruende.length, 5, gruende.join(" | "));
  for (const kunde of [EINGEHEND, AUSGEHEND, ZWEITER_AUSGEHENDER]) {
    const id = anrufVon(kunde);
    nenntGenauDieAnrufe(gruende.find((grund) => grund.includes(id)) ?? "", [id]);
  }
  const email = lauf.emails.get(DRITTER_AUSGEHENDER);
  nenntDieAbweichung(lauf, gruende.find((grund) => grund.includes(email)) ?? "", {
    kunde: DRITTER_AUSGEHENDER,
    gebucht: 1,
    erwartet: 2,
    unterschied: -1,
  });
  assert.ok(
    gruende.some((grund) => /aufleg/i.test(grund)),
    gruende.join(" | "),
  );
});
