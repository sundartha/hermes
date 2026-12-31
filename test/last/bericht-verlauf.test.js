import assert from "node:assert/strict";
import { test } from "node:test";

import { baueBericht } from "../../scripts/last/bericht.mjs";
import { FEHLT, GRUND, VERLORENE_ANRUFE, ersterSatz, laeufe, nenntZahl, zeigt, zeile } from "./bericht-welt.js";

const RUHIG = [100, 100, 100];

function verlauf(vorher, nachher, { alte = 3, neue = 1, ...weitere } = {}) {
  const bericht = baueBericht({ vorher: laeufe(vorher, alte), nachher: laeufe(nachher, neue), gepaart: false, ...weitere });
  return { ...bericht, satz: ersterSatz(bericht) };
}

const route = (istMs) => ({ routen: { route_app: { istMs } } });

for (const [name, vorher, nachher, unterschiedProzent, urteil] of [
  ["innerhalb der Spanne", [140, 150, 160], 158, 16 / 3, "unauffällig"],
  ["innerhalb einer weiten Spanne, aber über der Schwelle", [100, 150, 200], 190, 80 / 3, "unauffällig"],
  ["über der Spanne, aber unter der Schwelle", [140, 150, 160], 165, 10, "unauffällig"],
  ["über der Spanne und genau auf der Schwelle", [140, 150, 160], 172.5, 15, "unauffällig"],
  ["über der Spanne und über der Schwelle", [140, 150, 160], 200, 100 / 3, "auffällig"],
  ["unter der Spanne, aber unter der Schwelle", [140, 150, 160], 135, -10, "unauffällig"],
  ["unter der Spanne und über der Schwelle", [140, 150, 160], 100, -100 / 3, "auffällig"],
]) {
  test(`p95 einer Route ${name}: ${urteil}`, () => {
    const bericht = verlauf(route(vorher), route([nachher]));
    const eintrag = zeile(bericht, "istMs", "route_app");
    zeigt(eintrag, { vorher: 150, nachher, unterschiedProzent, urteil });
    assert.deepEqual(eintrag.spanne, { min: vorher[0], max: vorher[2] });
    assert.equal(bericht.urteil, urteil);
    assert.match(bericht.satz, new RegExp(`(?<!un)${urteil}`, "i"));
    assert.match(bericht.satz, /route_app/);
  });
}

for (const [name, vorher, letzter] of [
  ["steht der Wert des jüngsten früheren Laufs", [140, 160, 150], 150],
  ["bleibt der letzte Lauf leer, wenn er den Wert nicht gemessen hat", [140, 150, 160, FEHLT], null],
]) {
  test(`Neben Durchschnitt und Spanne ${name}`, () => {
    const bericht = verlauf(route(vorher), route([152]), { alte: vorher.length });
    assert.equal(zeile(bericht, "istMs", "route_app").letzter, letzter);
  });
}

test("Genau 3 % mehr Anweisungen sind trotz Rundungsrest unauffällig", () => {
  assert.equal(verlauf({ anweisungen: [40, 40, 40] }, { anweisungen: [41.2] }).urteil, "unauffällig");
});

test("Ein Leistungswert, der von 0 aus steigt, ist auffällig", () => {
  const bericht = verlauf({ serverCpuMs: [0, 0, 0] }, { serverCpuMs: [1] });
  zeigt(zeile(bericht, "serverCpuMs"), { vorher: 0, nachher: 1, unterschiedProzent: null, urteil: "auffällig" });
});

test("Mehrere neue Läufe zählen mit ihrem Durchschnitt, auch wenn es weniger sind als alte", () => {
  const bericht = verlauf(route([140, 150, 160]), route([100, 210]), { neue: 2 });
  zeigt(zeile(bericht, "istMs", "route_app"), { vorher: 150, nachher: 155, unterschiedProzent: 10 / 3, urteil: "unauffällig" });
});

test("Der erste Satz nennt die auffällige Kennzahl mit dem größten Unterschied, nach oben wie nach unten", () => {
  const bericht = verlauf({ anweisungen: RUHIG, ...route(RUHIG) }, { anweisungen: [40], ...route([150]) });
  assert.equal(bericht.urteil, "auffällig");
  assert.match(bericht.satz, /anweisungen/i);
});

test("Die Tabellen zeigen die Spanne der letzten Läufe neben Durchschnitt, neuem Wert und Urteil", () => {
  const { markdown } = verlauf(
    { anweisungen: [310, 320, 360], routen: { route_app: { mittelMs: [110, 120, 160], istMs: [410, 430, 510] } } },
    { anweisungen: [600], routen: { route_app: { mittelMs: [125], istMs: [900] } } },
  );
  for (const [kennzahl, belege] of [
    [/anweisungen/i, [310, 360, 330, 600, "auffällig"]],
    [/route_app/, [110, 160, 130, 125, "unauffällig", 410, 510, 450, 900, "auffällig"]],
  ]) {
    const zeilen = markdown.split("\n").filter((text) => text.startsWith("|") && kennzahl.test(text));
    assert.equal(zeilen.length, 1, markdown);
    for (const beleg of belege) assert.match(zeilen[0], new RegExp(`(?<![\\p{L}\\d])${beleg}(?![\\p{L}\\d])`, "u"));
  }
});

for (const [name, alte] of [["Zwei frühere Läufe", 2], ["Kein früherer Lauf", 0]]) {
  test(`${name} ergeben noch keinen Verlauf, auch nicht bei verlorenen Anrufen`, () => {
    const bericht = verlauf({ anweisungen: RUHIG }, { anweisungen: [900], verloreneAnrufe: [1] }, { alte });
    assert.deepEqual([...new Set(bericht.zeilen.map(({ urteil }) => urteil))], ["noch kein Verlauf"]);
    zeigt(zeile(bericht, "anweisungen"), {
      vorher: alte === 0 ? null : 100,
      nachher: 900,
      unterschiedProzent: alte === 0 ? null : 800,
      urteil: "noch kein Verlauf",
    });
    assert.equal(bericht.urteil, "noch kein Verlauf");
    assert.match(bericht.satz, /noch kein Verlauf/i);
    assert.doesNotMatch(bericht.markdown, /Infinity|NaN|undefined|null/);
  });
}

for (const [name, vorher, nachher, urteil] of [
  ["Sinkt die höchste Stufe ohne Engpass von immer 100 auf 90", [100, 100, 100], 90, "auffällig"],
  ["Hält ein Lauf so viele Anrufe je Minute aus wie der schwächste frühere", [60, 70, 70], 60, "unauffällig"],
]) {
  test(`${name}, ist das ${urteil}`, () => {
    assert.equal(zeile(verlauf({ hoechsteStufeOhneEngpass: vorher }, { hoechsteStufeOhneEngpass: [nachher] }), "hoechsteStufeOhneEngpass").urteil, urteil);
  });
}

test("Fehlt der neue Wert, gibt es nach zwei früheren Läufen noch keinen Verlauf statt eines unvergleichbaren Werts", () => {
  const bericht = verlauf({ hoechsteStufeOhneEngpass: [60, 70] }, { hoechsteStufeOhneEngpass: [FEHLT] }, { alte: 2 });
  assert.equal(zeile(bericht, "hoechsteStufeOhneEngpass").urteil, "noch kein Verlauf");
});

test("Fehlen ältere Messwerte, gilt noch kein Verlauf nur für diese Kennzahlen", () => {
  const vorher = laeufe({ anweisungen: RUHIG, ...route(RUHIG) });
  delete vorher[0].jeAnruf;
  const bericht = baueBericht({ vorher, nachher: laeufe({ anweisungen: [900], ...route([100]) }, 1), gepaart: false });
  assert.equal(zeile(bericht, "anweisungen").urteil, "noch kein Verlauf");
  assert.equal(zeile(bericht, "istMs", "route_app").urteil, "unauffällig");
  assert.equal(zeile(bericht, "verloreneAnrufe").urteil, "unauffällig");
  assert.equal(bericht.urteil, "unauffällig");
});

test("Drei vorhandene Werte reichen für ein Urteil, auch wenn ein weiterer Lauf keinen hat", () => {
  const bericht = verlauf(route([140, FEHLT, 150, 160]), route([200]), { alte: 4 });
  zeigt(zeile(bericht, "istMs", "route_app"), { vorher: 150, nachher: 200, unterschiedProzent: 100 / 3, urteil: "auffällig" });
});

for (const [name, kennzahl, vorher, nachher, urteil] of [
  ["Ein verlorener Anruf nach drei Läufen ohne", "verloreneAnrufe", [0, 0, 0], [1], "schlechter"],
  ["Ein verlorener Anruf, wo es zuvor schon zwei gab,", "verloreneAnrufe", [0, 2, 0], [1], "unauffällig"],
  ["Weniger verlorene Anrufe als je zuvor", "verloreneAnrufe", [2, 2, 2], [0], "unauffällig"],
  ["Eine Fehlerquote auf dem höchsten früheren Wert", "fehlerquoteProzent", [0.1, 0.2, 0.3], [0.3], "unauffällig"],
  ["Eine Fehlerquote knapp über dem höchsten früheren Wert", "fehlerquoteProzent", [0.3, 0.3, 0.3], [0.301], "schlechter"],
  ["Eine Fehlerquote, die nur durch Rundungsreste höher ist,", "fehlerquoteProzent", [0.2, 0.2, 0.2], [0.1, 0.2, 0.3], "unauffällig"],
  ["Ein verlorener Anruf neben einem Lauf ohne Messwert", "verloreneAnrufe", [0, 0, 0], [1, FEHLT], "schlechter"],
]) {
  test(`${name} ist ${urteil}`, () => {
    const bericht = verlauf({ [kennzahl]: vorher }, { [kennzahl]: nachher }, { neue: nachher.length });
    assert.equal(zeile(bericht, kennzahl).urteil, urteil);
    assert.equal(bericht.urteil, urteil);
    if (urteil === "schlechter") assert.match(bericht.satz, kennzahl === "verloreneAnrufe" ? VERLORENE_ANRUFE : /Fehlerquote/i);
  });
}

test("Verlorene Anrufe gehen einer auffälligen Route vor", () => {
  const bericht = verlauf(route(RUHIG), { verloreneAnrufe: [1], ...route([900]) });
  assert.equal(zeile(bericht, "istMs", "route_app").urteil, "auffällig");
  assert.equal(bericht.urteil, "schlechter");
  assert.match(bericht.satz, /schlechter/i);
  assert.match(bericht.satz, VERLORENE_ANRUFE);
});

for (const [name, frueher] of [["im neuen Lauf", [0, 0, 0]], ["in allen Läufen", [FEHLT, FEHLT, FEHLT]]]) {
  for (const [lage, istMs, urteil] of [["unauffälliger", 100, "nicht vergleichbar"], ["auffälliger", 900, "auffällig"]]) {
    test(`Fehlt die Zahl verlorener Anrufe ${name}, nennt der erste Satz sie auch bei ${lage} Route: ${urteil}`, () => {
      const bericht = verlauf({ verloreneAnrufe: frueher, ...route(RUHIG) }, { verloreneAnrufe: [FEHLT], ...route([istMs]) });
      const zeilen = bericht.zeilen.filter(({ kennzahl }) => kennzahl === "verloreneAnrufe").map((eintrag) => eintrag.urteil);
      assert.deepEqual(zeilen, frueher[0] === FEHLT ? [] : ["nicht vergleichbar"]);
      assert.equal(bericht.urteil, urteil);
      assert.match(bericht.satz, new RegExp(`(?<!un)${urteil}`, "i"));
      assert.match(bericht.satz, VERLORENE_ANRUFE);
    });
  }
}

test("Eine weggefallene Route ist nicht vergleichbar, eine neue hat noch keinen Verlauf", () => {
  const bericht = verlauf({ routen: { route_alt: { mittelMs: RUHIG, istMs: RUHIG } } }, { routen: { route_neu: { mittelMs: [100], istMs: [100] } } });
  for (const kennzahl of ["mittelMs", "istMs"]) {
    zeigt(zeile(bericht, kennzahl, "route_alt"), { vorher: 100, nachher: null, unterschiedProzent: null, urteil: "nicht vergleichbar" });
    zeigt(zeile(bericht, kennzahl, "route_neu"), { vorher: null, nachher: 100, unterschiedProzent: null, urteil: "noch kein Verlauf" });
  }
  assert.equal(bericht.urteil, "unauffällig");
  assert.match(bericht.satz, /nicht vergleichbar/i);
  nenntZahl(bericht.satz, 2);
});

test("Ein ungültiger neuer Lauf bekommt kein Urteil zur Leistung, verlorene Anrufe stehen trotzdem im ersten Satz", () => {
  const nachher = laeufe({ verloreneAnrufe: [1], ...route([900]) }, 1);
  Object.assign(nachher[0], { gueltig: false, grund: GRUND });
  const bericht = baueBericht({ vorher: laeufe(route(RUHIG)), nachher, gepaart: false });
  assert.equal(bericht.urteil, "kein Urteil");
  zeigt(zeile(bericht, "istMs", "route_app"), { vorher: 100, nachher: 900, unterschiedProzent: 800, urteil: "kein Urteil" });
  assert.equal(zeile(bericht, "verloreneAnrufe").urteil, "schlechter");
  const satz = ersterSatz(bericht);
  assert.ok(satz.includes(GRUND), satz);
  assert.match(satz, /kein Urteil/i);
  assert.match(satz, VERLORENE_ANRUFE);
});

test("Ohne neuen Lauf gibt es keinen Bericht, der Fehler nennt die leere Seite", () => {
  for (const alte of [3, 0]) {
    assert.throws(() => baueBericht({ vorher: laeufe({}, alte), nachher: [], gepaart: false }), /nachher/i);
  }
});
