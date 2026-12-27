import assert from "node:assert/strict";
import { test } from "node:test";

import { meldeLauf } from "../../scripts/last/staging.mjs";
import {
  anrufVon,
  AUSGEHEND,
  EINGEHEND,
  einzigerGrund,
  istGruen,
  laufeAufraeumen,
  nenntGenauDieAnrufe,
  OBERGRENZE_MIN,
  urteilVon,
} from "./aufraeumen-welt.js";

const TAKT_HOECHSTENS_MIN = 5;
const ZWEITER_AUSGEHENDER = 2;
const OHNE_AUSWERTUNG = Object.freeze({ abgehoben: true, ergebnis: {} });
const ERGEBNIS_OFFEN = Object.freeze({ abgehoben: true, ergebnis: { auswertung: "offen" } });
const ERGEBNIS_NICHT_MOEGLICH = Object.freeze({
  abgehoben: true,
  ergebnis: { auswertung: "nicht_moeglich" },
});

for (const [name, anrufe] of [
  ["ein ausgehender Anruf, dessen Auswertung offen bleibt", { [AUSGEHEND]: ERGEBNIS_OFFEN }],
  [
    "ein gescheiterter Anruf, dessen Auswertung offen bleibt",
    { [AUSGEHEND]: { ...ERGEBNIS_OFFEN, status: "failed" } },
  ],
  ["ein eingehender Anruf, dessen Auswertung offen bleibt", { [EINGEHEND]: ERGEBNIS_OFFEN }],
  ["zwei Anrufe", { [EINGEHEND]: ERGEBNIS_OFFEN, [AUSGEHEND]: ERGEBNIS_OFFEN }],
]) {
  test(`Lastlauf aufraeumen: wartet der Kunde ${OBERGRENZE_MIN} Minuten nach der Last noch auf das Ergebnis eines beendeten Anrufs, ist er rot und nennt Zahl und Kennungen: ${name}`, async (t) => {
    const lauf = await laufeAufraeumen(t, { anrufe });
    if (!lauf) return;
    const grund = einzigerGrund(lauf);
    nenntGenauDieAnrufe(grund, Object.keys(anrufe).map(anrufVon));
    assert.match(grund, /ergebnis/i);
    assert.equal(lauf.gewartetMin, OBERGRENZE_MIN);
  });
}

test("Lastlauf aufraeumen: laeuft ein Anruf noch und fehlt einem anderen das Ergebnis, nennt er beide getrennt", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    anrufe: { [EINGEHEND]: { status: "active" }, [AUSGEHEND]: ERGEBNIS_OFFEN },
  });
  if (!lauf) return;
  const { gruen, gruende } = urteilVon(lauf);
  assert.equal(gruen, false);
  assert.equal(gruende.length, 2, gruende.join(" | "));
  for (const kunde of [EINGEHEND, AUSGEHEND]) {
    const id = anrufVon(kunde);
    nenntGenauDieAnrufe(gruende.find((grund) => grund.includes(id)) ?? "", [id]);
  }
});

test("Lastlauf aufraeumen: fehlende Ergebnisse von vor dem Lauf und von fremden Kunden zaehlen nicht, nur das eigene", async (t) => {
  const weitere = [
    { kunde: AUSGEHEND, id: "call_von_frueher", vorMinuten: 5, ...ERGEBNIS_OFFEN },
    { email: "k6-bestand-7@last.invalid", id: "call_eines_fremden", ...ERGEBNIS_OFFEN },
  ];
  const lauf = await laufeAufraeumen(t, { anrufe: { [AUSGEHEND]: ERGEBNIS_OFFEN }, weitere });
  if (!lauf) return;
  nenntGenauDieAnrufe(einzigerGrund(lauf), [anrufVon(AUSGEHEND)]);
});

for (const [name, anruf, endetNachMin] of [
  ["der Anruf bei k6-Ende schon beendet war", ERGEBNIS_OFFEN, {}],
  [
    "der Anruf selbst erst nach k6 endet",
    { ...ERGEBNIS_OFFEN, status: "active" },
    { [anrufVon(AUSGEHEND)]: 6 },
  ],
]) {
  test(`Lastlauf aufraeumen: kommt das Ergebnis erst waehrend der Nachschau, wartet er darauf, wird gruen und hoert dann auf, wenn ${name}`, async (t) => {
    const minute = 36;
    const lauf = await laufeAufraeumen(t, {
      anrufe: { [AUSGEHEND]: anruf },
      endetNachMin,
      ergebnisNachMin: { [anrufVon(AUSGEHEND)]: minute },
    });
    if (!lauf) return;
    istGruen(lauf);
    assert.ok(
      lauf.gewartetMin >= minute && lauf.gewartetMin <= minute + TAKT_HOECHSTENS_MIN,
      `gewartet: ${lauf.gewartetMin} Minuten`,
    );
  });
}

function zusammenfassungVon(lauf) {
  const texte = [];
  meldeLauf(
    lauf,
    { GITHUB_STEP_SUMMARY: "zusammenfassung.md" },
    { schreibe: () => {}, haengeAn: (_datei, text) => texte.push(text), ausgabe: () => {} },
  );
  const abschnitt = texte
    .join("")
    .split(/^## /m)
    .find((text) => text.startsWith("Aufräumen"));
  assert.ok(abschnitt, "die Zusammenfassung hat einen Abschnitt „Aufräumen“");
  return abschnitt;
}

test("Lastlauf aufraeumen: steht fest, dass ein Ergebnis nicht moeglich ist, ist er ohne Warten gruen, und die Zusammenfassung nennt die Zahl solcher Anrufe", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    kunden: [0, 1, 2, 3],
    gescheiterteAuflegebefehle: 7,
    anrufe: {
      [AUSGEHEND]: ERGEBNIS_NICHT_MOEGLICH,
      [ZWEITER_AUSGEHENDER]: ERGEBNIS_NICHT_MOEGLICH,
    },
  });
  if (!lauf) return;
  istGruen(lauf);
  assert.equal(lauf.gewartetMin, 0);
  const zusammenfassung = zusammenfassungVon(lauf);
  assert.ok(
    zusammenfassung
      .split(/[,\n]/)
      .some((angabe) => /ergebnis/i.test(angabe) && /(?<!\d)2(?!\d)/.test(angabe)),
    `die Zusammenfassung nennt 2 Anrufe ohne mögliches Ergebnis, war: ${zusammenfassung}`,
  );
});

for (const [name, kunde, anruf] of [
  ["ein abgehobener ausgehender Anruf ohne Auswertung", AUSGEHEND, OHNE_AUSWERTUNG],
  ["ein abgehobener eingehender Anruf ohne Auswertung", EINGEHEND, OHNE_AUSWERTUNG],
  ["ein gescheiterter Anruf ohne Auswertung", AUSGEHEND, { status: "failed" }],
  ["ein abgebrochener Anruf ohne Auswertung", AUSGEHEND, { status: "cancelled" }],
  [
    "ein eingehender Anruf mit verfehltem Ziel und ohne Ergebniskarte",
    EINGEHEND,
    { abgehoben: true, ergebnis: { zielErreicht: "false" } },
  ],
  [
    "ein eingehender Anruf mit Ergebniskarte und unklarem Ziel",
    EINGEHEND,
    { abgehoben: true, ergebnis: { zielErreicht: "unclear", karte: { reached: "person", counterpartyAnswer: null, nextSteps: [] } } },
  ],
]) {
  test(`Lastlauf aufraeumen: wartet der Kunde auf nichts mehr, ist er ohne Warten gruen: ${name}`, async (t) => {
    const lauf = await laufeAufraeumen(t, { anrufe: { [kunde]: anruf } });
    if (!lauf) return;
    istGruen(lauf);
    assert.equal(lauf.gewartetMin, 0);
  });
}
