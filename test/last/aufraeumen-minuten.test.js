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

function abweichungenIn(lauf, grund) {
  const kundeZu = new Map([...lauf.emails].map(([kunde, email]) => [email, kunde]));
  const angaben = grund.split(/(?=\bcall_\w)|(?=k6-)/);
  const abweichungen = [];
  let kunde;
  for (const angabe of angaben) {
    kunde = kundeZu.get(angabe.match(/^k6-[^\s:,;()]+/)?.[0]) ?? kunde;
    const anruf = angabe.match(/^call_\w+/)?.[0];
    if (anruf !== undefined)
      abweichungen.push({
        kunde,
        anruf,
        gebucht: alleWerte(angabe, "gebucht"),
        erwartet: alleWerte(angabe, "erwartet"),
        unterschied: alleWerte(angabe, "unterschied"),
      });
  }
  return abweichungen;
}

const ZU_HOCH = "call_zu_hoch";
const DOPPELT = "call_doppelt";
const VON_FRUEHER = "call_von_frueher";
const FRUEHER_OHNE_ZEILE = "call_frueher_ohne_zeile";

const ABWEICHUNGEN = [
  { lage: "für 61 Sekunden ist 1 Minute gebucht", kunde: AUSGEHEND, anruf: anrufVon(AUSGEHEND), gebucht: 1, erwartet: 2, unterschied: -1 },
  { lage: "beim selben Kunden sind für 61 Sekunden 3 Minuten gebucht", kunde: AUSGEHEND, anruf: ZU_HOCH, gebucht: 3, erwartet: 2, unterschied: 1 },
  { lage: "der Beleg zu einem ausgehenden Gespräch fehlt", kunde: ZWEITER_AUSGEHENDER, anruf: anrufVon(ZWEITER_AUSGEHENDER), gebucht: 0, erwartet: 2, unterschied: -2 },
  { lage: "der Beleg zu einem eingehenden Gespräch fehlt", kunde: EINGEHEND, anruf: anrufVon(EINGEHEND), gebucht: 0, erwartet: 2, unterschied: -2 },
  { lage: "ein Gespräch ist doppelt gebucht", kunde: ZWEITER_AUSGEHENDER, anruf: DOPPELT, gebucht: 4, erwartet: 2, unterschied: 2 },
  { lage: "ein nie abgehobener Anruf ist gebucht", kunde: DRITTER_AUSGEHENDER, anruf: anrufVon(DRITTER_AUSGEHENDER), gebucht: 1, erwartet: 0, unterschied: 1 },
  { lage: "zu einem Beleg gibt es keinen Anruf", kunde: DRITTER_AUSGEHENDER, anruf: UNBEKANNTER_ANRUF, gebucht: 4, erwartet: 0, unterschied: 4 },
  { lage: "der Anruf zu einem Beleg gehört einem anderen Kunden", kunde: DRITTER_AUSGEHENDER, anruf: anrufVon(ZWEITER_AUSGEHENDER), gebucht: 4, erwartet: 0, unterschied: 4 },
];

const schluessel = ({ kunde, anruf }) => `Kunde ${kunde}, ${anruf}`;

test("Lastlauf aufräumen: Passen gebuchte Minuten nicht zum Gespräch, ist er rot und nennt je Anruf Kunde, gebuchte und erwartete Minuten und den Unterschied", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    kunden: [EINGEHEND, AUSGEHEND, ZWEITER_AUSGEHENDER, DRITTER_AUSGEHENDER],
    anrufe: {
      [EINGEHEND]: GESPRAECH_61_S,
      [AUSGEHEND]: { ...GESPRAECH_61_S, gebucht: 1 },
      [ZWEITER_AUSGEHENDER]: GESPRAECH_61_S,
      [DRITTER_AUSGEHENDER]: { status: "failed", dauerS: 61, gebucht: 1 },
    },
    weitere: [
      { kunde: AUSGEHEND, id: ZU_HOCH, ...GESPRAECH_61_S, gebucht: 3 },
      { kunde: ZWEITER_AUSGEHENDER, id: DOPPELT, ...GESPRAECH_61_S, gebucht: 2 },
      { kunde: AUSGEHEND, id: VON_FRUEHER, vorMinuten: 5, ...GESPRAECH_61_S, gebucht: 7 },
    ],
    belege: [
      { kunde: ZWEITER_AUSGEHENDER, anruf: DOPPELT, id: "ue_doppelt", minuten: 2 },
      { kunde: DRITTER_AUSGEHENDER, anruf: UNBEKANNTER_ANRUF, minuten: 4 },
      { kunde: DRITTER_AUSGEHENDER, anruf: anrufVon(ZWEITER_AUSGEHENDER), id: "ue_vertauscht", minuten: 4 },
      { kunde: AUSGEHEND, anruf: FRUEHER_OHNE_ZEILE, minuten: 9, vorMinuten: 5 },
    ],
  });
  if (!lauf) return;
  const genannt = abweichungenIn(lauf, einzigerGrund(lauf));

  for (const { lage, ...abweichung } of ABWEICHUNGEN)
    await t.test(lage, () => {
      const { gebucht, erwartet, unterschied } = abweichung;
      assert.deepEqual(
        genannt.filter((eintrag) => schluessel(eintrag) === schluessel(abweichung)),
        [{ ...abweichung, gebucht: [gebucht], erwartet: [erwartet], unterschied: [unterschied] }],
      );
    });
  await t.test("Anrufe und Belege aus früheren Läufen nennt er nicht", () => {
    assert.deepEqual(genannt.map(schluessel).toSorted(), ABWEICHUNGEN.map(schluessel).toSorted());
  });
});

test("Lastlauf aufräumen: Stimmen alle gebuchten Minuten, ist er ohne Warten grün: 61 Sekunden ab dem Abheben sind 2 Minuten, mit Minutenfaktor 3 sind es 6", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    anrufe: {
      [EINGEHEND]: { ...GESPRAECH_61_S, gebucht: 2 },
      [AUSGEHEND]: { ...GESPRAECH_61_S, gebucht: 2 },
      [ZWEITER_AUSGEHENDER]: { ...GESPRAECH_61_S, minutenfaktor: 3, gebucht: 6 },
    },
    weitere: [{ kunde: AUSGEHEND, id: "call_begann_vor_dem_lauf", vorMinuten: 5, ...GESPRAECH_61_S, klingeltS: FUENF_MINUTEN_S, gebucht: 2 }],
    belege: [{ kunde: AUSGEHEND, anruf: anrufVon(AUSGEHEND), id: "ue_ki", art: "ai_token", minuten: 900 }],
  });
  if (!lauf) return;
  istGruen(lauf);
  assert.equal(lauf.gewartetMin, 0);
});

test("Lastlauf aufräumen: Kommt der fehlende Beleg erst während der Nachschau, wartet er darauf, wird grün und hört dann auf", async (t) => {
  const minute = 12;
  const lauf = await laufeAufraeumen(t, {
    anrufe: { [AUSGEHEND]: { ...GESPRAECH_61_S, nachgebucht: 2 } },
    belegNachMin: { [anrufVon(AUSGEHEND)]: minute },
  });
  if (!lauf) return;
  istGruen(lauf);
  assert.ok(
    lauf.gewartetMin >= minute && lauf.gewartetMin <= minute + TAKT_HOECHSTENS_MIN,
    `gewartet: ${lauf.gewartetMin} Minuten`,
  );
});

test("Lastlauf aufräumen: Läuft ein Anruf noch, fehlt ein Ergebnis, ist ein Leitungsplatz belegt, stimmen Minuten nicht und scheiterte kein Auflegebefehl, nennt das Urteil alle fünf Mängel", async (t) => {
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
  const grundMit = (angabe) => gruende.find((grund) => grund.includes(angabe)) ?? "";
  nenntGenauDieAnrufe(grundMit("call_ausfall_0"), ["call_ausfall_0"]);
  nenntGenauDieAnrufe(grundMit("call_ausfall_1"), ["call_ausfall_1"]);
  nenntGenauDieAnrufe(grundMit("call_ausfall_2"), ["call_ausfall_2"]);
  assert.deepEqual(abweichungenIn(lauf, grundMit("call_ausfall_3")), [
    { kunde: DRITTER_AUSGEHENDER, anruf: "call_ausfall_3", gebucht: [1], erwartet: [2], unterschied: [-1] },
  ]);
  assert.match(gruende.join(" | "), /aufleg/i);
});
