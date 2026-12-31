import assert from "node:assert/strict";
import { test } from "node:test";

import { runNummerntausch } from "../../src/nummern/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { speicherMitNummern } from "../helpers/nummern-in-datenbank.js";

const MANDANT = "t_nummernbestand";
const ALT = "num_bestand_alt";
const ERSATZ_LESEN = `SELECT n.id, n.status, j.attempts FROM number n
  JOIN provisioning_job j ON j.number_id = n.id AND j.kind = 'number_swap'
  WHERE n.tenant_id = $1 AND n.id <> $2`;

async function tauschbestand() {
  const { store, db } = await speicherMitNummern({
    nummern: [{ id: ALT, tenantId: MANDANT, e164: "+4915799990088", provider: "telnyx", status: "active", providerNumberId: "pnum_alt", country: "DE" }],
  });
  const ersatzInDatenbank = async () => {
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);
    return (await db.query(ERSATZ_LESEN, [MANDANT, ALT])).rows.map((zeile) => ({ ...zeile }));
  };
  return { store, ersatzInDatenbank };
}

async function tauschlaufMitAblehnung(store) {
  let bestellungen = 0;
  await runNummerntausch({
    store,
    config: withConfigNamespaces({ provisioningEnabled: true, maxNumbersPerTenant: 1, paymentEnabled: true }),
    numberProvisioning: () => ({
      searchNumbers: async () => [{ e164: "+12025550188" }],
      bestellungenZurReferenz: async () => [],
      orderNumber: async () => {
        bestellungen += 1;
        throw new Error("Anbieter lehnt ab");
      },
      releaseNumber: async () => {},
    }),
    sipRegistrar: null,
    inboundTrunkSchreiber: null,
    logger: { log() {}, warn() {}, error() {} },
  });
  return bestellungen;
}

test("Lehnt der Anbieter die Bestellung der Ersatznummer ab, versucht der nächste Lauf dieselbe Ersatznummer noch einmal, statt eine zweite anzulegen", async () => {
  const { store, ersatzInDatenbank } = await tauschbestand();

  assert.equal(await tauschlaufMitAblehnung(store), 1, "der erste Lauf bestellt einmal");
  const nachDemErsten = await ersatzInDatenbank();
  assert.deepEqual(nachDemErsten.map(({ status, attempts }) => ({ status, attempts })), [{ status: "failed", attempts: 1 }]);

  assert.equal(await tauschlaufMitAblehnung(store), 1, "der zweite Lauf bestellt einmal");
  assert.deepEqual(await ersatzInDatenbank(), [{ id: nachDemErsten[0].id, status: "failed", attempts: 2 }]);
});
