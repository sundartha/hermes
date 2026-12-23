import assert from "node:assert/strict";
import { test } from "node:test";

import { runNummerntausch } from "../../src/nummern/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { makePgTestStore, legeMandantAn } from "../pg-helpers.js";

const MANDANT = "t_tausch_offen";
const ALTE_NUMMER_ID = "num_alt";
const PLATTFORMDECKE_MIT_PLATZ = 50;

function anbieterMitOffenerBestellung() {
  const spur = { referenzen: [], bestellungen: [], freigaben: [] };
  return {
    spur,
    async searchNumbers() {
      return [{ e164: "+12025550100" }];
    },
    async bestellungenZurReferenz(referenz) {
      spur.referenzen.push(referenz);
      return [{ status: "pending", e164: null }];
    },
    async orderNumber({ e164, customerReference }) {
      spur.bestellungen.push(customerReference);
      return { e164, providerNumberId: "pnum_neu" };
    },
    async releaseNumber(providerNumberId) {
      spur.freigaben.push(providerNumberId);
    },
  };
}

function registrierer() {
  const registriert = [];
  return {
    registriert,
    async ensureRegistration({ numberId }) {
      registriert.push(numberId);
      return { phoneNumberId: `phnum_${numberId}`, angelegt: true };
    },
    async removeRegistration() {},
  };
}

test("Nummerntausch: bei noch offener Bestellung der Ersatznummer gilt der Tausch als gescheitert und die alte Nummer bleibt", async () => {
  const { store } = await makePgTestStore();
  const state = store.load();
  state.tenants.push({ id: MANDANT, status: "active" });
  await legeMandantAn(store, MANDANT);
  state.numbers.push({
    id: ALTE_NUMMER_ID,
    tenantId: MANDANT,
    e164: "+4915799990001",
    provider: "telnyx",
    status: "active",
    providerNumberId: "pnum_alt",
    country: "DE",
    paymentIntentId: null,
  });
  const anbieter = anbieterMitOffenerBestellung();
  const sipRegistrar = registrierer();
  const zeilen = [];

  await runNummerntausch({
    store,
    config: withConfigNamespaces({
      provisioningEnabled: true,
      maxNumbers: PLATTFORMDECKE_MIT_PLATZ,
      maxNumbersPerTenant: 1,
      paymentEnabled: true,
    }),
    numberProvisioning: () => anbieter,
    sipRegistrar,
    inboundTrunkSchreiber: null,
    audit: { async record() {} },
    logger: { log: (zeile) => zeilen.push(zeile), warn() {}, error() {} },
  });

  const tauschZeilen = zeilen.filter((zeile) => zeile.startsWith("[nummerntausch]"));
  assert.equal(tauschZeilen.length, 1);
  assert.match(tauschZeilen[0], /ergebnis=kauf_fehlgeschlagen$/);
  assert.deepEqual(sipRegistrar.registriert, [], "die Ersatznummer wird nicht registriert");
  const { numbers } = store.load();
  const alt = numbers.find((nummer) => nummer.id === ALTE_NUMMER_ID);
  const ersatz = numbers.find((nummer) => nummer.tenantId === MANDANT && nummer.id !== ALTE_NUMMER_ID);
  assert.deepEqual(
    anbieter.spur,
    { referenzen: [`hermes-${ersatz.id}`], bestellungen: [], freigaben: [] },
    "nur nach der Bestellung der Ersatznummer gefragt, nichts bestellt, nichts freigegeben",
  );
  assert.equal(alt.status, "active", "die alte Nummer bleibt aktiv");
});
