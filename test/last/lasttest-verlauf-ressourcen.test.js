import assert from "node:assert/strict";
import { test } from "node:test";

import { frueher, gemessen, mitRessourcen, ROUTE, zeigeVerlauf } from "./lasttest-verlauf-welt.js";
import { VOLL } from "./lasttest-zusammenfassung-welt.js";
import { hielt, OHNE_EREIGNISSCHLEIFE, stressDateien } from "./stress-dateien.js";

const RESSOURCEN = {
  serverCpu: { zeile: /^(?=.*CPU)(?=.*Server)/i, frueher: [40, 42, 41], durchschnitt: "41 %", spanne: "40 bis 42 %", knapp: 45, zuViel: 46, einheit: " %" },
  serverSpeicher: { zeile: /^(?=.*Arbeitsspeicher)(?=.*Server)/i, frueher: [60, 62, 61], durchschnitt: "61 %", spanne: "60 bis 62 %", knapp: 67, zuViel: 68, einheit: " %" },
  datenbankCpu: { zeile: /^(?=.*CPU)(?=.*Datenbank)/i, frueher: [19, 21, 20], durchschnitt: "20 %", spanne: "19 bis 21 %", knapp: 21.8, zuViel: 22.4, einheit: " %" },
  datenbankSpeicher: { zeile: /^(?=.*Arbeitsspeicher)(?=.*Datenbank)/i, frueher: [49, 51, 50], durchschnitt: "50 %", spanne: "49 bis 51 %", knapp: 54, zuViel: 56, einheit: " %" },
  wartend: { zeile: /wartende/i, frueher: [19, 21, 20], durchschnitt: "20", spanne: "19 bis 21", knapp: 23, zuViel: 24, einheit: "" },
  ereignisschleife: { zeile: /Ereignisschleife/i, frueher: [48, 52, 50], durchschnitt: "50 ms", spanne: "48 bis 52 ms", knapp: 57, zuViel: 58, einheit: " ms" },
};
const STUFE = /höchste Stufe ohne Engpass/i;
const NICHT_GEMESSEN = "–";

const jeRessource = (wert) => Object.fromEntries(Object.entries(RESSOURCEN).map(([name, angaben]) => [name, wert(angaben)]));
const fruehere = (inhalte) => inhalte.map((inhalt) => frueher(inhalt));
const DREI_FRUEHERE = [0, 1, 2].map((stelle) => mitRessourcen(jeRessource(({ frueher: werte }) => werte[stelle])));

function einzigeZeile(seite, muster) {
  const zeilen = seite.zeilenZu(muster);
  assert.equal(zeilen.length, 1, `auf der Seite steht genau eine Zeile ${muster}: ${seite.roh}`);
  return zeilen[0];
}

for (const [fall, feld, urteil] of [["deutlich mehr als sonst", "zuViel", "auffällig"], ["etwas mehr als sonst", "knapp", "unauffällig"]]) {
  test(`Lasttest: braucht ein Lauf ${fall} CPU, Arbeitsspeicher, wartende Datenbankzugriffe und Ereignisschleife, steht jede Zahl neben den letzten Läufen und heißt ${urteil}`, async () => {
    const seite = await zeigeVerlauf({ vorher: fruehere(DREI_FRUEHERE), dieser: mitRessourcen(jeRessource((angaben) => angaben[feld])) });
    const gezeigt = jeRessource(({ zeile }) => {
      const { letzter, durchschnitt, spanne, dieser, urteil: genannt } = einzigeZeile(seite, zeile);
      return { letzter, durchschnitt, spanne, dieser, urteil: genannt };
    });
    assert.deepEqual(gezeigt, jeRessource(({ frueher: werte, durchschnitt, spanne, einheit, ...angaben }) => ({ letzter: `${werte[2]}${einheit}`, durchschnitt, spanne, dieser: `${angaben[feld]}${einheit}`, urteil })));
  });
}

for (const [anzahl, urteil] of [[3, "nicht vergleichbar"], [2, "noch kein Verlauf"]]) {
  test(`Lasttest: wurde CPU, Arbeitsspeicher, Datenbankstau und Ereignisschleife in diesem Lauf nicht gemessen, steht nach ${anzahl} früheren Läufen „${urteil}“ und keine 0`, async () => {
    const seite = await zeigeVerlauf({ vorher: fruehere(DREI_FRUEHERE.slice(0, anzahl)), dieser: mitRessourcen({}) });
    const gezeigt = jeRessource(({ zeile }) => {
      const { dieser, unterschied, urteil: genannt } = einzigeZeile(seite, zeile);
      return { dieser, unterschied, urteil: genannt };
    });
    assert.deepEqual(gezeigt, jeRessource(() => ({ dieser: NICHT_GEMESSEN, unterschied: NICHT_GEMESSEN, urteil })));
  });
}

test("Lasttest: hat ein früherer Lauf CPU, Arbeitsspeicher, Datenbankstau und Ereignisschleife nicht gemessen, zählt er dort nicht als 0", async () => {
  const seite = await zeigeVerlauf({ vorher: fruehere([...DREI_FRUEHERE, mitRessourcen({})]), dieser: mitRessourcen(jeRessource(({ zuViel }) => zuViel)) });
  const gezeigt = jeRessource(({ zeile }) => {
    const { letzter, durchschnitt, spanne, urteil } = einzigeZeile(seite, zeile);
    return { letzter, durchschnitt, spanne, urteil };
  });
  assert.deepEqual(gezeigt, jeRessource(({ durchschnitt, spanne }) => ({ letzter: NICHT_GEMESSEN, durchschnitt, spanne, urteil: "auffällig" })));
});

test("Lasttest: hat kein Lauf CPU und Arbeitsspeicher der Datenbank gemessen, fehlen nur diese Zeilen", async () => {
  const ohneDatenbank = (werte) => mitRessourcen({ ...werte, datenbankCpu: undefined, datenbankSpeicher: undefined });
  const lauf = ohneDatenbank(jeRessource(({ knapp }) => knapp));
  const seite = await zeigeVerlauf({ vorher: fruehere([lauf, lauf, lauf]), dieser: lauf });
  assert.deepEqual(jeRessource(({ zeile }) => seite.zeilenZu(zeile).length), { ...jeRessource(() => 1), datenbankCpu: 0, datenbankSpeicher: 0 });
});

const ergebnis = (istMs = 150) => gemessen(istMs).ergebnis;
const stressHielt = (...stufen) => Promise.all(stufen.map((stufe) => hielt(ergebnis(), stufe)));
const zeigeStress = (vorher, dieser) => zeigeVerlauf({ art: "stress", vorher: fruehere(vorher), dieser });

for (const [fall, vorher, dieser, erwartet] of [
  ["hält nur noch 50 statt 60 bis 70 Anrufe je Minute aus", [60, 70, 70], 50, { letzter: "70", durchschnitt: "66.7", spanne: "60 bis 70", dieser: "50", urteil: "auffällig" }],
  ["hält 90 statt immer 100 Anrufe je Minute aus", [100, 100, 100], 90, { letzter: "100", durchschnitt: "100", spanne: "100 bis 100", dieser: "90", urteil: "auffällig" }],
  ["hält so viel aus wie der schwächste frühere Lauf", [60, 70, 70], 60, { letzter: "70", durchschnitt: "66.7", spanne: "60 bis 70", dieser: "60", urteil: "unauffällig" }],
  ["hält schon die erste Stufe nicht aus", [60, 70, 70], 0, { letzter: "70", durchschnitt: "66.7", spanne: "60 bis 70", dieser: "0", urteil: "auffällig" }],
]) {
  test(`Stresslauf: Hermes ${fall}: ${erwartet.urteil}`, async () => {
    const [neuer, ...alte] = await stressHielt(dieser, ...vorher);
    const { unterschied, ...gezeigt } = einzigeZeile(await zeigeStress(alte, neuer), STUFE);
    assert.deepEqual(gezeigt, erwartet, unterschied);
  });
}

const OHNE_MESSUNG = [
  ["in der ersten Stufe fehlt die Ereignisschleife", { endetBei: 5, dort: OHNE_EREIGNISSCHLEIFE }, null],
  ["bei 30 Anrufen je Minute fehlt die Ereignisschleife", { endetBei: 30, dort: OHNE_EREIGNISSCHLEIFE }, 20],
  ["bei 30 Anrufen je Minute fehlt die Zahl verlorener Anrufe", { endetBei: 30, dort: { verloreneAnrufe: undefined } }, 20],
  ["bei 30 Anrufen je Minute fehlen beide", { endetBei: 30, dort: { ...OHNE_EREIGNISSCHLEIFE, verloreneAnrufe: undefined } }, 20],
];

for (const [fall, ende, inDerDatei] of OHNE_MESSUNG) {
  test(`Stresslauf: endet die Steigerung nur, weil Messwerte fehlen (${fall}), ist die höchste Stufe nicht vergleichbar statt schlechter`, async () => {
    const dieser = await stressDateien(ergebnis(), ende);
    assert.equal(dieser.hoechsteStufeOhneEngpass, inDerDatei);
    const { dieser: jetzt, urteil } = einzigeZeile(await zeigeStress(await stressHielt(60, 70, 70), dieser), STUFE);
    assert.deepEqual({ jetzt, urteil }, { jetzt: NICHT_GEMESSEN, urteil: "nicht vergleichbar" });
  });
}

for (const [fall, verdirb] of [["fehlt", () => undefined], ["ist abgeschnitten", (kurve) => kurve.slice(0, 40)]]) {
  test(`Stresslauf: ${fall} die Kapazitätskurve, gilt die höchste Stufe als nicht gemessen, und der Verlauf steht trotzdem da`, async () => {
    const [neuer, ...alte] = await stressHielt(100, 60, 70, 70);
    const seite = await zeigeStress(alte, { ...neuer, kurve: verdirb(neuer.kurve) });
    const { dieser, urteil } = einzigeZeile(seite, STUFE);
    assert.deepEqual({ dieser, urteil }, { dieser: NICHT_GEMESSEN, urteil: "nicht vergleichbar" });
    assert.equal(seite.p95(ROUTE).urteil, "unauffällig");
  });
}

test("Stresslauf: ein früherer Lauf mit Messlücke verdeckt keinen Einbruch der höchsten Stufe, seine Antwortzeiten zählen weiter", async () => {
  const luecke = await stressDateien(ergebnis(190), { endetBei: 5, dort: OHNE_EREIGNISSCHLEIFE });
  const [neuer, ...alte] = await stressHielt(30, 60, 70, 70);
  const seite = await zeigeStress([...alte, luecke], neuer);
  const { spanne, dieser, urteil } = einzigeZeile(seite, STUFE);
  assert.deepEqual({ spanne, dieser, urteil }, { spanne: "60 bis 70", dieser: "30", urteil: "auffällig" });
  const p95 = seite.p95(ROUTE);
  assert.deepEqual([p95.letzter, p95.durchschnitt, p95.spanne], ["190 ms", "160 ms", "150 bis 190 ms"]);
});

test("Stresslauf: gehen in der letzten Stufe Anrufe verloren, zählt sie als gemessen, auch wenn dort zugleich ein Messwert fehlt", async () => {
  const dieser = await stressDateien(ergebnis(), { endetBei: 30, dort: { ...OHNE_EREIGNISSCHLEIFE, verloreneAnrufe: 3 } });
  const { dieser: jetzt, urteil } = einzigeZeile(await zeigeStress(await stressHielt(60, 70, 70), dieser), STUFE);
  assert.deepEqual({ jetzt, urteil }, { jetzt: "20", urteil: "auffällig" });
});

test("Lasttest: nur bei stress steht die höchste Stufe im Verlauf und dazu, dass die übrigen Zahlen für die erste Stufe gelten", async () => {
  const stress = await stressHielt(60, 70, 70, 70);
  const seiten = await Promise.all(VOLL.map(async (art) => {
    const [dieser, ...vorher] = art === "stress" ? stress : Array(4).fill(gemessen(150));
    return [art, await zeigeVerlauf({ art, vorher: fruehere(vorher), dieser })];
  }));
  const artenMit = (trifftZu) => seiten.filter(([, seite]) => trifftZu(seite)).map(([art]) => art);
  assert.deepEqual(artenMit((seite) => seite.zeilenZu(STUFE).length > 0), ["stress"]);
  assert.deepEqual(artenMit((seite) => /\berste[nr]? Stufe/i.test(seite.text)), ["stress"]);
});
