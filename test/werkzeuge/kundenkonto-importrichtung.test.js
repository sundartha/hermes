import assert from "node:assert/strict";
import { test } from "node:test";

import { bausteinPruefung, karteAus } from "../../tools/bausteine.mjs";
import { echteKarte } from "../helpers/bausteinkarte.js";

const karte = karteAus(echteKarte());

const VERBOTENE_IMPORTE = [
  ["die Abrechnung aus der Anmeldung", "src/routes/api-billing.ts", "src/route-policy.js"],
  ["die Abrechnung aus der Selbstbedienung", "src/billing/abo-abgleich.ts", "src/self-service.js"],
  ["der Posteingang aus der Anmeldung", "src/routes/api-inbox.ts", "src/route-policy.js"],
  ["die Anmeldung aus dem Betrieb", "src/route-policy.js", "src/routes/intern-status.js"],
  ["die Anmeldung aus der Abrechnung", "src/auth.js", "src/billing/eingang.ts"],
  ["die Anmeldung aus der Telefonie", "src/auth.js", "src/telephony/registry.ts"],
  ["die Anmeldung aus dem Zusammenbau", "src/auth.js", "src/app.js"],
  ["die Selbstbedienung aus dem Betrieb", "src/self-service-routes.js", "src/routes/intern-status.js"],
  ["die Konfiguration aus dem Zusammenbau", "src/config.ts", "src/boot.js"],
];

for (const [wer, von, nach] of VERBOTENE_IMPORTE) {
  test(`Importrichtung: importiert ${wer}, meldet die Architekturprüfung die falsche Richtung`, () => {
    const { zuordnung, richtung } = bausteinPruefung(karte, { dateien: [von, nach], importe: [{ von, nach }] });
    assert.deepEqual(zuordnung, [], "beide Dateien gehören zu einem Baustein");
    assert.equal(richtung.length, 1, `${von} → ${nach} muss als Import gegen die Schichtfolge gemeldet werden, bekommen: ${JSON.stringify(richtung)}`);
    assert.ok(richtung[0].startsWith(`${von} → ${nach}: `), richtung[0]);
  });
}
