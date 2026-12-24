import { test } from "node:test";
import assert from "node:assert/strict";
import { mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import { withFetch } from "../helpers.js";
import { NUMMERNAUFLOESUNG, telnyxMitBestellungen } from "../helpers/telnyx-bestellungen.js";

process.env.TELNYX_API_BASE = "https://telnyx.test";
process.env.TELNYX_API_KEY = "KEYtest-tausch-id-offen";

const { withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { makePgTestStore, legeMandantAn } = await import("../pg-helpers.js");
const { nummerAendern, nummerEinfuegen } = await import("../helpers/nummern-in-datenbank.js");
const { runNummerntausch } = await import("../../src/nummern/eingang.ts");
const { numberProvisioning } = await import("../../src/telephony/registry.ts");

const TENANT = "t_tausch_id_offen";
const GEKAUFT = "+12025550177";
const LOGZEILE = /ergebnis=(\S+)$/;

function anbieter(bestellung) {
  const spur = { bestellungen: [] };
  return {
    spur,
    async searchNumbers() {
      return [{ e164: GEKAUFT }];
    },
    async bestellungenZurReferenz() {
      return [];
    },
    async orderNumber({ e164, customerReference }) {
      spur.bestellungen.push(customerReference);
      return bestellung(spur.bestellungen.length, e164);
    },
    async releaseNumber() {},
  };
}

async function lauf(store, telnyx) {
  const zeilen = [];
  const logger = { log: (zeile) => zeilen.push(zeile), warn() {}, error() {} };
  await runNummerntausch({
    store,
    config: withConfigNamespaces({ provisioningEnabled: true, maxNumbers: 50, maxNumbersPerTenant: 1, paymentEnabled: true }),
    numberProvisioning: () => telnyx,
    sipRegistrar: { ensureRegistration: async ({ numberId }) => ({ phoneNumberId: `phnum_${numberId}`, angelegt: true }) },
    inboundTrunkSchreiber: null,
    logger,
  });
  return zeilen.filter((zeile) => zeile.startsWith("[nummerntausch]")).map((zeile) => zeile.match(LOGZEILE)[1]);
}

async function mitAlterNummer() {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, TENANT);
  await nummerEinfuegen(db, {
    id: `num_${TENANT}`,
    tenantId: TENANT,
    e164: "+4915799990077",
    status: "active",
    providerNumberId: "pnum_alt",
    country: "DE",
  });
  await store.init();
  return { store, db };
}

const ersatz = async (store) => (await store.nummernbildVon(TENANT)).numbers.find((nummer) => nummer.id !== `num_${TENANT}`);

async function ersatzAendern(db, store, felder) {
  const { id, tenantId } = await ersatz(store);
  await nummerAendern(db, { id, tenantId, ...felder });
}

test("Kriterium 1: gekauft, ID offen -> naechster Tausch-Lauf kauft nicht erneut, er uebernimmt die Bestellung ueber die Kundenreferenz", async () => {
  const { store } = await mitAlterNummer();
  const telnyx = telnyxMitBestellungen({ e164: GEKAUFT, providerNumberId: "pnum_gekauft" });
  telnyx.nummernaufloesung = NUMMERNAUFLOESUNG.HAENGT;
  let ergebnisse;
  await mitKurzerFrist(() =>
    withFetch(telnyx.fetchImpl, async () => {
      const provider = numberProvisioning();
      await lauf(store, provider);
      assert.equal((await ersatz(store)).status, "provisioning");
      telnyx.nummernaufloesung = NUMMERNAUFLOESUNG.OK;
      ergebnisse = await lauf(store, provider);
    }),
  );

  assert.deepEqual(ergebnisse, ["ersatz_aktiv"], "der naechste Tausch-Lauf uebernimmt die gefundene Bestellung");
  assert.equal(telnyx.bestellungen.length, 1, "die Ersatz-Nummer wird nicht ein zweites Mal gekauft");
  const [bestellung] = telnyx.bestellungen;
  assert.equal(bestellung.koerper.customer_reference, `hermes-${(await ersatz(store)).id}`, "der Tausch kauft mit der Kundenreferenz der Ersatz-Nummer");
  assert.equal((await ersatz(store)).status, "active");
  assert.equal((await ersatz(store)).e164, GEKAUFT);
});

test("Kriterium 2: provisioning ohne bestaetigten Kauf wird auf requested zurueckgesetzt und neu gekauft", async () => {
  const { store, db } = await mitAlterNummer();
  const telnyx = anbieter((anzahl, e164) => {
    if (anzahl === 1) throw new Error("Telnyx lehnt ab");
    return { e164, providerNumberId: "pnum_2" };
  });
  await lauf(store, telnyx);
  await ersatzAendern(db, store, { status: "provisioning" });

  const ergebnisse = await lauf(store, telnyx);

  assert.deepEqual(ergebnisse, ["ersatz_aktiv"]);
  assert.equal(telnyx.spur.bestellungen.length, 2);
  assert.equal((await ersatz(store)).status, "active");
});

test("Kriterium 2: Ersatz im Zustand failed mit gemerkter Nummer wird weiter neu gekauft", async () => {
  const { store, db } = await mitAlterNummer();
  const telnyx = anbieter((anzahl, e164) => {
    if (anzahl === 1) throw new Error("Telnyx lehnt ab");
    return { e164, providerNumberId: "pnum_2" };
  });
  await lauf(store, telnyx);
  await ersatzAendern(db, store, { status: "failed", e164: GEKAUFT });

  const ergebnisse = await lauf(store, telnyx);

  assert.deepEqual(ergebnisse, ["ersatz_aktiv"]);
  assert.equal(telnyx.spur.bestellungen.length, 2);
});
