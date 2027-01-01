import assert from "node:assert/strict";
import { test } from "node:test";

import { bausteinPruefung, innereienImporte, karteAus, srcImporte } from "../../tools/bausteine.mjs";

const ORDNER_WEG = "Nimm die Fassade src/lager.js.";
const DATEI_WEG = "Hol den Anschluss über src/funk/verzeichnis.ts.";

const KARTE = karteAus({
  schichten: [["lager", "funk"], ["wege"], ["start"]],
  bausteine: [
    { baustein: "start", quellen: ["src/server.js", "src/boot.js"], eingaenge: [] },
    { baustein: "wege", quellen: ["src/wege/"], eingaenge: "alle" },
    {
      baustein: "lager",
      quellen: ["src/lager/", "src/lager.js"],
      eingaenge: "alle",
      innereien: [{ pfad: "src/lager/", nurAus: ["src/lager/", "src/lager.js"], weg: ORDNER_WEG }],
    },
    {
      baustein: "funk",
      quellen: ["src/funk/"],
      eingaenge: "alle",
      innereien: [{ pfad: "src/funk/sender.js", nurAus: ["src/funk/"], weg: DATEI_WEG }],
    },
  ],
  altlast: [],
});

function pruefe(von, nach, karte = KARTE) {
  const module = [{ source: von, dependencies: [{ resolved: nach }] }];
  return bausteinPruefung(karte, { dateien: [], importe: srcImporte(module), innereienImporte: innereienImporte(module) });
}

const GESPERRT = [
  ["src/wege/neu.ts", "src/lager/pg.js", ORDNER_WEG],
  ["src/boot.js", "src/lager/pg.js", ORDNER_WEG],
  ["src/server.js", "src/lager/tief/zustand.ts", ORDNER_WEG],
  ["src/boot.js", "src/lager/typen.d.ts", ORDNER_WEG],
  ["src/wege/neu.ts", "src/lager/daten.json", ORDNER_WEG],
  ["src/wege/neu.test.ts", "src/lager/pg.js", ORDNER_WEG],
  ["src/wege/neu.d.ts", "src/lager/pg.js", ORDNER_WEG],
  ["src/wege/neu.ts", "src/funk/sender.js", DATEI_WEG],
  ["src/server.js", "src/funk/sender.ts", DATEI_WEG],
];

for (const [von, nach, weg] of GESPERRT) {
  test(`Karten-Prüfung: ${von} → ${nach} ist genau ein Befund und nennt den erlaubten Weg`, () => {
    const { innereien, ...andere } = pruefe(von, nach);
    assert.equal(innereien.length, 1, innereien.join("\n"));
    assert.ok(innereien[0].startsWith(`${von} → ${nach}: `) && innereien[0].endsWith(weg), innereien[0]);
    assert.deepEqual(Object.values(andere).flat(), []);
  });
}

const ERLAUBT = [
  ["src/lager.js", "src/lager/pg.js"],
  ["src/lager/neu.js", "src/lager/pg.js"],
  ["src/lager/neu.d.ts", "src/lager/pg.js"],
  ["src/funk/neu.ts", "src/funk/sender.js"],
  ["src/boot.js", "src/lager.js"],
  ["src/server.js", "src/funk/verzeichnis.ts"],
  ["src/wege/neu.test.js", "src/lager/pg.js"],
  ["src/wege/neu.ts", "node_modules/pg/lib/index.js"],
  ["src/wege/neu.ts", "node:fs"],
  ["src/wege/neu.ts", "fs"],
];

for (const [von, nach] of ERLAUBT) {
  test(`Karten-Prüfung: ${von} → ${nach} ist erlaubt und ergibt keinen Befund`, () => {
    assert.deepEqual(Object.values(pruefe(von, nach)).flat(), []);
  });
}

const EINGANG_WEG = "Nimm den Eingang src/depot/eingang.js.";

const KARTE_MIT_EINGANG_IM_ORDNER = karteAus({
  schichten: [["depot"], ["wege"], ["start"]],
  bausteine: [
    { baustein: "start", quellen: ["src/server.js"], eingaenge: [], importiertJedeDatei: true },
    { baustein: "wege", quellen: ["src/wege/"], eingaenge: [] },
    {
      baustein: "depot",
      quellen: ["src/depot/"],
      eingaenge: ["src/depot/eingang.js"],
      innereien: [{ pfad: "src/depot/", nurAus: ["src/depot/"], weg: EINGANG_WEG }],
    },
  ],
  altlast: [],
});

for (const von of ["src/wege/neu.ts", "src/server.js"]) {
  for (const nach of ["src/depot/eingang.js", "src/depot/eingang.ts"]) {
    test(`Eingang im gesperrten Ordner: ${von} → ${nach} ist erlaubt und ergibt keinen Befund`, () => {
      assert.deepEqual(Object.values(pruefe(von, nach, KARTE_MIT_EINGANG_IM_ORDNER)).flat(), []);
    });
  }

  for (const nach of ["src/depot/intern.js", "src/depot/tief/eingang.js"]) {
    test(`Eingang im gesperrten Ordner: ${von} → ${nach} bleibt gesperrt, genau ein Befund nennt den Eingang`, () => {
      const { innereien } = pruefe(von, nach, KARTE_MIT_EINGANG_IM_ORDNER);
      assert.equal(innereien.length, 1, innereien.join("\n"));
      assert.ok(innereien[0].startsWith(`${von} → ${nach}: `) && innereien[0].endsWith(EINGANG_WEG), innereien[0]);
    });
  }
}

const DATEI_IM_EINGANG_WEG = "Eine Abfrage über alle Kunden gehört in src/wege/alle-kunden.ts.";

const KARTE_MIT_GESPERRTEM_EINGANG = karteAus({
  schichten: [["depot"], ["wege"], ["start"]],
  bausteine: [
    { baustein: "start", quellen: ["src/server.js"], eingaenge: [], importiertJedeDatei: true },
    { baustein: "wege", quellen: ["src/wege/"], eingaenge: [] },
    {
      baustein: "depot",
      quellen: ["src/depot/"],
      eingaenge: ["src/depot/eingang.js", "src/depot/alle-kunden.ts"],
      innereien: [
        { pfad: "src/depot/", nurAus: ["src/depot/"], weg: EINGANG_WEG },
        { pfad: "src/depot/alle-kunden.ts", nurAus: ["src/depot/", "src/wege/alle-kunden.ts"], weg: DATEI_IM_EINGANG_WEG },
      ],
    },
  ],
  altlast: [],
});

for (const von of ["src/wege/neu.ts", "src/server.js"]) {
  test(`Eingang mit eigener Sperre: ${von} → src/depot/alle-kunden.ts bleibt gesperrt, genau ein Befund nennt den erlaubten Weg`, () => {
    const befunde = Object.values(pruefe(von, "src/depot/alle-kunden.ts", KARTE_MIT_GESPERRTEM_EINGANG)).flat();
    assert.equal(befunde.length, 1, `erwartet genau einen Befund, bekommen: ${JSON.stringify(befunde)}`);
    assert.ok(befunde[0].startsWith(`${von} → src/depot/alle-kunden.ts: `) && befunde[0].endsWith(DATEI_IM_EINGANG_WEG), befunde[0]);
  });
}

for (const [von, nach] of [
  ["src/wege/alle-kunden.ts", "src/depot/alle-kunden.ts"],
  ["src/depot/lesen.ts", "src/depot/alle-kunden.ts"],
  ["src/wege/neu.ts", "src/depot/eingang.js"],
]) {
  test(`Eingang mit eigener Sperre: ${von} → ${nach} ist erlaubt und ergibt keinen Befund`, () => {
    assert.deepEqual(Object.values(pruefe(von, nach, KARTE_MIT_GESPERRTEM_EINGANG)).flat(), []);
  });
}
