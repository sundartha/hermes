import assert from "node:assert/strict";
import { test } from "node:test";

import { SCHWELLEN_PROZENT, baueBericht } from "../../scripts/last/bericht.mjs";
import { baueErgebnis } from "../../scripts/last/ergebnis.js";

const JE_ANRUF = ["anweisungen", "serverCpuMs", "datenbankCpuMs", "datenbankZeitMs"];
const GRUND = "Ersatz-Server über 80 % CPU";
const VERLORENE_ANRUFE = /verlorene[nr]? Anrufe?/i;
const VORHER = /\b(vorher|alte[nrms]?)\b/i;
const NACHHER = /\b(nachher|neue[nrms]?)\b/i;
const FEHLT = undefined;
const BASIS = [100, 200, 40];

const alle = (faktor) => BASIS.map((wert) => wert * faktor);

function ergebnis(felder, nummer) {
  const { routen = {}, ...werte } = { fehlerquoteProzent: [0, 0, 0], verloreneAnrufe: [0, 0, 0], ...felder };
  const gebaut = { verpassteStarts: 0, jeAnruf: {} };
  for (const [name, reihe] of Object.entries(werte)) {
    const ziel = JE_ANRUF.includes(name) ? gebaut.jeAnruf : gebaut;
    ziel[name] = reihe[nummer];
  }
  gebaut.routen = Object.entries(routen).map(([name, { mittelMs, istMs }]) => ({ name, mittelMs: mittelMs?.[nummer], istMs: istMs?.[nummer] }));
  return gebaut;
}

const laeufe = (felder = {}) => [0, 1, 2].map((nummer) => ergebnis(felder, nummer));

function vergleiche(vorher, nachher, weitere = {}) {
  const bericht = baueBericht({ vorher: laeufe(vorher), nachher: laeufe(nachher), gepaart: true, ...weitere });
  return { ...bericht, satz: ersterSatz(bericht) };
}

function ersterSatz({ markdown }) {
  return markdown.split("\n")[0];
}

function zeile({ zeilen }, kennzahl, route) {
  const treffer = zeilen.filter((eintrag) => eintrag.kennzahl === kennzahl && eintrag.route === route);
  assert.equal(treffer.length, 1, `genau eine Zeile ${kennzahl} ${route ?? ""}, war: ${JSON.stringify(zeilen)}`);
  return treffer[0];
}

function fast(ist, soll, was) {
  assert.ok(typeof ist === "number" && Math.abs(ist - soll) < 1e-6, `${was}: erwartet ${soll}, war ${ist}`);
}

function zeigt(eintrag, { vorher, nachher, unterschiedProzent, urteil }) {
  for (const [feld, soll] of Object.entries({ vorher, nachher, unterschiedProzent })) {
    if (soll === null) assert.equal(eintrag[feld], null, `${eintrag.kennzahl} ${feld}`);
    else fast(eintrag[feld], soll, `${eintrag.kennzahl} ${feld}`);
  }
  assert.equal(eintrag.urteil, urteil);
}

function nenntZahl(satz, zahl) {
  assert.match(satz, new RegExp(`(?<![\\d.,])${zahl}(?!\\d|[.,]\\d)`), `der erste Satz nennt die Zahl ${zahl}`);
}

function nenntZuerst(satz, zuerst, danach) {
  const stelle = satz.search(zuerst);
  assert.notEqual(stelle, -1, `der erste Satz nennt ${zuerst}, war: ${satz}`);
  const andere = satz.search(danach);
  assert.ok(andere === -1 || stelle < andere, `${zuerst} steht vor ${danach}: ${satz}`);
}

function nurKennzahl(kennzahl, reihe) {
  return ["mittelMs", "istMs"].includes(kennzahl) ? { routen: { route_app: { [kennzahl]: reihe } } } : { [kennzahl]: reihe };
}

for (const [name, nachher, urteil] of [
  ["sinken in allen Paaren um 5 %", [95, 190, 38], "besser"],
  ["sinken nur in zwei von drei Paaren", [95, 190, 41], "kein Unterschied"],
  ["steigen in allen Paaren um 5 %", [105, 210, 42], "schlechter"],
  ["steigen nur in zwei von drei Paaren", [110, 220, 39], "kein Unterschied"],
]) {
  test(`Datenbankanweisungen je Anruf ${name}: ${urteil}`, () => {
    const bericht = vergleiche({ anweisungen: BASIS }, { anweisungen: nachher });
    assert.equal(zeile(bericht, "anweisungen").urteil, urteil);
    assert.equal(bericht.urteil, urteil);
    assert.match(bericht.satz, new RegExp(urteil, "i"));
    assert.match(bericht.satz, /anweisungen/i);
  });
}

test("Eine Zeile zeigt die Durchschnitte beider Seiten und den Unterschied in Prozent", () => {
  const bericht = vergleiche({ anweisungen: BASIS }, { anweisungen: [95, 190, 38] });
  zeigt(zeile(bericht, "anweisungen"), { vorher: 340 / 3, nachher: 323 / 3, unterschiedProzent: -5, urteil: "besser" });
  zeigt(zeile(bericht, "verloreneAnrufe"), { vorher: 0, nachher: 0, unterschiedProzent: 0, urteil: "kein Unterschied" });
});

for (const [kennzahl, schwelle] of [
  ["anweisungen", 3],
  ["serverCpuMs", 10],
  ["datenbankCpuMs", 10],
  ["serverSpeicherHoechstMb", 10],
  ["datenbankZeitMs", 15],
  ["mittelMs", 15],
  ["istMs", 15],
]) {
  test(`${kennzahl}: erst ein Unterschied über ${schwelle} % ergibt ein Urteil`, () => {
    for (const [prozent, urteil] of [
      [schwelle - 0.1, "kein Unterschied"],
      [schwelle, "kein Unterschied"],
      [schwelle + 0.1, "schlechter"],
      [0.1 - schwelle, "kein Unterschied"],
      [-schwelle, "kein Unterschied"],
      [-schwelle - 0.1, "besser"],
    ]) {
      const bericht = vergleiche(nurKennzahl(kennzahl, BASIS), nurKennzahl(kennzahl, alle(1 + prozent / 100)));
      assert.equal(bericht.zeilen.find((eintrag) => eintrag.kennzahl === kennzahl)?.urteil, urteil, `${prozent} %`);
      assert.equal(bericht.urteil, urteil, `Gesamturteil bei ${prozent} %`);
    }
  });
}

test("Genau 3 % mehr Anweisungen sind trotz Rundungsrest noch kein Unterschied", () => {
  const bericht = vergleiche({ anweisungen: [40, 40, 40] }, { anweisungen: [41.2, 41.2, 41.2] });
  assert.equal(zeile(bericht, "anweisungen").urteil, "kein Unterschied");
});

test("Übergebene Schwellen gelten statt der Startwerte", () => {
  const mitSchwelle = (anweisungen) =>
    vergleiche({ anweisungen: BASIS }, { anweisungen: alle(1.05) }, { schwellen: { ...SCHWELLEN_PROZENT, anweisungen } }).urteil;
  assert.equal(mitSchwelle(6), "kein Unterschied");
  assert.equal(mitSchwelle(4), "schlechter");
});

test("Ein Wert, der von 0 aus steigt, liegt über jeder Schwelle und gilt als größter Unterschied", () => {
  const bericht = vergleiche({ anweisungen: BASIS, serverCpuMs: [0, 0, 0] }, { anweisungen: alle(1.5), serverCpuMs: [1, 1, 1] });
  zeigt(zeile(bericht, "serverCpuMs"), { vorher: 0, nachher: 1, unterschiedProzent: null, urteil: "schlechter" });
  assert.match(bericht.satz, /CPU/);
});

for (const [name, faktor] of [["ohne andere Änderung", 1], ["während eine Route 50 % langsamer wurde", 1.5], ["während eine Route 50 % schneller wurde", 0.5]]) {
  test(`Ein verlorener Anruf in einem Paar ist schlechter und steht vorn, ${name}`, () => {
    const route = (mal) => ({ route_app: { mittelMs: alle(mal), istMs: alle(mal) } });
    const bericht = vergleiche({ routen: route(1) }, { verloreneAnrufe: [1, 0, 0], routen: route(faktor) });
    zeigt(zeile(bericht, "verloreneAnrufe"), { vorher: 0, nachher: 1 / 3, unterschiedProzent: null, urteil: "schlechter" });
    assert.equal(bericht.urteil, "schlechter");
    assert.match(bericht.satz, /schlechter/i);
    nenntZuerst(bericht.satz, VERLORENE_ANRUFE, /route_app/);
  });
}

test("Verlorene Anrufe sind nur besser, wenn jedes Paar sinkt", () => {
  const urteil = (nachher) => zeile(vergleiche({ verloreneAnrufe: [2, 2, 2] }, { verloreneAnrufe: nachher }), "verloreneAnrufe").urteil;
  assert.equal(urteil([1, 1, 1]), "besser");
  assert.equal(urteil([0, 0, 2]), "kein Unterschied");
});

test("Dieselben Fehlerquoten in anderer Reihenfolge sind kein Unterschied", () => {
  for (const [vorher, nachher] of [[[0.1, 0.2, 0.3], [0.3, 0.2, 0.1]], [[0.3, 0.2, 0.1], [0.1, 0.2, 0.3]]]) {
    const bericht = vergleiche({ fehlerquoteProzent: vorher }, { fehlerquoteProzent: nachher });
    assert.equal(zeile(bericht, "fehlerquoteProzent").urteil, "kein Unterschied");
    assert.equal(bericht.urteil, "kein Unterschied");
  }
});

test("Eine winzige neue Fehlerquote ist schlechter und wird nicht als 0 angezeigt", () => {
  const bericht = vergleiche({}, { fehlerquoteProzent: [0, 0.004, 0] });
  assert.equal(zeile(bericht, "fehlerquoteProzent").urteil, "schlechter");
  assert.match(bericht.satz, /Fehlerquote/i);
  const tabellenzeile = bericht.markdown.split("\n").find((text) => text.startsWith("|") && /Fehlerquote/i.test(text));
  assert.match(tabellenzeile ?? "", /0\.00133/);
});

const VOLL = {
  routen: { route_b: { istMs: BASIS, mittelMs: BASIS }, route_a: { istMs: BASIS, mittelMs: BASIS } },
  serverSpeicherHoechstMb: BASIS,
  datenbankZeitMs: BASIS,
  datenbankCpuMs: BASIS,
  serverCpuMs: BASIS,
  anweisungen: BASIS,
};

test("Die Zeilen stehen in fester Reihenfolge, je Route Durchschnitt und direkt danach p95", () => {
  const { zeilen } = vergleiche(VOLL, VOLL);
  assert.deepEqual(zeilen.map(({ kennzahl, route }) => (route === undefined ? kennzahl : `${route} ${kennzahl}`)), [
    "fehlerquoteProzent",
    "verloreneAnrufe",
    "anweisungen",
    "serverCpuMs",
    "datenbankCpuMs",
    "datenbankZeitMs",
    "serverSpeicherHoechstMb",
    "route_b mittelMs",
    "route_b istMs",
    "route_a mittelMs",
    "route_a istMs",
  ]);
});

test("Im Markdown stehen die Kennzahlen in derselben Reihenfolge untereinander", () => {
  const zeilen = vergleiche(VOLL, VOLL).markdown.split("\n").filter((text) => text.startsWith("|"));
  const stellen = [/Fehlerquote/i, VERLORENE_ANRUFE, /anweisungen/i, /CPU.*Server|Server.*CPU/i, /CPU.*Datenbank|Datenbank.*CPU/i, /Datenbank-?zeit/i, /speicher/i, /route_b/, /route_a/].map((muster) =>
    zeilen.findIndex((text) => muster.test(text)),
  );
  assert.ok(!stellen.includes(-1), `jede Kennzahl hat eine Tabellenzeile: ${stellen}\n${zeilen.join("\n")}`);
  assert.deepEqual(stellen, stellen.toSorted((links, rechts) => links - rechts));
});

test("Durchschnitt und p95 einer Route stehen in einer Tabellenzeile, je mit Vorher, Nachher, Unterschied und Urteil", () => {
  const dreimal = (wert) => [wert, wert, wert];
  const { markdown } = vergleiche(
    { routen: { route_app: { mittelMs: dreimal(110), istMs: dreimal(400) } } },
    { routen: { route_app: { mittelMs: dreimal(132), istMs: dreimal(380) } } },
  );
  const zeilen = markdown.split("\n").filter((text) => text.startsWith("|") && text.includes("route_app"));
  assert.equal(zeilen.length, 1, markdown);
  assert.match(zeilen[0], /\b110\b.*\b132\b.*\+20\b.*schlechter.*\b400\b.*\b380\b.*[-−–]5\b.*kein Unterschied/);
});

test("Ein Ergebnis von heute ergibt einen Bericht ohne CPU-, Datenbank- und Speicherzeilen", () => {
  const messung = {
    metrics: {
      http_reqs: { values: { count: 1000 } },
      http_req_failed: { values: { passes: 0 } },
      ablauf_fehler: { values: { count: 0 } },
      anrufe_gestartet: { values: { count: 10 } },
      anrufe_beendet: { values: { count: 10 } },
      route_app: { values: { avg: 80, "p(95)": 120 } },
    },
  };
  const lauf = baueErgebnis(messung, { route_app: 1000, route_ohne_messwert: null });
  for (const eingabe of [lauf, JSON.parse(JSON.stringify(lauf))]) {
    const bericht = baueBericht({ vorher: [eingabe], nachher: [eingabe], gepaart: true });
    assert.deepEqual(bericht.zeilen.map(({ kennzahl }) => kennzahl), ["fehlerquoteProzent", "verloreneAnrufe", "mittelMs", "istMs"]);
    assert.equal(bericht.urteil, "kein Unterschied");
    assert.doesNotMatch(bericht.markdown, /CPU|speicher|datenbank|route_ohne_messwert|undefined|NaN/i);
  }
});

test("Eine Route, die es nur nachher gibt, ist nicht vergleichbar und wird im ersten Satz gezählt", () => {
  const bericht = vergleiche({}, { routen: { route_neu: { mittelMs: BASIS, istMs: BASIS } } });
  for (const kennzahl of ["mittelMs", "istMs"]) {
    zeigt(zeile(bericht, kennzahl, "route_neu"), { vorher: null, nachher: 340 / 3, unterschiedProzent: null, urteil: "nicht vergleichbar" });
  }
  assert.equal(bericht.urteil, "kein Unterschied");
  assert.match(bericht.satz, /nicht vergleichbar/i);
  nenntZahl(bericht.satz, 2);
});

for (const [name, fehlend] of [["fehlt", FEHLT], ["ist null", null], ["ist NaN", Number.NaN], ["ist unendlich", Infinity], ["ist Text", "180"]]) {
  test(`Ein Leistungswert ${name} in einem Paar: nicht vergleichbar, Zahlen nur aus vollständigen Paaren`, () => {
    const bericht = vergleiche({ anweisungen: [100, 900, 300] }, { anweisungen: [90, fehlend, 270] });
    zeigt(zeile(bericht, "anweisungen"), { vorher: 200, nachher: 180, unterschiedProzent: -10, urteil: "nicht vergleichbar" });
    assert.match(bericht.satz, /nicht vergleichbar/i);
  });
}

test("Ohne ein vollständiges Paar zeigt die Zeile die vorhandenen Werte, aber keinen Unterschied", () => {
  const bericht = vergleiche({ anweisungen: [100, 200, FEHLT] }, { anweisungen: [FEHLT, FEHLT, 300] });
  zeigt(zeile(bericht, "anweisungen"), { vorher: 150, nachher: 300, unterschiedProzent: null, urteil: "nicht vergleichbar" });
});

test("Ist keine Zeile vergleichbar, lautet das Gesamturteil nicht vergleichbar", () => {
  const ohneFehlerwerte = { fehlerquoteProzent: [FEHLT, FEHLT, FEHLT], verloreneAnrufe: [FEHLT, FEHLT, FEHLT] };
  const bericht = vergleiche(ohneFehlerwerte, { ...ohneFehlerwerte, anweisungen: BASIS });
  assert.equal(bericht.urteil, "nicht vergleichbar");
  assert.match(bericht.satz, /nicht vergleichbar/i);
});

test("Routen werden über den Namen gepaart, nicht über ihre Position", () => {
  const schnell = { mittelMs: [10, 10, 10], istMs: [20, 20, 20] };
  const langsam = { mittelMs: [500, 500, 500], istMs: [900, 900, 900] };
  const bericht = vergleiche({ routen: { schnell, langsam } }, { routen: { langsam, schnell } });
  zeigt(zeile(bericht, "istMs", "schnell"), { vorher: 20, nachher: 20, unterschiedProzent: 0, urteil: "kein Unterschied" });
  zeigt(zeile(bericht, "istMs", "langsam"), { vorher: 900, nachher: 900, unterschiedProzent: 0, urteil: "kein Unterschied" });
});

for (const [name, vorher, nachher, erwartet] of [
  ["0/0/0 zu 1/fehlt/0", [0, 0, 0], [1, FEHLT, 0], { vorher: 0, nachher: 0.5, unterschiedProzent: null }],
  ["0/4/0 zu 1/fehlt/0", [0, 4, 0], [1, FEHLT, 0], { vorher: 0, nachher: 0.5, unterschiedProzent: null }],
]) {
  test(`Ein fehlender Wert verdeckt keinen verlorenen Anruf: ${name} ist schlechter`, () => {
    const bericht = vergleiche({ verloreneAnrufe: vorher }, { verloreneAnrufe: nachher });
    zeigt(zeile(bericht, "verloreneAnrufe"), { ...erwartet, urteil: "schlechter" });
    assert.equal(bericht.urteil, "schlechter");
    assert.match(bericht.satz, VERLORENE_ANRUFE);
  });
}

test("Fehlt die Zahl verlorener Anrufe in einem Paar, meldet der Bericht trotz besserer Leistung nicht besser", () => {
  const bericht = vergleiche({ anweisungen: BASIS }, { anweisungen: alle(0.95), verloreneAnrufe: [0, FEHLT, 0] });
  assert.equal(zeile(bericht, "anweisungen").urteil, "besser");
  assert.equal(zeile(bericht, "verloreneAnrufe").urteil, "nicht vergleichbar");
  assert.equal(bericht.urteil, "nicht vergleichbar");
  assert.match(bericht.satz, /nicht vergleichbar/i);
  assert.match(bericht.satz, VERLORENE_ANRUFE);
});

test("Eine nicht vergleichbare Fehlerkennzahl steht auch dann im ersten Satz, wenn die Leistung schlechter wurde", () => {
  const bericht = vergleiche({ anweisungen: BASIS }, { anweisungen: alle(1.5), fehlerquoteProzent: [0, FEHLT, 0] });
  assert.equal(bericht.urteil, "schlechter");
  assert.match(bericht.satz, /Fehlerquote/i);
  assert.match(bericht.satz, /anweisungen/i);
});

for (const [name, vorher, nachher, hoechster] of [
  ["ein Anruf", [0, FEHLT, 0], [0, 1, 0], 1],
  ["in zwei Paaren 2 und 7 Anrufe", [0, FEHLT, FEHLT], [0, 2, 7], 7],
]) {
  test(`Ging nachher ${name} verloren, wo der Vorher-Wert fehlt, nennt der erste Satz den höchsten Wert`, () => {
    const bericht = vergleiche({ verloreneAnrufe: vorher }, { verloreneAnrufe: nachher });
    zeigt(zeile(bericht, "verloreneAnrufe"), { vorher: 0, nachher: 0, unterschiedProzent: 0, urteil: "nicht vergleichbar" });
    assert.equal(bericht.urteil, "nicht vergleichbar");
    assert.match(bericht.satz, VERLORENE_ANRUFE);
    nenntZahl(bericht.satz, hoechster);
  });
}

test("Der erste Satz nennt die Kennzahl mit dem größten Unterschied", () => {
  for (const [klein, gross, urteil] of [[1.2, 1.5, "schlechter"], [0.8, 0.5, "besser"], [1.01, 1.1, "kein Unterschied"]]) {
    const bericht = vergleiche(
      { anweisungen: BASIS, routen: { route_app: { mittelMs: BASIS, istMs: BASIS } } },
      { anweisungen: alle(klein), routen: { route_app: { mittelMs: BASIS, istMs: alle(gross) } } },
    );
    assert.equal(bericht.urteil, urteil);
    assert.match(bericht.satz, new RegExp(urteil, "i"));
    assert.match(bericht.satz, /route_app/);
    assert.match(bericht.satz, /p95/i);
  }
});

test("Bei besseren und schlechteren Zeilen nennt der erste Satz beide Anzahlen und eine schlechtere Kennzahl", () => {
  const bericht = vergleiche(
    { anweisungen: BASIS, serverCpuMs: BASIS, datenbankCpuMs: BASIS, routen: { route_app: { mittelMs: BASIS, istMs: BASIS } } },
    { anweisungen: alle(1.11), serverCpuMs: alle(1.11), datenbankCpuMs: alle(0.5), routen: { route_app: { mittelMs: alle(0.5), istMs: alle(0.5) } } },
  );
  assert.equal(bericht.urteil, "schlechter");
  assert.match(bericht.satz, /anweisungen|CPU/i);
  nenntZahl(bericht.satz, 2);
  nenntZahl(bericht.satz, 3);
});

for (const [seite, muster, andere] of [["vorher", VORHER, NACHHER], ["nachher", NACHHER, VORHER]]) {
  for (const [name, mangel, belege] of [
    ["ein ungültiges Ergebnis", { gueltig: false, grund: GRUND }, [/Ersatz-Server über 80 % CPU/]],
    ["verpasste Starts", { verpassteStarts: 7 }, [/verpasst/i, /\b7\b/]],
  ]) {
    test(`Kein Urteil zur Leistung durch ${name} ${seite}, der erste Satz nennt Ursache und Seite`, () => {
      const eingabe = {
        vorher: laeufe({ anweisungen: BASIS, routen: { route_app: { mittelMs: BASIS } } }),
        nachher: laeufe({ anweisungen: alle(1.5), routen: { route_app: { mittelMs: alle(0.5), istMs: BASIS } } }),
      };
      Object.assign(eingabe[seite][1], mangel);
      const bericht = baueBericht({ ...eingabe, gepaart: true });
      assert.equal(bericht.urteil, "kein Urteil");
      zeigt(zeile(bericht, "anweisungen"), { vorher: 340 / 3, nachher: 170, unterschiedProzent: 50, urteil: "kein Urteil" });
      assert.equal(zeile(bericht, "mittelMs", "route_app").urteil, "kein Urteil");
      assert.equal(zeile(bericht, "istMs", "route_app").urteil, "kein Urteil");
      assert.equal(zeile(bericht, "verloreneAnrufe").urteil, "kein Unterschied");
      const satz = ersterSatz(bericht);
      for (const beleg of [/kein Urteil/i, muster, ...belege]) assert.match(satz, beleg);
      assert.doesNotMatch(satz, andere);
    });
  }
}

for (const [name, nachher, urteil] of [
  ["Verlorene Anrufe", [1, 0, 0], "schlechter"],
  ["Nicht vergleichbare verlorene Anrufe", [0, FEHLT, 0], "nicht vergleichbar"],
]) {
  test(`${name} stehen auch bei einem ungültigen Lauf im ersten Satz`, () => {
    const ungueltig = laeufe({ verloreneAnrufe: nachher });
    Object.assign(ungueltig[2], { gueltig: false, grund: GRUND });
    const bericht = baueBericht({ vorher: laeufe(), nachher: ungueltig, gepaart: true });
    assert.equal(bericht.urteil, "kein Urteil");
    assert.equal(zeile(bericht, "verloreneAnrufe").urteil, urteil);
    const satz = ersterSatz(bericht);
    assert.ok(satz.includes(GRUND), satz);
    assert.match(satz, VERLORENE_ANRUFE);
    assert.match(satz, new RegExp(urteil, "i"));
  });
}

test("Fehlt der Grund der Ungültigkeit, sagt der erste Satz das", () => {
  for (const grund of [undefined, "", "  "]) {
    const nachher = laeufe();
    Object.assign(nachher[0], { gueltig: false, grund });
    const satz = ersterSatz(baueBericht({ vorher: laeufe(), nachher, gepaart: true }));
    assert.match(satz, /kein(en)? Grund/i);
    assert.doesNotMatch(satz, /undefined/);
  }
});

test("Ein mehrzeiliger Grund bleibt vollständig im ersten Satz", () => {
  const nachher = laeufe();
  Object.assign(nachher[0], { gueltig: false, grund: "Ersatz-Server\nüber 80 %\r\nCPU" });
  const satz = ersterSatz(baueBericht({ vorher: laeufe(), nachher, gepaart: true }));
  assert.match(satz, /Ersatz-Server über 80 % CPU/);
});

test("Ein als gültig markiertes Ergebnis wird normal beurteilt", () => {
  const nachher = laeufe({ anweisungen: alle(0.95) }).map((lauf) => ({ ...lauf, gueltig: true }));
  assert.equal(baueBericht({ vorher: laeufe({ anweisungen: BASIS }), nachher, gepaart: true }).urteil, "besser");
});

for (const [links, rechts] of [[3, 2], [2, 3], [0, 0], [0, 2], [2, 0]]) {
  test(`Paare aus ${links} und ${rechts} Läufen werden mit beiden Längen abgelehnt`, () => {
    assert.throws(
      () => baueBericht({ vorher: laeufe().slice(0, links), nachher: laeufe().slice(0, rechts), gepaart: true }),
      ({ message }) => {
        assert.match(message, new RegExp(`\\b${links}\\b.*\\b${rechts}\\b`));
        return true;
      },
    );
  });
}

test("Der Bericht verändert die übergebenen Ergebnisse nicht", () => {
  const eingabe = { vorher: laeufe(VOLL), nachher: laeufe({ ...VOLL, anweisungen: alle(2) }), gepaart: true };
  const kopie = structuredClone(eingabe);
  baueBericht(eingabe);
  assert.deepEqual(eingabe, kopie);
});
