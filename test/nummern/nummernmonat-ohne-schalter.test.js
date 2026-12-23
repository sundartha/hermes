import assert from "node:assert/strict";
import { test } from "node:test";

import { createQueue, makeProvisioningOrchestrator } from "../../src/nummern/eingang.ts";
import { OHNE_EL_ZUGANG, withConfigNamespaces } from "../config-namespaces-helper.js";
import { makePgTestStore } from "../pg-helpers.js";

const MANDANT = "t_nummernmonat";
const BUCHUNGSZEIT = "2027-03-10T08:15:00.000Z";
const EINE_FAELLIGE_NUMMER = { faellig: 1, gebucht: 1, ohnePreis: 0, fehler: 0 };

const findNumber = (zustand, id) => zustand.numbers.find((nummer) => nummer.id === id) ?? null;

async function taktOhneSchalter(t, optionen) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(BUCHUNGSZEIT) });
  t.mock.method(console, "log", () => {});
  const { store } = await makePgTestStore();
  store.load().numbers.push({ id: "num_nummernmonat", tenantId: MANDANT, status: "active", e164: "+14155550190", country: "US", monthlyCostCents: 92 });
  const monatslaeufe = [];
  const orchestrator = makeProvisioningOrchestrator({
    store,
    config: withConfigNamespaces({ ...OHNE_EL_ZUGANG, paymentEnabled: false }),
    queue: createQueue(),
    billing: {},
    metering: {
      recordNumberMonthMeter: () => {},
      recordDueNumberMonthMeters: ({ nowIso, tenantId }) => {
        monatslaeufe.push({ nowIso, tenantId });
        return EINE_FAELLIGE_NUMMER;
      },
      nachzuholendeMandanten: () => [],
    },
    numberProvisioning: () => ({}),
    handleProvisionJob: async () => ({}),
    resolveProvisionRetry: () => ({ ok: false }),
    audit: () => {},
    recordProvisioningJob: () => null,
    markProvisioningJob: () => null,
    classifyQueuedProvisioningJobs: () => ({ close: [], hold: [], redrive: [] }),
    findNumber,
  });
  const ergebnis = await orchestrator.settleDueNumberMonthMeters(optionen);
  return { ergebnis, monatslaeufe };
}

test("Stuendlicher Takt mit PAYMENT_ENABLED=false bucht die faelligen Nummernmonate aller Mandanten", async (t) => {
  const { ergebnis, monatslaeufe } = await taktOhneSchalter(t);

  assert.deepEqual(monatslaeufe, [{ nowIso: BUCHUNGSZEIT, tenantId: MANDANT }], "faellige Nummernmonate werden immer gebucht, ohne Schalter, je Kunde mit aktiver Nummer");
  assert.deepEqual(ergebnis, { gebucht: 1 });
});

test("Abo-Ereignis eines Mandanten mit PAYMENT_ENABLED=false bucht dessen faellige Nummernmonate", async (t) => {
  const { ergebnis, monatslaeufe } = await taktOhneSchalter(t, { tenantId: MANDANT });

  assert.deepEqual(monatslaeufe, [{ nowIso: BUCHUNGSZEIT, tenantId: MANDANT }], "faellige Nummernmonate des Mandanten werden immer gebucht, ohne Schalter");
  assert.deepEqual(ergebnis, { gebucht: 1 });
});
