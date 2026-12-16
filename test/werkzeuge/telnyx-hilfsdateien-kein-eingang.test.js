import { test } from "node:test";
import assert from "node:assert/strict";

import { bausteinPruefung, karteAus } from "../../tools/bausteine.mjs";
import { echteKarte } from "../helpers/bausteinkarte.js";

const TELNYX_HILFSDATEIEN = ["src/telephony/adapters/telnyx/errors.ts", "src/telephony/adapters/telnyx/http.ts"];
const FREMDER_IMPORTEUR = "src/mcp-tools.js";
const IMPORTEUR_IN_ANRUFE = "src/telephony/adapters/telnyx/numbers.js";

function pruefeImport(von, nach) {
  return bausteinPruefung(karteAus(echteKarte()), { dateien: [], importe: [{ von, nach }] });
}

test("Kein Baustein der Karte führt die Telnyx-Hilfsdateien errors.ts und http.ts als Eingang", () => {
  const treffer = echteKarte()
    .bausteine.filter((baustein) => Array.isArray(baustein.eingaenge))
    .flatMap((baustein) => TELNYX_HILFSDATEIEN.filter((datei) => baustein.eingaenge.includes(datei)).map((datei) => `${baustein.baustein}: ${datei}`));
  assert.deepEqual(treffer, [], "errors.ts und http.ts dürfen in keinem Baustein als Eingang stehen");
});

for (const datei of TELNYX_HILFSDATEIEN) {
  test(`Import von ${datei} aus src/mcp-tools.js im Baustein mcp ergibt genau einen Eingangs-Befund und keinen Richtungsbefund`, () => {
    const ergebnis = pruefeImport(FREMDER_IMPORTEUR, datei);
    assert.deepEqual(ergebnis.richtung, []);
    assert.equal(ergebnis.eingaenge.length, 1, `Import von ${datei} aus dem Baustein mcp muss als fehlender Eingang von anrufe gemeldet werden`);
    assert.match(ergebnis.eingaenge[0], /ist kein Eingang von anrufe/);
  });

  test(`Import von ${datei} aus numbers.js im Baustein anrufe ergibt keinen Befund`, () => {
    const ergebnis = pruefeImport(IMPORTEUR_IN_ANRUFE, datei);
    assert.deepEqual(ergebnis.eingaenge, []);
    assert.deepEqual(ergebnis.richtung, []);
  });
}
