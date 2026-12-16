import test from "node:test";
import assert from "node:assert/strict";
import { runStripeSubscriptionReconcile } from "../../src/billing/stripe-reconcile.ts";
import { tenantsForStripeReconcile } from "../../src/store/state-ops.js";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";
import { fakeProvisioner } from "../helpers.js";
import { ABGLEICH_KONFIG, PERIODE, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";

const NOW_MS = 1765000000000;

const fakeAudit = () => ({
  records: [],
  record(entry) {
    this.records.push(entry);
    return Promise.resolve();
  },
});

function fakeLogger() {
  const lines = [];
  return { lines, log: (m) => lines.push(String(m)), warn: (m) => lines.push(String(m)) };
}

function seedState({ tenantId, subscriptionId, cancelAtPeriodEnd = true, suspendedAt = null }) {
  return {
    tenants: [
      {
        id: tenantId,
        stripeCustomerId: `cus_${tenantId}`,
        stripeSubscriptionId: subscriptionId,
        stripeCancelAtPeriodEnd: cancelAtPeriodEnd,
        stripeEndetAm: cancelAtPeriodEnd ? PERIODE.ende : null,
        stripeAboZustand: "aktiv",
        suspendedAt,
        idpSubject: null,
      },
    ],
    numbers: [
      {
        id: `n_${tenantId}`,
        tenantId,
        status: NUMBER_STATUS.ACTIVE,
        provider: PROVIDER.TELNYX,
        providerNumberId: `ext_${tenantId}`,
      },
    ],
    numberAssignments: [
      { id: `a_${tenantId}`, numberId: `n_${tenantId}`, tenantId, assignedAt: "x", releasedAt: null },
    ],
  };
}

const ABO_FELDER = Object.freeze({
  subscriptionId: "stripeSubscriptionId",
  cancelAtPeriodEnd: "stripeCancelAtPeriodEnd",
  endetAm: "stripeEndetAm",
  zustand: "stripeAboZustand",
});

function fakeStore(s) {
  const findTenant = (tenantId) => s.tenants.find((t) => t.id === tenantId);
  return {
    load: () => s,
    save: () => {},
    withStoreLock: (fn) => fn(),
    tenantStripe: (tenantId) => ({ customerId: findTenant(tenantId)?.stripeCustomerId ?? null, paymentMethodId: null }),
    tenantSubscription: (tenantId) =>
      Object.fromEntries(Object.entries(ABO_FELDER).map(([feld, spalte]) => [feld, findTenant(tenantId)?.[spalte] ?? null])),
    setTenantSubscription: (tenantId, patch) => {
      const tenant = findTenant(tenantId);
      for (const [feld, spalte] of Object.entries(ABO_FELDER)) {
        if (tenant && patch[feld] !== undefined) tenant[spalte] = patch[feld];
      }
      return tenant ?? null;
    },
    setSuspendedAtIfAbsent: (tenantId) => {
      const t = findTenant(tenantId);
      if (t && !t.suspendedAt) t.suspendedAt = new Date(NOW_MS).toISOString();
    },
    tenantIdpSubject: (tenantId) => findTenant(tenantId)?.idpSubject ?? null,
    setContractEndCleanupPending: (tenantId, patch) => {
      const t = findTenant(tenantId);
      if (t) Object.assign(t, patch);
      return t ?? null;
    },
    tenantExists: (tenantId) => Boolean(findTenant(tenantId)),
  };
}

function makeDeps(s, { abos = [], stripeFehler } = {}) {
  const store = fakeStore(s);
  const calls = { setStatus: [], invalidate: [], abfragen: [] };
  const prov = fakeProvisioner();
  const audit = fakeAudit();
  return {
    calls,
    prov,
    audit,
    store,
    sweepDeps: {
      store,
      abgleichDeps: {
        store,
        config: ABGLEICH_KONFIG,
        billing: {
          listCustomerSubscriptions: async (kunde) => {
            calls.abfragen.push(kunde);
            if (stripeFehler) throw new Error(stripeFehler);
            return abos;
          },
          retrievePaymentMethodType: async () => null,
        },
        accounts: { setStatus: async (tenant, status) => calls.setStatus.push([tenant, status]) },
        sessions: { invalidateByTenant: async (tenant) => calls.invalidate.push(tenant) },
        audit: () => {},
        req: null,
        provision: async () => ({ ok: true, wert: { reason: "queued" } }),
        numberProvisioner: prov,
        workos: null,
        auditStore: audit,
      },
      logger: fakeLogger(),
    },
  };
}

test("tenantsForStripeReconcile: nur Tenants mit Abo und ohne suspendedAt", () => {
  const s = {
    tenants: [
      { id: "t_mit_abo", stripeSubscriptionId: "sub_a", suspendedAt: null },
      { id: "t_suspendiert", stripeSubscriptionId: "sub_b", suspendedAt: "2026-08-01T00:00:00Z" },
      { id: "t_ohne_abo", stripeSubscriptionId: null, suspendedAt: null },
      { id: "t_leer" },
    ],
  };
  assert.deepEqual(
    tenantsForStripeReconcile(s).map((t) => t.id),
    ["t_mit_abo"],
    "suspendierte Tenants und Tenants ohne Abo bleiben draussen",
  );
});

test("Heilung Kuendigungsfall: Stripe liefert das Abo canceled + Kuendigung war vorgemerkt -> Abgleich ergibt beendet, Suspend + Session-Kill + Telnyx-Release", async () => {
  const s = seedState({ tenantId: "t_heal", subscriptionId: "sub_heal", cancelAtPeriodEnd: true });
  const { sweepDeps, calls, prov } = makeDeps(s, { abos: [stripeAbo({ id: "sub_heal", status: "canceled" })] });

  const result = await runStripeSubscriptionReconcile(sweepDeps);

  assert.deepEqual(calls.abfragen, ["cus_t_heal"], "der Lauf fragt je Kandidat die Abo-Liste seines Stripe-Kunden ab");
  assert.equal(result.checked, 1);
  assert.equal(result.healed, 1, "ein Abgleich mit Ergebnis beendet zaehlt als geheilt");
  assert.equal(result.errors, 0, "der Abgleich je Kandidat laeuft ohne Fehler durch");
  assert.equal(s.tenants[0].stripeAboZustand, "beendet", "die Kopie steht nach dem Abgleich auf beendet");
  assert.deepEqual(calls.setStatus, [["t_heal", "suspended"]], "Tenant gesperrt");
  assert.deepEqual(calls.invalidate, ["t_heal"], "Sessions invalidiert");
  assert.ok(s.tenants[0].suspendedAt, "Grace-Anker gestempelt");
  assert.equal(s.numbers[0].status, NUMBER_STATUS.RELEASED, "Telnyx-Nummer freigegeben (Kuendigung)");
  assert.deepEqual(prov.log, ["release:ext_t_heal"], "Provider-DELETE genau 1x");
});

test("Idempotenz: der geheilte Tenant faellt aus dem Selektor - zweiter Lauf ist ein No-Op", async () => {
  const s = seedState({ tenantId: "t_idem", subscriptionId: "sub_idem", cancelAtPeriodEnd: true });
  const deps = makeDeps(s, { abos: [stripeAbo({ id: "sub_idem", status: "canceled" })] });

  await runStripeSubscriptionReconcile(deps.sweepDeps);
  const second = await runStripeSubscriptionReconcile(deps.sweepDeps);

  assert.equal(second.checked, 0, "suspendedAt schliesst den Tenant aus");
  assert.deepEqual(deps.calls.abfragen, ["cus_t_idem"], "der zweite Lauf fragt Stripe nicht mehr");
  assert.deepEqual(deps.calls.setStatus, [["t_idem", "suspended"]], "Suspend lief genau 1x");
  assert.deepEqual(deps.prov.log, ["release:ext_t_idem"], "kein zweiter Provider-DELETE");
});

test("Zahlungsausfall-Fall: Stripe liefert canceled OHNE vorgemerkte Kuendigung -> beendet, Suspend und Telnyx-Release wie bei Kuendigung", async () => {
  const s = seedState({ tenantId: "t_fail", subscriptionId: "sub_fail", cancelAtPeriodEnd: false });
  const deps = makeDeps(s, { abos: [stripeAbo({ id: "sub_fail", status: "canceled" })] });

  const result = await runStripeSubscriptionReconcile(deps.sweepDeps);

  assert.equal(result.errors, 0, "der Abgleich je Kandidat laeuft ohne Fehler durch");
  assert.equal(s.tenants[0].stripeAboZustand, "beendet", "die Kopie steht nach dem Abgleich auf beendet");
  assert.deepEqual(deps.calls.setStatus, [["t_fail", "suspended"]], "Tenant gesperrt");
  assert.equal(s.numbers[0].status, NUMBER_STATUS.RELEASED, "jedes Abo-Ende gibt die Nummer frei, auch ohne vorgemerkte Kuendigung");
  assert.deepEqual(deps.prov.log, ["release:ext_t_fail"], "Provider-DELETE genau 1x");
});

test("Stripe liefert past_due -> Kopie zahlung_offen, keine Sperre, Nummer unangetastet", async () => {
  const s = seedState({ tenantId: "t_offen", subscriptionId: "sub_offen", cancelAtPeriodEnd: false });
  const deps = makeDeps(s, { abos: [stripeAbo({ id: "sub_offen", status: "past_due" })] });

  const result = await runStripeSubscriptionReconcile(deps.sweepDeps);

  assert.equal(result.errors, 0, "der Abgleich je Kandidat laeuft ohne Fehler durch");
  assert.equal(result.healed, 0, "zahlung_offen zaehlt nicht als geheilt");
  assert.equal(s.tenants[0].stripeAboZustand, "zahlung_offen", "der Abgleich schreibt den Zustand von Stripe in die Kopie");
  assert.deepEqual(deps.calls.setStatus, [], "kein Suspend");
  assert.equal(s.tenants[0].suspendedAt, null, "kein Grace-Anker");
  assert.equal(s.numbers[0].status, NUMBER_STATUS.ACTIVE, "Nummer unangetastet");
});

test("Fail-closed: leere Abo-Liste bei Stripe -> weiss nicht, keine Mutation, kein Fehler", async () => {
  const s = seedState({ tenantId: "t_leer", subscriptionId: "sub_leer" });
  const deps = makeDeps(s, { abos: [] });

  const result = await runStripeSubscriptionReconcile(deps.sweepDeps);

  assert.deepEqual(deps.calls.abfragen, ["cus_t_leer"], "der Lauf fragt Stripe ab");
  assert.equal(result.errors, 0, "weiss nicht ist kein Fehler des Laufs");
  assert.equal(s.tenants[0].stripeAboZustand, "aktiv", "Kopie unveraendert");
  assert.deepEqual(deps.calls.setStatus, [], "kein Suspend ohne beurteilbaren Status");
});

test("Fail-closed: Stripe liefert nur ein anderes, beendetes Abo -> keine Mutation (beendet nur fuer genau dieses Abo)", async () => {
  const s = seedState({ tenantId: "t_fremd", subscriptionId: "sub_eigen" });
  const deps = makeDeps(s, { abos: [stripeAbo({ id: "sub_fremd", status: "canceled" })] });

  const result = await runStripeSubscriptionReconcile(deps.sweepDeps);

  assert.deepEqual(deps.calls.abfragen, ["cus_t_fremd"], "der Lauf fragt Stripe ab");
  assert.equal(result.errors, 0, "der Abgleich je Kandidat laeuft ohne Fehler durch");
  assert.equal(s.tenants[0].stripeAboZustand, "aktiv", "Kopie unveraendert");
  assert.equal(s.tenants[0].stripeSubscriptionId, "sub_eigen", "Abo-Kennung unveraendert");
  assert.deepEqual(deps.calls.setStatus, [], "kein Suspend");
  assert.equal(s.numbers[0].status, NUMBER_STATUS.ACTIVE, "Nummer unangetastet");
});

test("Fail-closed: Stripe-API-Fehler -> keine Mutation, als error gezaehlt, Sweep laeuft weiter", async () => {
  const s = seedState({ tenantId: "t_err", subscriptionId: "sub_err" });
  const deps = makeDeps(s, { stripeFehler: "listCustomerSubscriptions fehlgeschlagen (502)" });

  const result = await runStripeSubscriptionReconcile(deps.sweepDeps);

  assert.deepEqual(deps.calls.abfragen, ["cus_t_err"], "der Lauf fragt Stripe ab");
  assert.equal(result.checked, 1);
  assert.equal(result.errors, 1, "Stripe-Fehler zaehlt als error");
  assert.deepEqual(deps.calls.setStatus, [], "kein Suspend bei unerreichbarem Stripe");
  assert.equal(s.tenants[0].suspendedAt, null, "kein Grace-Anker");
  assert.equal(s.tenants[0].stripeAboZustand, "aktiv", "Kopie unveraendert");
  assert.ok(
    deps.sweepDeps.logger.lines.some((l) => l.includes("t_err")),
    "Fehler geloggt (PII-frei, nur Tenant-id)",
  );
});
