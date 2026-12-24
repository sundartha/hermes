import test from "node:test";
import assert from "node:assert/strict";
import { aboAbgleichen } from "../../src/billing/eingang.ts";
import { runContractEndCleanupSweep } from "../../src/billing/eingang.ts";
import { nummernFreigabe } from "../../src/nummern/eingang.ts";
import { makeWorkosManagement } from "../../src/kundenkonto/eingang.ts";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { PROVIDER } from "../../src/begriffe/nummern-vergabe.ts";
import { fakeProvisioner } from "../helpers.js";
import { speicherMitNummern } from "../helpers/nummern-in-datenbank.js";
import { antwortetNie, mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import { pruefeNaht } from "../gemeinsam/naht-frist.mjs";
import { ABGLEICH_KONFIG, PERIODE, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";
import { kundenmailImSpeicher } from "../helpers/kundenmail-im-speicher.js";

const TENANT = "t_end";
const WORKOS_SUBJECT = "user_pii_should_never_leak_01";
const WORKOS_SECRET = "sk_workos_mgmt_should_never_leak";
const KOPIE_BEENDET = "beendet";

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

const NUMMER = {
  id: "n1",
  tenantId: TENANT,
  status: NUMBER_STATUS.ACTIVE,
  provider: PROVIDER.TELNYX,
  providerNumberId: "ext_1",
  e164: "+4930555000771",
};

async function seedState(over = {}) {
  const welt = await speicherMitNummern({ nummern: [NUMMER] });
  const nummernStatus = async () => (await welt.nummernzeile(NUMMER.id)).status;
  return { tenants: [{ id: TENANT, idpSubject: WORKOS_SUBJECT, zustand: KOPIE_BEENDET }], ...over, speicher: welt.store, nummernStatus };
}

function fakeStore(s) {
  const findTenant = (tenantId) => s.tenants.find((t) => t.id === tenantId);
  return {
    ...s.speicher,
    tenantIdpSubject: (tenantId) => findTenant(tenantId)?.idpSubject ?? null,
    tenantSubscription: (tenantId) => ({ zustand: findTenant(tenantId)?.zustand ?? null }),
    setContractEndCleanupPending: (tenantId, patch) => {
      const t = findTenant(tenantId);
      if (t) Object.assign(t, patch);
      return t ?? null;
    },
    tenantsPendingContractEndCleanup: () =>
      s.tenants.filter((t) => t.numberReleasePending),
  };
}

const successfulWorkos = () => {
  const calls = [];
  return {
    calls,
    deleteUser: async (subject) => {
      calls.push(subject);
      return { deleted: true };
    },
  };
};

test("Vertragsende-Lauf: Kopie beendet - Nummer freigegeben, Vermerk false, durabler Audit, kein Login geloescht", async () => {
  const s = await seedState({ tenants: [{ id: TENANT, idpSubject: WORKOS_SUBJECT, zustand: KOPIE_BEENDET, numberReleasePending: true }] });
  const store = fakeStore(s);
  const prov = fakeProvisioner();
  const audit = fakeAudit();
  const workos = successfulWorkos();

  await runContractEndCleanupSweep({
    store, numberProvisioner: prov, nummernFreigabe, workos, auditStore: audit, logger: fakeLogger(),
  });

  assert.deepEqual(
    Object.keys(s.tenants[0]).filter((feld) => feld.endsWith("Pending")),
    ["numberReleasePending"],
    "es gibt nur noch den Vermerk zur Nummern-Freigabe",
  );
  assert.equal(await s.nummernStatus(), NUMBER_STATUS.RELEASED, "Nummer wurde freigegeben");
  assert.deepEqual(workos.calls, [], "das Abo-Ende loescht kein Login bei WorkOS");
  assert.equal(s.tenants[0].numberReleasePending, false, "am Tenant persistiert");
  assert.ok(audit.records.some((r) => r.action === "did_released"), "Nummern-Freigabe durabel auditiert");
  assert.ok(!audit.records.some((r) => r.action.startsWith("workos_")), "kein Audit zu einer Login-Loeschung");
});

test("Vertragsende-Lauf: offener Vermerk, die Kopie zeigt ein laufendes Abo -> keine Freigabe, der Vermerk wird geloescht", async () => {
  for (const zustand of ["aktiv", "zahlung_offen"]) {
    const s = await seedState({ tenants: [{ id: TENANT, idpSubject: WORKOS_SUBJECT, zustand, numberReleasePending: true }] });
    const store = fakeStore(s);
    const prov = fakeProvisioner();
    const logger = fakeLogger();

    const sweep = await runContractEndCleanupSweep({ store, numberProvisioner: prov, nummernFreigabe, auditStore: fakeAudit(), logger });

    assert.equal(sweep.attempted, 1);
    assert.deepEqual(prov.log, [], `bei ${zustand} geht keine Freigabe an den Anbieter`);
    assert.equal(await s.nummernStatus(), NUMBER_STATUS.ACTIVE, `bei ${zustand} bleibt die Nummer active`);
    assert.equal(s.tenants[0].numberReleasePending, false, `bei ${zustand} wird der alte Vermerk geloescht`);
    assert.match(logger.lines.join("\n"), new RegExp(`\\[contract-end\\] uebersprungen tenant=${TENANT} zustand=${zustand}`));
  }
});

test("Vertragsende-Lauf: offener Vermerk, die Kopie ist beendet -> der Lauf gibt die Nummer frei", async () => {
  const s = await seedState({ tenants: [{ id: TENANT, idpSubject: WORKOS_SUBJECT, zustand: KOPIE_BEENDET, numberReleasePending: true }] });
  const store = fakeStore(s);
  const prov = fakeProvisioner();

  await runContractEndCleanupSweep({ store, numberProvisioner: prov, nummernFreigabe, auditStore: fakeAudit(), logger: fakeLogger() });

  assert.deepEqual(prov.log, ["release:ext_1"]);
  assert.equal(await s.nummernStatus(), NUMBER_STATUS.RELEASED);
  assert.equal(s.tenants[0].numberReleasePending, false);
});

function fakeAbgleichStore(s) {
  const inner = fakeStore(s);
  const findTenant = (tenantId) => s.tenants.find((t) => t.id === tenantId);
  const speicher = {
    ...inner,
    ...kundenmailImSpeicher(),
    tenantExists: (tenantId) => Boolean(findTenant(tenantId)),
    setSuspendedAtIfAbsent: () => {},
    tenantStripe: () => ({ customerId: "cus_end", paymentMethodId: null }),
    tenantSubscription: (tenantId) => ({
      subscriptionId: findTenant(tenantId)?.subscriptionId ?? null,
      zustand: findTenant(tenantId)?.zustand ?? null,
      cancelAtPeriodEnd: !!findTenant(tenantId)?.cancelAtPeriodEnd,
      endetAm: findTenant(tenantId)?.cancelAtPeriodEnd ? PERIODE.ende : null,
    }),
    setTenantSubscription: (tenantId, patch) => {
      const t = findTenant(tenantId);
      if (t && patch.zustand !== undefined) t.zustand = patch.zustand;
      return t ?? null;
    },
    ensureTenant: async (tenantId) => Boolean(findTenant(tenantId)),
  };
  return {
    ...speicher,
    aboGelesen: async (tenantId) => ({ abo: (await speicher.tenantSubscription(tenantId)), stripe: speicher.tenantStripe(tenantId) }),
  };
}

function abgleich(s, abos, { prov, audit, workos, setStatusCalls = [], invalidateCalls = [] }) {
  return aboAbgleichen({
    tenant: TENANT,
    deps: {
      store: fakeAbgleichStore(s),
      config: ABGLEICH_KONFIG,
      billing: { listCustomerSubscriptions: async () => abos, retrievePaymentMethodType: async () => null },
      accounts: { setStatus: async (t, status) => setStatusCalls.push([t, status]) },
      sessions: { invalidateByTenant: async (t) => invalidateCalls.push(t) },
      audit: () => {},
      req: {},
      provision: async () => ({}),
      numberProvisioner: prov,
      nummernFreigabe,
      workos,
      auditStore: audit,
    },
  });
}

function seedMitAbo({ subId, cancelAtPeriodEnd }) {
  return seedState({
    tenants: [{ id: TENANT, idpSubject: WORKOS_SUBJECT, subscriptionId: subId, zustand: "aktiv", cancelAtPeriodEnd }],
  });
}

test("Pflichttest 1: Abo endet nach Kuendigung (cancelAtPeriodEnd war gesetzt) -> Sperre greift, Nummer wird freigegeben, kein Login wird geloescht", async () => {
  const s = await seedMitAbo({ subId: "sub_c1", cancelAtPeriodEnd: true });
  const prov = fakeProvisioner();
  const audit = fakeAudit();
  const workos = successfulWorkos();
  const setStatusCalls = [];
  const invalidateCalls = [];

  const outcome = await abgleich(s, [stripeAbo({ id: "sub_c1", status: "canceled" })], {
    prov, audit, workos, setStatusCalls, invalidateCalls,
  });

  assert.equal(outcome.ergebnis, "beendet");
  assert.deepEqual(setStatusCalls, [[TENANT, "suspended"]], "die Sperre greift");
  assert.deepEqual(invalidateCalls, [TENANT], "Sessions werden invalidiert");
  assert.equal(await s.nummernStatus(), NUMBER_STATUS.RELEASED, "Nummer wurde freigegeben");
  assert.deepEqual(workos.calls, [], "das Abo-Ende loescht kein Login bei WorkOS");
  assert.equal(s.tenants[0].numberReleasePending, false);
});

test("Pflichttest 2 (wichtigster Test): Abo endet nach Zahlungsausfall OHNE vorherige Kuendigung -> Sperre greift, Nummer wird freigegeben, kein Login wird geloescht", async () => {
  const s = await seedMitAbo({ subId: "sub_pf1", cancelAtPeriodEnd: false });
  const prov = fakeProvisioner();
  const audit = fakeAudit();
  const workos = successfulWorkos();
  const setStatusCalls = [];
  const invalidateCalls = [];

  const outcome = await abgleich(s, [stripeAbo({ id: "sub_pf1", status: "canceled" })], {
    prov, audit, workos, setStatusCalls, invalidateCalls,
  });

  assert.equal(outcome.ergebnis, "beendet", "die Sperre greift");
  assert.deepEqual(setStatusCalls, [[TENANT, "suspended"]]);
  assert.deepEqual(invalidateCalls, [TENANT]);
  assert.equal(await s.nummernStatus(), NUMBER_STATUS.RELEASED, "jedes Abo-Ende gibt die Nummer frei, auch ohne vorherige Kuendigung");
  assert.deepEqual(prov.log, ["release:ext_1"], "genau ein Provider-Call");
  assert.deepEqual(workos.calls, [], "die WorkOS-Loeschung wird NICHT versucht");
  assert.equal(s.tenants[0].numberReleasePending, false);
  assert.ok(!audit.records.some((r) => r.action.startsWith("workos_")), "kein Audit zu einer Login-Loeschung");
});

test("Ergaenzung zu Pflichttest 2: offene Zahlung bei Stripe (past_due) -> weder Sperre noch Freigabe noch Loeschung", async () => {
  const s = await seedMitAbo({ subId: "sub_d_nocancel", cancelAtPeriodEnd: false });
  const prov = fakeProvisioner();
  const audit = fakeAudit();
  const workos = successfulWorkos();
  const setStatusCalls = [];

  const outcome = await abgleich(s, [stripeAbo({ id: "sub_d_nocancel", status: "past_due" })], {
    prov, audit, workos, setStatusCalls,
  });

  assert.equal(outcome.ergebnis, "zahlung_offen");
  assert.deepEqual(setStatusCalls, [], "offene Zahlung sperrt das Login nicht");
  assert.equal(await s.nummernStatus(), NUMBER_STATUS.ACTIVE);
  assert.deepEqual(workos.calls, []);
});

const WORKOS_CFG = {
  auth: { workosApiBase: "https://api.workos.test", workosManagementApiKey: WORKOS_SECRET },
};

const NUTZER_PRUEFEN_FRIST_MS = 10_000;

test("WorkOS-Fristen: antwortet WorkOS auf die Nutzerprüfung nicht, bricht userExists nach 10 Sekunden ab", async () => {
  const workos = makeWorkosManagement(WORKOS_CFG, { _fetch: antwortetNie });

  const fristen = await mitKurzerFrist(() =>
    assert.rejects(workos.userExists("user_01ABC"), { name: "TimeoutError" }),
  );

  assert.deepEqual(fristen, [NUTZER_PRUEFEN_FRIST_MS]);
});

test("WorkOS: ohne eingereichtes fetch geht die Prüfung mit Frist hinaus", async () => {
  await pruefeNaht(() => makeWorkosManagement(WORKOS_CFG).userExists("user_01ABC"), [NUTZER_PRUEFEN_FRIST_MS]);
});

test("WorkOS-Fristen: antwortet WorkOS auf das Löschen eines Logins nicht, bricht deleteUser nach 10 Sekunden ab", async () => {
  const workos = makeWorkosManagement(WORKOS_CFG, { _fetch: antwortetNie });

  const fristen = await mitKurzerFrist(() =>
    assert.rejects(workos.deleteUser("user_01ABC"), { name: "TimeoutError" }),
  );

  assert.deepEqual(fristen, [NUTZER_PRUEFEN_FRIST_MS]);
});

const H4A_TENANT = "t_h4a";
const beendeteKopie = () => ({ zustand: KOPIE_BEENDET });

function h4aSammler() {
  const lines = [];
  return { lines, warn: (m) => lines.push(String(m)), log: () => {} };
}

function h4aVermerk() {
  const vermerk = { numberReleasePending: true };
  return {
    vermerk,
    tenantsPendingContractEndCleanup: () => (vermerk.numberReleasePending ? [{ id: H4A_TENANT }] : []),
    setContractEndCleanupPending: (tenantId, patch) => {
      if (tenantId === H4A_TENANT) Object.assign(vermerk, patch);
      return null;
    },
  };
}

test("h4a: ohne Nummern-Provisioner bleibt die Freigabe offen und das Log nennt den Mandanten", async () => {
  const logger = h4aSammler();
  const { vermerk, ...speicher } = h4aVermerk();
  const store = { ...speicher, tenantSubscription: beendeteKopie };
  await runContractEndCleanupSweep({ store, numberProvisioner: null, logger });
  assert.deepEqual(vermerk, { numberReleasePending: true }, "es gibt nur noch den Vermerk zur Nummern-Freigabe");
  assert.equal(logger.lines.length, 1, "kein Logeintrag zu einer Login-Loeschung");
  assert.match(logger.lines[0], /kein Nummern-Provisioner injiziert - Freigabe offen tenant=t_h4a$/);
});

test("h4a: Fehler bei der Nummern-Freigabe im Vertragsende nennt Meldung bzw. Text", async () => {
  const logger = h4aSammler();
  const { vermerk, ...speicher } = h4aVermerk();
  const welt = await speicherMitNummern({ mandanten: [H4A_TENANT] });
  const store = { ...welt.store, ...speicher, tenantSubscription: beendeteKopie };
  await welt.db.exec("ALTER TABLE number RENAME TO number_weg");
  try {
    await runContractEndCleanupSweep({
      store,
      numberProvisioner: { releaseNumber: async () => null },
      nummernFreigabe,
      auditStore: { record: async () => {} },
      logger,
    });
  } finally {
    await welt.db.exec("ALTER TABLE number_weg RENAME TO number");
  }
  assert.equal(vermerk.numberReleasePending, true);
  assert.match(logger.lines.join("\n"), /Nummern-Freigabe fehlgeschlagen tenant=t_h4a: relation "number" does not exist$/);
});
