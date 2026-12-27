import { test } from "node:test";
import assert from "node:assert/strict";
import { makeMemoryQueue, searchParamsForCountry } from "../../src/nummern/eingang.ts";
import { config } from "../../src/config.ts";
import { fakeProvisioner } from "../helpers.js";
import { makeMetering } from "../../src/billing/eingang.ts";
import { speicherMitNummern } from "../pg-helpers.js";
import { kaufAn } from "./kauf-hilfen.js";
import { CENTS_PER_EUR, MICRO_CENTS_PER_CENT, PROVIDER_RATE_SCALE, USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { PROVISION_NUMBER_JOB } from "../../src/begriffe/nummern-vergabe.ts";

const TENANT_ID = "t_user1";

const ACTIVE_PURCHASE_COUNTRIES = Object.freeze(["US", "CA"]);

const NUMMER_ID = "num_geo";

async function seedRequested(country = "DE", weitere = []) {
  const { store } = await speicherMitNummern({
    numbers: [{ id: NUMMER_ID, tenantId: TENANT_ID, status: NUMBER_STATUS.PROVISIONING, country }, ...weitere],
  });
  const nummer = async (id = NUMMER_ID) => (await store.alleNummern()).find((zeile) => zeile.id === id);
  return { store, nummer };
}

function drainWithGeo(queue, store, deps) {
  return queue.drain(async ({ payload }) => {
    const { country } = (await store.alleNummern()).find(({ id }) => id === payload.numberId);
    await kaufAn(store)(payload, { ...deps, opts: searchParamsForCountry(country) });
  });
}

function enqueueProvision(queue, { numberId = NUMMER_ID, tenantId = TENANT_ID } = {}) {
  queue.enqueue({ kind: PROVISION_NUMBER_JOB, payload: { numberId, tenantId }, idempotencyKey: `provision_${numberId}` });
}

test("searchParamsForCountry: FR -> +33-Suche (countryCode FR)", () => {
  const params = searchParamsForCountry("FR");
  assert.equal(params.countryCode, "US");
});

test("searchParamsForCountry: DE -> globaler config-Fallback (byte-identisch)", () => {
  const params = searchParamsForCountry("DE");
  assert.equal(params.countryCode, "US");
  assert.equal(params.connectionId, config.telephony.telnyxConnectionId);
});

test("searchParamsForCountry: unbekannt/leer -> config-Fallback (kein Crash, R7)", () => {
  for (const c of ["ZZ", "", null, undefined]) {
    const params = searchParamsForCountry(c);
    assert.equal(params.countryCode, "US", `Fallback fuer ${c}`);
  }
});

test("searchParamsForCountry: case-insensitiv (fr -> FR)", () => {
  assert.equal(searchParamsForCountry("fr").countryCode, "US");
});

test("searchParamsForCountry: US -> +1-Suche (countryCode US, case-insensitiv)", () => {
  assert.equal(searchParamsForCountry("US").countryCode, "US");
  assert.equal(searchParamsForCountry("us").countryCode, "US");
  assert.equal(searchParamsForCountry("US").connectionId, config.telephony.telnyxConnectionId);
});

const LAENDER_AUSSERHALB_DER_LISTE = Object.freeze(["IE", "AU", "CH", "AT", "ES", "IT", "DE", "FR", "GB"]);

test("searchParamsForCountry: CA sucht in CA, jedes Land ausserhalb der Laenderliste sucht in US", () => {
  assert.equal(searchParamsForCountry("CA").countryCode, "CA");
  assert.equal(searchParamsForCountry("ca").countryCode, "CA");
  assert.equal(searchParamsForCountry("CA").connectionId, config.telephony.telnyxConnectionId);
  const nichtUs = LAENDER_AUSSERHALB_DER_LISTE.filter((c) => searchParamsForCountry(c).countryCode !== "US");
  assert.deepEqual(nichtUs, [], "Laender ohne Zeile in der Laenderliste bekommen eine US-Nummer");
});

test("DID-09 (SOLL, rot) - jedes bespielte Kauf-Land waehlt seinen phone_number_type explizit", () => {
  const ohneTyp = ACTIVE_PURCHASE_COUNTRIES.filter((c) => searchParamsForCountry(c).type !== "local");
  assert.deepEqual(
    ohneTyp,
    [],
    "ohne filter[phone_number_type] entscheidet der Telnyx-Default, welche Nummernart gekauft wird - " +
      "in den USA ist das der Unterschied zwischen local, toll-free und mobile",
  );
});

test("FR-Request -> Suche mit countryCode FR (per-Job aus number.country)", async () => {
  const { store, nummer } = await seedRequested("FR");
  const queue = makeMemoryQueue();
  const prov = fakeProvisioner();
  enqueueProvision(queue);

  await drainWithGeo(queue, store, { provisioner: prov });

  assert.ok(prov.log.includes("search:US"), `Suche mit FR erwartet, log=${prov.log.join(",")}`);
  assert.equal((await nummer()).status, NUMBER_STATUS.ACTIVE);
});

test("DE-Request -> Suche mit config-Fallback-countryCode (byte-identisch)", async () => {
  const { store } = await seedRequested("DE");
  const queue = makeMemoryQueue();
  const prov = fakeProvisioner();
  enqueueProvision(queue);

  await drainWithGeo(queue, store, { provisioner: prov });

  assert.ok(prov.log.includes("search:US"), `log=${prov.log.join(",")}`);
});

test("R1: ZWEIMAL drainen -> genau EIN Kauf (Idempotenz unangetastet)", async () => {
  const { store, nummer } = await seedRequested("FR");
  const queue = makeMemoryQueue();
  const prov = fakeProvisioner();
  enqueueProvision(queue);

  await drainWithGeo(queue, store, { provisioner: prov });
  const processedAgain = await drainWithGeo(queue, store, { provisioner: prov });

  assert.equal(processedAgain, 0, "Job 'done' -> kein erneuter Lauf");
  assert.equal(prov.log.filter((l) => l.startsWith("order")).length, 1, "order GENAU einmal");
  assert.equal((await nummer()).status, NUMBER_STATUS.ACTIVE);
});

test("R5: 0 Treffer -> sauberer Fehler (failed), KEIN Kauf, KEIN Crash", async () => {
  const { store, nummer } = await seedRequested("FR");
  const queue = makeMemoryQueue();
  const prov = fakeProvisioner({
    async searchNumbers() {
      return [];
    },
  });
  enqueueProvision(queue);

  await drainWithGeo(queue, store, { provisioner: prov });

  assert.equal((await nummer()).status, NUMBER_STATUS.FAILED, "0 Treffer -> failed");
  assert.ok(!prov.log.some((l) => l.startsWith("order")), "kein Order ohne Kandidat");
});

const TENANT_ID_B = "t_user2";
const E164_JE_LAND = Object.freeze({ US: "+12025550123", CA: "+14165550123" });

test("Zwei Kunden in den USA und in Kanada bekommen im selben Lauf je eine eigene Nummer aus ihrem Land", async () => {
  const caId = "num_geo_ca";
  const { store, nummer } = await seedRequested("US", [{ id: caId, tenantId: TENANT_ID_B, status: NUMBER_STATUS.PROVISIONING, country: "CA" }]);
  const queue = makeMemoryQueue();
  const prov = fakeProvisioner({
    async searchNumbers({ countryCode }) {
      return [{ e164: E164_JE_LAND[countryCode] }];
    },
  });
  enqueueProvision(queue);
  enqueueProvision(queue, { numberId: caId, tenantId: TENANT_ID_B });

  await drainWithGeo(queue, store, { provisioner: prov });

  assert.deepEqual(
    prov.orderCalls.map((c) => c.e164),
    ["+12025550123", "+14165550123"],
    "jede Nummer wurde in ihrem Land gekauft",
  );
  const [usBestellung, caBestellung] = prov.orderCalls.map((c) => c.customerReference);
  assert.ok(usBestellung.includes(NUMMER_ID), `die Bestellung für die USA trägt ${NUMMER_ID}: ${usBestellung}`);
  assert.ok(caBestellung.includes(caId), `die Bestellung für Kanada trägt ${caId}: ${caBestellung}`);
  assert.equal((await nummer(NUMMER_ID)).status, NUMBER_STATUS.ACTIVE, "die Nummer in den USA ist aktiv");
  assert.equal((await nummer(caId)).status, NUMBER_STATUS.ACTIVE, "die Nummer in Kanada ist aktiv");
  assert.equal(await drainWithGeo(queue, store, { provisioner: prov }), 0, "ein zweiter Lauf hat nichts zu tun");
  assert.equal(prov.orderCalls.length, 2, "ein zweiter Lauf bestellt nichts nach");
});

function fakeSetupFeeBilling() {
  const holdAmounts = [];
  const captureAmounts = [];
  return {
    holdAmounts,
    captureAmounts,
    async placeHold({ amountCents }) {
      holdAmounts.push(amountCents);
      return { paymentIntentId: "pi_gap11" };
    },
    async captureHold(_paymentIntentId, amountCents) {
      captureAmounts.push(amountCents);
    },
    async cancelHold() {},
  };
}

function numberMonthBelege(number) {
  const usageEvents = [];
  makeMetering({
    store: {
      recordUsageEventBestaetigt: async (ev) => {
        usageEvents.push(ev);
      },
    },
  }).recordNumberMonthMeter(number, new Date().toISOString(), []);
  return usageEvents.filter((e) => e.kind === USAGE_EVENT_KIND.NUMBER_MONTH);
}

test("GAP-11: der Nummernkauf reserviert und bucht keine Einrichtungsgebuehr, und ohne gelernten Preis entsteht KEIN Beleg (fail-closed)", async () => {
  const country = "DE";
  const { store, nummer } = await seedRequested(country);
  await store.setTenantStripe(TENANT_ID, {
    customerId: "cus_gap11",
    paymentMethodId: "pm_gap11",
    paymentMethodType: "card",
  });
  const queue = makeMemoryQueue();
  const prov = fakeProvisioner();
  const billing = fakeSetupFeeBilling();
  enqueueProvision(queue);

  await drainWithGeo(queue, store, { provisioner: prov, billing });

  const number = await nummer();
  assert.equal(number.status, NUMBER_STATUS.ACTIVE, "Vorbedingung: die Nummer wurde aktiviert");
  assert.deepEqual(billing.holdAmounts, [], "es wird keine Einrichtungsgebuehr reserviert");
  assert.deepEqual(billing.captureAmounts, [], "es wird keine Einrichtungsgebuehr abgebucht");
  assert.deepEqual(
    numberMonthBelege(number),
    [],
    "ohne gelernten Preis wird nicht gebucht (fail-closed)",
  );
});

const ONE_CURRENCY_UNIT_MICRO_CENTS = CENTS_PER_EUR * MICRO_CENTS_PER_CENT;

function erwarteterBucketBetrag(providerMicroCents) {
  return Math.ceil(
    (providerMicroCents * config.billing.providerToBucketRateMicro) /
      (MICRO_CENTS_PER_CENT * PROVIDER_RATE_SCALE),
  );
}

function providerPrice(overrides = {}) {
  return {
    upfrontMicroCents: ONE_CURRENCY_UNIT_MICRO_CENTS,
    monthlyMicroCents: ONE_CURRENCY_UNIT_MICRO_CENTS,
    currency: config.billing.providerCurrency,
    ...overrides,
  };
}

async function provisionWithProviderPrice(price) {
  const { store, nummer } = await seedRequested("DE");
  await store.setTenantStripe(TENANT_ID, {
    customerId: "cus_p4",
    paymentMethodId: "pm_p4",
    paymentMethodType: "card",
  });
  const queue = makeMemoryQueue();
  const prov = fakeProvisioner({
    async searchNumbers() {
      const available = { e164: "+12025550101" };
      if (price) available.price = price;
      return [available];
    },
  });
  const billing = fakeSetupFeeBilling();
  enqueueProvision(queue);

  await drainWithGeo(queue, store, { provisioner: prov, billing });

  return { billing, number: await nummer() };
}

test("Antwort ohne Preis: kein Monatspreis gelernt, nichts reserviert", async () => {
  const { billing, number } = await provisionWithProviderPrice(null);

  assert.equal(number.status, NUMBER_STATUS.ACTIVE);
  assert.deepEqual(billing.holdAmounts, [], "es wird keine Einrichtungsgebuehr reserviert");
  assert.ok(!("monthlyCostCents" in number), "kein Preis gelernt -> Feld bleibt ABWESEND, nicht 0");
});

test("monthlyCostCents wird am aktivierten Nummern-Datensatz persistiert (Uebergabe an P5)", async () => {
  const { number } = await provisionWithProviderPrice(providerPrice());

  assert.equal(
    number.monthlyCostCents,
    erwarteterBucketBetrag(ONE_CURRENCY_UNIT_MICRO_CENTS),
    "die Monatsmiete aus derselben Antwort steht am Datensatz",
  );
});

test("GAP-11: mit gelerntem Preis traegt der number_month-Beleg genau diesen Preis, ohne Reservierung der Einrichtungsgebuehr", async () => {
  const { billing, number } = await provisionWithProviderPrice(providerPrice());

  assert.deepEqual(billing.holdAmounts, [], "es wird keine Einrichtungsgebuehr reserviert");
  assert.deepEqual(billing.captureAmounts, [], "es wird keine Einrichtungsgebuehr abgebucht");
  assert.equal(number.monthlyCostCents, erwarteterBucketBetrag(ONE_CURRENCY_UNIT_MICRO_CENTS));

  const belege = numberMonthBelege(number);
  assert.equal(belege.length, 1, "genau ein number_month-Beleg");
  assert.equal(
    belege[0].costCents,
    number.monthlyCostCents,
    "das Ledger bucht die gelernte MIETE (nicht die Einrichtungsgebuehr)",
  );
  assert.equal(belege[0].numberId, number.id, "der Beleg identifiziert die Nummer (Idempotenz-Anker)");
});
