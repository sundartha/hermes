import assert from "node:assert/strict";
import { test } from "node:test";

import { bausteinPruefung, karteAus } from "../../tools/bausteine.mjs";

const NUTZER = "src/wege/neu.ts";

function befunde(lager, nach) {
  const karte = karteAus({
    schichten: [["lager"], ["wege"]],
    bausteine: [
      { baustein: "wege", quellen: ["src/wege/"], eingaenge: [] },
      { baustein: "lager", ...lager },
    ],
    altlast: [],
  });
  return Object.values(bausteinPruefung(karte, { dateien: [NUTZER, nach], importe: [{ von: NUTZER, nach }] })).flat();
}

test("Nennt die Bausteinkarte src/lager.js als Quelle, gehört src/lager.ts zu keinem Baustein, und die Prüfung nennt die Datei", () => {
  const gemeldet = befunde({ quellen: ["src/lager.js"], eingaenge: "alle" }, "src/lager.ts");
  assert.equal(gemeldet.length, 1, `erwartet genau einen Befund, bekommen: ${JSON.stringify(gemeldet)}`);
  assert.match(gemeldet[0], /src\/lager\.ts gehört zu keinem Baustein/);
});

test("Nennt die Bausteinkarte src/lager/eingang.js als Eingang, ist src/lager/eingang.ts keiner, und der Import ist rot", () => {
  const gemeldet = befunde({ quellen: ["src/lager/"], eingaenge: ["src/lager/eingang.js"] }, "src/lager/eingang.ts");
  assert.equal(gemeldet.length, 1, `erwartet genau einen Befund, bekommen: ${JSON.stringify(gemeldet)}`);
  assert.match(gemeldet[0], /src\/lager\/eingang\.ts ist kein Eingang von lager/);
});

test("Nennt die Bausteinkarte Quelle und Eingang mit dem genauen Dateinamen, gibt es keinen Befund", () => {
  assert.deepEqual(befunde({ quellen: ["src/lager.ts"], eingaenge: ["src/lager.ts"] }, "src/lager.ts"), []);
});
