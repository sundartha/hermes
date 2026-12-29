import assert from "node:assert/strict";
import { test } from "node:test";

import { beurteileAnstieg, GRENZEN } from "../../scripts/last/engpass.mjs";

const GEHALTEN = Object.freeze({
  fehlerquoteProzent: 0.1,
  httpP95Ms: 200,
  eventloopP99Ms: 20,
  dbPoolWartend: 0,
  warteschlangeAlterS: 1,
  abgelehnteAnrufe: 0,
  schwellen: [],
});
const stufe = (anrufeJeMinute, abweichung = {}) => ({ anrufeJeMinute, ...GEHALTEN, ...abweichung });
const ueberlast = (anrufeJeMinute, abweichung) => ({ ...stufe(anrufeJeMinute, abweichung), stufenart: "ueberlast" });
const erholung = (abweichung) => ({ ...stufe(5, abweichung), stufenart: "erholung" });

const ANRUF_VERLOREN = { schwellen: ["verlorene_anrufe"] };
const FEHLERQUOTE_GERISSEN = { fehlerquoteProzent: 0.5, schwellen: ["fehlerquote"] };
const OHNE_EREIGNISSCHLEIFE = { eventloopP99Ms: null, ressourcen: { server: { eventloopP99Ms: { nichtGemessen: "staging_meldet_keinen_wert" } } } };
const LUECKE_EREIGNISSCHLEIFE = "eventloop_p99 (staging_meldet_keinen_wert)";

const VERLAUF_DER_LAST = [
  ["keine Stufe gemessen", [], {}],
  ["alle Stufen halten", [stufe(5), stufe(10), stufe(20)], { hoechste: 20 }],
  [
    "bei 10 zu langsam, bei 30 Fehlerquote gerissen",
    [stufe(5), stufe(10, { httpP95Ms: 1001 }), stufe(20), stufe(30, FEHLERQUOTE_GERISSEN)],
    {
      ersteGrenze: { stufe: 10, gruende: ["http_p95 (Wert 1001, Grenze 1000)"] },
      versagen: { stufe: 30, gruende: ["fehlerquote (Wert 0.5, Grenze 0.5)"] },
      hoechste: 5,
    },
  ],
  [
    "bei 10 nur eine Route ueber ihrem Budget",
    [stufe(5), stufe(10, { schwellen: ["route_ueber_budget:route_anruf_ergebnis"] }), stufe(20)],
    { ersteGrenze: { stufe: 10, gruende: ["route_ueber_budget:route_anruf_ergebnis"] }, hoechste: 5 },
  ],
  [
    "bei 10 nur die Wartezeit zu lang",
    [stufe(5), stufe(10, { schwellen: ["wartezeit"] }), stufe(20)],
    { ersteGrenze: { stufe: 10, gruende: ["wartezeit"] }, hoechste: 5 },
  ],
  [
    "bei 10 ein Anruf verloren",
    [stufe(5), stufe(10, ANRUF_VERLOREN)],
    { ersteGrenze: { stufe: 10, gruende: ["verlorene_anrufe"] }, versagen: { stufe: 10, gruende: ["verlorene_anrufe"] }, hoechste: 5 },
  ],
  [
    "bei 10 zu langsam und ein Anruf verloren: als Versagen zaehlt nur der verlorene Anruf",
    [stufe(5), stufe(10, { httpP95Ms: 1001, ...ANRUF_VERLOREN })],
    {
      ersteGrenze: { stufe: 10, gruende: ["http_p95 (Wert 1001, Grenze 1000)", "verlorene_anrufe"] },
      versagen: { stufe: 10, gruende: ["verlorene_anrufe"] },
      hoechste: 5,
    },
  ],
  [
    "bei 60 weist Hermes 3 Anrufe ab",
    [stufe(50), stufe(60, { abgelehnteAnrufe: 3 })],
    {
      ersteGrenze: { stufe: 60, gruende: ["abgelehnte_anrufe (Wert 3, Grenze 0)"] },
      versagen: { stufe: 60, gruende: ["abgelehnte_anrufe (Wert 3, Grenze 0)"] },
      hoechste: 50,
    },
  ],
  [
    "bei 10 fehlt die Zahl verlorener Anrufe, aber 4 sind abgewiesen",
    [stufe(5), stufe(10, { abgelehnteAnrufe: 4, schwellen: ["messwert_fehlt:verlorene_anrufe"] })],
    {
      ersteGrenze: { stufe: 10, gruende: ["abgelehnte_anrufe (Wert 4, Grenze 0)"] },
      versagen: { stufe: 10, gruende: ["abgelehnte_anrufe (Wert 4, Grenze 0)"] },
      luecken: [{ stufe: 10, gruende: ["verlorene_anrufe (k6_meldet_keinen_wert)"] }],
      hoechste: 5,
    },
  ],
  ["schon Stufe 5 zu langsam", [stufe(5, { httpP95Ms: 1001 })], { ersteGrenze: { stufe: 5, gruende: ["http_p95 (Wert 1001, Grenze 1000)"] } }],
  [
    "bei 20 fehlt die Ereignisschleife, 30 haelt",
    [stufe(5), stufe(10), stufe(20, OHNE_EREIGNISSCHLEIFE), stufe(30)],
    { luecken: [{ stufe: 20, gruende: [LUECKE_EREIGNISSCHLEIFE] }], hoechste: 30 },
  ],
  [
    "bei 20 fehlt die Ereignisschleife, bei 30 wartet ein Datenbankzugriff",
    [stufe(5), stufe(10), stufe(20, OHNE_EREIGNISSCHLEIFE), stufe(30, { dbPoolWartend: 1 })],
    {
      ersteGrenze: { stufe: 30, gruende: ["db_pool_wartend (Wert 1, Grenze 0)"] },
      luecken: [{ stufe: 20, gruende: [LUECKE_EREIGNISSCHLEIFE] }],
      hoechste: 10,
    },
  ],
  [
    "bei 20 fehlt die Ereignisschleife und 3 Datenbankzugriffe warten",
    [stufe(5), stufe(10), stufe(20, { ...OHNE_EREIGNISSCHLEIFE, dbPoolWartend: 3 })],
    {
      ersteGrenze: { stufe: 20, gruende: ["db_pool_wartend (Wert 3, Grenze 0)"] },
      luecken: [{ stufe: 20, gruende: [LUECKE_EREIGNISSCHLEIFE] }],
      hoechste: 10,
    },
  ],
  [
    "bei 10 fehlt die Fehlerquote: die Luecke steht nur einmal da",
    [stufe(5), stufe(10, { fehlerquoteProzent: undefined, schwellen: ["messwert_fehlt:fehlerquote"] })],
    { luecken: [{ stufe: 10, gruende: ["fehlerquote (k6_meldet_keinen_wert)"] }], hoechste: 5 },
  ],
  ["erst die Ueberlast mit 100 verliert einen Anruf", [stufe(100), ueberlast(100, ANRUF_VERLOREN), erholung()], { versagen: { stufe: 100, gruende: ["verlorene_anrufe"] }, hoechste: 100 }],
  ["erst die Erholung verliert einen Anruf", [stufe(100), ueberlast(100), erholung(ANRUF_VERLOREN)], { hoechste: 100 }],
  ["aeltere Laeufe nennen keine abgewiesenen Anrufe", [stufe(5, { abgelehnteAnrufe: undefined }), stufe(10, { abgelehnteAnrufe: undefined })], { hoechste: 10 }],
];

const inFesterReihenfolge = (befund) => befund && { stufe: befund.stufe, gruende: befund.gruende.toSorted() };

for (const [name, kurve, { ersteGrenze, versagen, luecken = [], hoechste = null }] of VERLAUF_DER_LAST) {
  test(`Stresslauf Anstieg: ${name}`, () => {
    const urteil = beurteileAnstieg(kurve, GRENZEN);
    assert.deepEqual(
      {
        ersteGrenze: inFesterReihenfolge(urteil.ersteGrenze),
        versagen: inFesterReihenfolge(urteil.versagen),
        luecken: urteil.luecken.map(inFesterReihenfolge),
        hoechste: urteil.hoechsteStufeOhneEngpass,
      },
      { ersteGrenze, versagen, luecken, hoechste },
    );
  });
}

const GERADE_NOCH_ERLAUBT = [
  ["Fehlerquote 0,49 %", { fehlerquoteProzent: 0.49 }],
  ["http p95 1000 ms", { httpP95Ms: 1000 }],
  ["Ereignisschleife p99 200 ms", { eventloopP99Ms: 200 }],
  ["Warteschlangenalter 120 s", { warteschlangeAlterS: 120 }],
];

for (const [name, werte] of GERADE_NOCH_ERLAUBT) {
  test(`Stresslauf Grenzwert: ${name} haelt`, () => {
    const { ersteGrenze, hoechsteStufeOhneEngpass } = beurteileAnstieg([stufe(20, werte)], GRENZEN);
    assert.deepEqual({ ersteGrenze, hoechsteStufeOhneEngpass }, { ersteGrenze: undefined, hoechsteStufeOhneEngpass: 20 });
  });
}

const GERADE_ZU_VIEL = [
  ["Fehlerquote 0,5 %", FEHLERQUOTE_GERISSEN, "fehlerquote (Wert 0.5, Grenze 0.5)"],
  ["http p95 1001 ms", { httpP95Ms: 1001 }, "http_p95 (Wert 1001, Grenze 1000)"],
  ["Ereignisschleife p99 201 ms", { eventloopP99Ms: 201 }, "eventloop_p99 (Wert 201, Grenze 200)"],
  ["ein wartender Datenbankzugriff", { dbPoolWartend: 1 }, "db_pool_wartend (Wert 1, Grenze 0)"],
  ["Warteschlangenalter 121 s", { warteschlangeAlterS: 121 }, "warteschlangenalter (Wert 121, Grenze 120)"],
  ["ein abgewiesener Anruf", { abgelehnteAnrufe: 1 }, "abgelehnte_anrufe (Wert 1, Grenze 0)"],
];

for (const [name, werte, grund] of GERADE_ZU_VIEL) {
  test(`Stresslauf Grenzwert: ${name} reisst`, () => {
    assert.deepEqual(beurteileAnstieg([stufe(20, werte)], GRENZEN).ersteGrenze, { stufe: 20, gruende: [grund] });
  });
}

const OHNE_ZAHL = [
  ["die Ereignisschleife null", OHNE_EREIGNISSCHLEIFE, LUECKE_EREIGNISSCHLEIFE],
  ["http p95 NaN", { httpP95Ms: Number.NaN }, "http_p95 (k6_meldet_keinen_wert)"],
];

for (const [name, werte, grund] of OHNE_ZAHL) {
  test(`Stresslauf Grenzwert: ist ${name}, gilt der Wert als nicht gemessen und nicht als Grenze`, () => {
    const { ersteGrenze, luecken, hoechsteStufeOhneEngpass } = beurteileAnstieg([stufe(20, werte)], GRENZEN);
    assert.deepEqual({ ersteGrenze, luecken, hoechsteStufeOhneEngpass }, { ersteGrenze: undefined, luecken: [{ stufe: 20, gruende: [grund] }], hoechsteStufeOhneEngpass: null });
  });
}
