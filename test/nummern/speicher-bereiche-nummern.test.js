import assert from "node:assert/strict";
import { before, test } from "node:test";

import { oeffneFassadeAufPglite } from "../pg-helpers.js";

let speicherBereiche;

before(async () => {
  ({ speicher: { speicherBereiche } } = await oeffneFassadeAufPglite());
});

const NUMMERN = [
  ["ersatzAnfordern", [{ tenantId: "t_1", oldNumberId: "num_1", maxNumbers: 3, lauf: "lauf_1" }], { ok: true, purchase: false }],
  ["aktiveNummerVon", ["t_1"], { id: "num_1", e164: "+4930111", provider: "telnyx" }],
];

function attrappe(tabelle) {
  const aufrufe = [];
  const speicher = {};
  for (const [name, , ergebnis] of tabelle) {
    speicher[name] = (...args) => {
      aufrufe.push([name, ...args]);
      return ergebnis;
    };
  }
  return { speicher, aufrufe };
}

test("nummern: jede Bereichsfunktion liefert ein Promise mit Argumenten und Ergebnis der Speicherfunktion", async () => {
  const { speicher, aufrufe } = attrappe(NUMMERN);
  speicher.load = () => ({ numbers: [] });
  const funktionen = speicherBereiche(speicher).nummern;
  assert.deepEqual(
    Object.keys(funktionen).sort(),
    [...NUMMERN.map(([name]) => name), "nummerntauschKandidaten", "nummernsicht", "aktiveNummern", "trunkBelegSetzen", "trunkBelegLoeschen", "registrierungEintragen", "freigabeBild", "nummerBelegt", "nummerFreigeben"].sort(),
  );
  for (const [name, args, ergebnis] of NUMMERN) {
    const antwort = funktionen[name](...args);
    assert.ok(antwort instanceof Promise, name);
    assert.deepEqual(await antwort, ergebnis, name);
  }
  assert.deepEqual(aufrufe, NUMMERN.map(([name, args]) => [name, ...args]));
});

const SICHT_MANDANT = "t_sicht";
const SICHT_FAELLE = [
  {
    fall: "aktive Nummer",
    numbers: [{ id: "n_1", tenantId: SICHT_MANDANT, status: "active", e164: "+4930111000001" }],
    erwartet: { number: "+4930111000001", numberStatus: "active", numberCountry: null },
  },
  {
    fall: "nach dem Tausch die Ersatznummer",
    numbers: [
      { id: "n_alt", tenantId: SICHT_MANDANT, status: "active", e164: "+4930111000002" },
      { id: "n_neu", tenantId: SICHT_MANDANT, status: "active", e164: "+4930111000003" },
    ],
    provisioningJobs: [{ id: "j_1", tenantId: SICHT_MANDANT, kind: "number_swap", numberId: "n_neu", idempotencyKey: "tausch_n_alt", status: "done" }],
    erwartet: { number: "+4930111000003", numberStatus: "active", numberCountry: null },
  },
  { fall: "Kauf laeuft", numbers: [{ id: "n_1", tenantId: SICHT_MANDANT, status: "provisioning", e164: null }], erwartet: { number: "", numberStatus: "provisioning", numberCountry: null } },
  { fall: "Kauf aufgegeben", numbers: [{ id: "n_1", tenantId: SICHT_MANDANT, status: "failed", e164: null }], erwartet: { number: "", numberStatus: "failed", numberCountry: null } },
  { fall: "freigegeben", numbers: [{ id: "n_1", tenantId: SICHT_MANDANT, status: "released", e164: null }], erwartet: { number: "", numberStatus: "none", numberCountry: null } },
  {
    fall: "Obergrenze erreicht, aus dem Mandanten",
    numbers: [],
    mandant: { numberProvisionSkipReason: "global_cap" },
    erwartet: { number: "", numberStatus: "blocked", numberCountry: null },
  },
];

for (const { fall, numbers, provisioningJobs = [], mandant = {}, erwartet } of SICHT_FAELLE) {
  test(`nummern: nummernsicht rechnet auf dem frisch gelesenen Nummernbild (${fall})`, async () => {
    const gelesen = [];
    const speicher = {
      nummernbildVon: async (tenantId) => {
        gelesen.push(tenantId);
        return { numbers, provisioningJobs };
      },
      aboGelesen: async (tenantId) => ({ felder: tenantId === SICHT_MANDANT ? mandant : {} }),
    };
    assert.deepEqual(await speicherBereiche(speicher).nummern.nummernsicht(SICHT_MANDANT), erwartet);
    assert.deepEqual(gelesen, [SICHT_MANDANT], "das Nummernbild wird genau einmal je Sicht gelesen");
  });
}

test("nummern: ist das Nummernbild nicht lesbar, lehnt nummernsicht ab statt einen veralteten Stand zu liefern", async () => {
  const speicher = {
    nummernbildVon: async () => {
      throw new Error("nummern nicht lesbar");
    },
    aboGelesen: async () => ({ felder: {} }),
    load: () => ({ tenants: [{ id: SICHT_MANDANT }], numbers: [{ id: "n_kopie", tenantId: SICHT_MANDANT, status: "active", e164: "+4930111000009" }], provisioningJobs: [] }),
  };
  await assert.rejects(speicherBereiche(speicher).nummern.nummernsicht(SICHT_MANDANT), /nummern nicht lesbar/);
});

test("nummern: ist der Mandant nicht lesbar, lehnt nummernsicht ab statt eine Ablehnung zu verschweigen", async () => {
  const speicher = {
    nummernbildVon: async () => ({ numbers: [], provisioningJobs: [] }),
    aboGelesen: async () => {
      throw new Error("mandant nicht lesbar");
    },
  };
  await assert.rejects(speicherBereiche(speicher).nummern.nummernsicht(SICHT_MANDANT), /mandant nicht lesbar/);
});

test("nummern: Speicherfunktionen werden erst beim Aufruf gelesen", async () => {
  const { speicher } = attrappe(NUMMERN);
  const funktionen = speicherBereiche(speicher).nummern;
  speicher.aktiveNummerVon = () => "spaet";
  assert.equal(await funktionen.aktiveNummerVon("t_1"), "spaet");
});

test("nummern: ein Wurf der Speicherfunktion wird zur Ablehnung", async () => {
  const { speicher } = attrappe(NUMMERN);
  const funktionen = speicherBereiche(speicher).nummern;
  speicher.ersatzAnfordern = () => {
    throw new Error("kaputt");
  };
  await assert.rejects(funktionen.ersatzAnfordern({ tenantId: "t_x", oldNumberId: "x", maxNumbers: 1, lauf: "lauf_x" }), /kaputt/);
});
