import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store/eingang.js";

const SICHT_MANDANT = "t_sicht";
const SICHT_FAELLE = [
  {
    fall: "aktive Nummer",
    numbers: [{ id: "n_1", tenantId: SICHT_MANDANT, status: "active", e164: "+4930111000001" }],
    erwartet: { number: "+4930111000001", numberStatus: "active", numberCountry: null },
  },
  {
    fall: "aktive US-Nummer",
    numbers: [{ id: "n_1", tenantId: SICHT_MANDANT, status: "active", e164: "+14155550123", country: "US" }],
    erwartet: { number: "+14155550123", numberStatus: "active", numberCountry: "US" },
  },
  {
    fall: "nach dem Tausch die Ersatznummer mit ihrem Land",
    numbers: [
      { id: "n_alt", tenantId: SICHT_MANDANT, status: "active", e164: "+14155550123", country: "US" },
      { id: "n_neu", tenantId: SICHT_MANDANT, status: "active", e164: "+14165550123", country: "CA" },
    ],
    provisioningJobs: [{ id: "j_1", tenantId: SICHT_MANDANT, kind: "number_swap", numberId: "n_neu", idempotencyKey: "tausch_n_alt", status: "done" }],
    erwartet: { number: "+14165550123", numberStatus: "active", numberCountry: "CA" },
  },
  { fall: "Kauf laeuft", numbers: [{ id: "n_1", tenantId: SICHT_MANDANT, status: "provisioning", e164: null, country: "US" }], erwartet: { number: "", numberStatus: "provisioning", numberCountry: null } },
  { fall: "Kauf aufgegeben", numbers: [{ id: "n_1", tenantId: SICHT_MANDANT, status: "failed", e164: null, country: "US" }], erwartet: { number: "", numberStatus: "failed", numberCountry: null } },
  { fall: "freigegeben", numbers: [{ id: "n_1", tenantId: SICHT_MANDANT, status: "released", e164: null }], erwartet: { number: "", numberStatus: "none", numberCountry: null } },
  { fall: "keine Nummer", numbers: [], erwartet: { number: "", numberStatus: "none", numberCountry: null } },
];

for (const { fall, numbers, provisioningJobs = [], erwartet } of SICHT_FAELLE) {
  test(`nummern: nummernsicht rechnet auf dem frisch gelesenen Nummernbild (${fall})`, async () => {
    const gelesen = [];
    const speicher = {
      nummernbildVon: async (tenantId) => {
        gelesen.push(tenantId);
        return { numbers, provisioningJobs };
      },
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
    load: () => ({ tenants: [{ id: SICHT_MANDANT }], numbers: [{ id: "n_kopie", tenantId: SICHT_MANDANT, status: "active", e164: "+4930111000009" }], provisioningJobs: [] }),
  };
  await assert.rejects(speicherBereiche(speicher).nummern.nummernsicht(SICHT_MANDANT), /nummern nicht lesbar/);
});

test("nummern: ein Wurf der Speicherfunktion wird zur Ablehnung", async () => {
  const speicher = {
    ersatzAnfordern: () => {
      throw new Error("kaputt");
    },
  };
  await assert.rejects(speicherBereiche(speicher).nummern.ersatzAnfordern({ tenantId: "t_x", oldNumberId: "x", lauf: "lauf_x" }), /kaputt/);
});
