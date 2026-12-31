import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { baueErgebnis } from "../../scripts/last/ergebnis.js";
import { fuehreLastlaufAus } from "../../scripts/last/lauf.mjs";
import { bewerteLauf } from "../../scripts/last/schwellen.mjs";

const K6_ATTRAPPE = fileURLToPath(new URL("./k6-attrappe.mjs", import.meta.url));
const MS_JE_SEKUNDE = 1000;
const MITTEL_JE_P95 = 0.5;
const ROUTEN_BUDGET_MS = Object.freeze({
  route_mcp_anmeldung: 500,
  route_place_call: 1000,
  route_anruf_status: 500,
  route_anruf_ergebnis: 500,
  route_webhook_telnyx: 300,
  route_webhook_elevenlabs: 300,
  route_app_login: 1000,
});

const metrik = (werte) => ({ values: werte });
const routenMetriken = (istMs) =>
  Object.fromEntries(Object.keys(ROUTEN_BUDGET_MS).map((name) => [name, metrik({ avg: istMs(name) * MITTEL_JE_P95, "p(95)": istMs(name) })]));
const daten = ({ anfragen = 1000, fehlgeschlagen = 0, ablaufFehler = 0, gestartet = 9, beendet = 9, wartezeitMs = 150, routen = (name) => ROUTEN_BUDGET_MS[name] } = {}) => ({
  metrics: {
    http_reqs: metrik({ count: anfragen }),
    http_req_failed: metrik({ passes: fehlgeschlagen }),
    ablauf_fehler: metrik({ count: ablaufFehler }),
    anrufe_gestartet: metrik({ count: gestartet }),
    anrufe_beendet: metrik({ count: beendet }),
    anruf_wartezeit: metrik({ max: wartezeitMs }),
    ...routenMetriken(routen),
  },
});

const ERGEBNIS_FAELLE = [
  ["alles im Rahmen", daten(), true, []],
  ["4 von 1000 Anfragen fehlgeschlagen", daten({ fehlgeschlagen: 4 }), true, []],
  ["5 von 1000 Anfragen fehlgeschlagen", daten({ fehlgeschlagen: 5 }), false, ["fehlerquote"]],
  ["Ablauffehler zaehlen zur Fehlerquote", daten({ fehlgeschlagen: 2, ablaufFehler: 3 }), false, ["fehlerquote"]],
  ["ein Anruf gestartet und nicht beendet", daten({ beendet: 8 }), false, ["verlorene_anrufe"]],
  ["Wartezeit genau 120 s", daten({ wartezeitMs: 120 * MS_JE_SEKUNDE }), true, []],
  ["Wartezeit 121 s", daten({ wartezeitMs: 121 * MS_JE_SEKUNDE }), false, ["wartezeit"]],
  [
    "Webhook-Route ueber Budget",
    daten({ routen: (name) => ROUTEN_BUDGET_MS[name] + (name === "route_webhook_telnyx" ? 1 : 0) }),
    false,
    ["route_ueber_budget:route_webhook_telnyx"],
  ],
  ["kein Anruf gestartet", daten({ gestartet: 0, beendet: 0 }), false, ["messwert_fehlt:verlorene_anrufe"]],
  ["keine Anfrage gezaehlt", daten({ anfragen: 0 }), false, ["messwert_fehlt:fehlerquote"]],
  ["Messwerte fehlen ganz", {}, false, ["messwert_fehlt:fehlerquote", "messwert_fehlt:verlorene_anrufe", "messwert_fehlt:wartezeit"]],
];

for (const [name, eingabe, gruen, gruende] of ERGEBNIS_FAELLE) {
  test(`H2a Auswertung: ${name}`, () => {
    const urteil = bewerteLauf(baueErgebnis(eingabe));
    assert.equal(urteil.gruen, gruen);
    assert.deepEqual(urteil.gruende.filter((grund) => !grund.startsWith("messwert_fehlt:route_")), gruende);
  });
}

test("H2a Auswertung: Wartezeit in Sekunden, Anrufverlust als Differenz, Routen mit Budget, Durchschnitt und p95", () => {
  const ergebnis = baueErgebnis(daten({ gestartet: 9, beendet: 7, wartezeitMs: 2500, fehlgeschlagen: 5, ablaufFehler: 5 }));
  assert.equal(ergebnis.wartezeitSekunden, 2.5);
  assert.equal(ergebnis.verloreneAnrufe, 2);
  assert.equal(ergebnis.fehlerquoteProzent, 1);
  assert.deepEqual(ergebnis.routen[0], { name: "route_mcp_anmeldung", budgetMs: 500, mittelMs: 250, istMs: 500 });
  assert.deepEqual(
    ergebnis.routen.map((route) => [route.name, route.budgetMs]),
    Object.entries(ROUTEN_BUDGET_MS),
    "der CI-Lauf behaelt seine Routen und Budgets",
  );
});

function umgebungMit(ziele, konfiguration) {
  const stand = { geschlossen: 0 };
  return { stand, starte: async () => ({ ziele, konfiguration, schliessen: async () => void (stand.geschlossen += 1) }) };
}

const k6Befehl = [process.execPath, K6_ATTRAPPE];
const LOKAL = ["http://localhost:3999", "http://127.0.0.1:3998"];

test("H2a Treiber: endet k6 mit Fehler, bricht der Lauf ab und schliesst die Umgebung", async () => {
  const umgebung = umgebungMit(LOKAL, { k6Exit: 3 });
  await assert.rejects(fuehreLastlaufAus({ k6Befehl, starte: umgebung.starte }), /k6 endete mit 3/);
  assert.equal(umgebung.stand.geschlossen, 1);
});

test("H2a Treiber: Ist eines von zwei Zielen die Produktion, bricht der Lauf vor dem Start von k6 ab und schliesst die Umgebung", async () => {
  const umgebung = umgebungMit([LOKAL[0], "https://hermes.sundartha.com"], {});
  await assert.rejects(fuehreLastlaufAus({ k6Befehl: [process.execPath, "--eval", "process.exit(7)"], starte: umgebung.starte }), /Lastlauf abgebrochen: ziel_nicht_erlaubt/);
  assert.equal(umgebung.stand.geschlossen, 1);
});
