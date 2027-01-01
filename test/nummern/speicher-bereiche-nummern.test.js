import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store/eingang.js";
import { speicherMitNummern } from "../pg-helpers.js";

const SICHT_FAELLE = [
  {
    fall: "aktive deutsche Nummer, das Land kommt aus der Vorwahl",
    tenantId: "t_aktiv",
    numbers: [{ id: "n_aktiv", status: "active", e164: "+4930111000001" }],
    erwartet: { number: "+4930111000001", numberStatus: "active", numberCountry: "DE" },
  },
  {
    fall: "aktive US-Nummer",
    tenantId: "t_us",
    numbers: [{ id: "n_us", status: "active", e164: "+14155550123", country: "US" }],
    erwartet: { number: "+14155550123", numberStatus: "active", numberCountry: "US" },
  },
  {
    fall: "nach dem Tausch die Ersatznummer mit ihrem Land",
    tenantId: "t_tausch",
    numbers: [
      { id: "n_alt", status: "active", e164: "+14155550124", country: "US" },
      { id: "n_neu", status: "active", e164: "+14165550123", country: "CA" },
    ],
    provisioningJobs: [{ id: "j_tausch", kind: "number_swap", numberId: "n_neu", idempotencyKey: "tausch_n_alt", status: "done" }],
    erwartet: { number: "+14165550123", numberStatus: "active", numberCountry: "CA" },
  },
  {
    fall: "alte Nummer ohne Anbieter, Land und Registrierung",
    tenantId: "t_alt",
    numbers: [{ id: "n_nur_pflicht", status: "active", e164: "+14155550126", provider: null, country: null }],
    erwartet: { number: "+14155550126", numberStatus: "active", numberCountry: null },
  },
  {
    fall: "aktive Nummer neben einer alten Zeile mit dem frueheren Zustand requested",
    tenantId: "t_requested",
    numbers: [
      { id: "n_requested", status: "requested", e164: null },
      { id: "n_daneben", status: "active", e164: "+14155550127", country: "US" },
    ],
    erwartet: { number: "+14155550127", numberStatus: "active", numberCountry: "US" },
  },
  {
    fall: "Kauf laeuft",
    tenantId: "t_kauf",
    numbers: [{ id: "n_kauf", status: "provisioning", e164: null, country: "US" }],
    erwartet: { number: "", numberStatus: "provisioning", numberCountry: null },
  },
  {
    fall: "Kauf aufgegeben",
    tenantId: "t_aufgegeben",
    numbers: [{ id: "n_aufgegeben", status: "failed", e164: null, country: "US" }],
    erwartet: { number: "", numberStatus: "failed", numberCountry: null },
  },
  {
    fall: "freigegeben",
    tenantId: "t_frei",
    numbers: [{ id: "n_frei", status: "released", e164: null }],
    erwartet: { number: "", numberStatus: "none", numberCountry: null },
  },
  { fall: "keine Nummer", tenantId: "t_ohne", numbers: [], erwartet: { number: "", numberStatus: "none", numberCountry: null } },
];

const beimKunden = (bereich) => SICHT_FAELLE.flatMap(({ tenantId, [bereich]: zeilen = [] }) => zeilen.map((zeile) => ({ tenantId, ...zeile })));
const { store } = await speicherMitNummern({ numbers: beimKunden("numbers"), provisioningJobs: beimKunden("provisioningJobs") });

for (const { fall, tenantId, erwartet } of SICHT_FAELLE) {
  test(`Der Kunde sieht Nummer, Zustand und Land seiner Nummer: ${fall}`, async () => {
    assert.deepEqual(await speicherBereiche(store).nummern.nummernsicht(tenantId), erwartet);
  });
}

test("Sind die Nummern nicht lesbar, bekommt der Aufrufer den Fehler statt „keine Nummer“", async () => {
  const { store: ausgefallen, db } = await speicherMitNummern({ numbers: [{ id: "n_ausfall", tenantId: "t_ausfall", status: "active", e164: "+14155550125" }] });
  await db.query("ALTER TABLE number RENAME TO number_ausgefallen");

  await assert.rejects(speicherBereiche(ausgefallen).nummern.nummernsicht("t_ausfall"), /relation "number" does not exist/);
});
