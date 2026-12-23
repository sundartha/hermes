import { test } from "node:test";
import assert from "node:assert/strict";

const { runNummerntausch } = await import("../../src/nummern/eingang.ts");
const { withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { speicherMitNummern, tauschspurEinfuegen } = await import("../helpers/nummern-in-datenbank.js");

const DECKE = 50;
const MANDANT = "t_ersatz_aktiv";
const ALT = `num_${MANDANT}`;
const ERSATZ = `num_${MANDANT}_ersatz`;

async function mitAktiverErsatznummer() {
  const { store, db, nummernzeile } = await speicherMitNummern({
    nummern: [
      { id: ALT, tenantId: MANDANT, e164: "+4915755500105", providerNumberId: `pnum_${MANDANT}`, country: "DE" },
      { id: ERSATZ, tenantId: MANDANT, e164: "+12025550188", providerNumberId: "pnum_ersatz", providerAgentPhoneNumberId: "phnum_ersatz", country: "US" },
    ],
  });
  await tauschspurEinfuegen(db, { tenantId: MANDANT, alt: ALT, ersatz: ERSATZ, createdAt: "2026-12-01T10:00:00.000Z" });
  await store.init();
  return { store, nummernzeile };
}

test("Nummerntausch: eine schon aktive Ersatznummer wird nicht noch einmal gekauft", async () => {
  const { store, nummernzeile } = await mitAktiverErsatznummer();
  const anbieter = { anfragen: 0 };
  const zaehlen = async () => {
    anbieter.anfragen += 1;
    return [];
  };
  const zeilen = [];

  await runNummerntausch({
    store,
    config: withConfigNamespaces({ provisioningEnabled: true, maxNumbers: DECKE, maxNumbersPerTenant: 1, paymentEnabled: true }),
    numberProvisioning: () => ({ searchNumbers: zaehlen, bestellungenZurReferenz: zaehlen, orderNumber: zaehlen, releaseNumber: zaehlen }),
    sipRegistrar: null,
    inboundTrunkSchreiber: null,
    logger: { log: (zeile) => zeilen.push(zeile), warn() {}, error() {} },
  });

  assert.equal(anbieter.anfragen, 0, "der Anbieter wird nicht gefragt");
  assert.deepEqual(zeilen.filter((zeile) => zeile.startsWith("[nummerntausch]")), [
    `[nummerntausch] tenant=${MANDANT} alt=…0105 neu=…0188 ergebnis=ersatz_aktiv`,
  ]);
  assert.equal((await nummernzeile(ERSATZ)).status, "active");
});
