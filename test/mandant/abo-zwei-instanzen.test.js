import { test } from "node:test";
import assert from "node:assert/strict";

import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const ABO_ZEILE_SQL = `SELECT stripe_subscription_id, stripe_plan_slug, stripe_current_period_end, stripe_current_period_start, stripe_cancel_at_period_end, abo_zustand FROM tenant WHERE id = $1`;
const PERIODE_ENDE = 1_900_000_000;
const PERIODE_START = 1_897_000_000;
const NEUER_START = 1_898_000_000;

function runnerFuer(db, vorQuery = () => {}) {
  const client = {
    query: async (text, params) => {
      await vorQuery(text);
      return db.query(text, params);
    },
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner) {
  const speicher = makePgStore(runner);
  await speicher.init();
  return speicher;
}

const gemeinsam = await testdatenbankAlsRolleOhneSuperuser();
await instanz(runnerFuer(gemeinsam));
let laufendeNummer = 0;

async function zweiInstanzen(vorQuery) {
  laufendeNummer += 1;
  const tenant = `t_abo_${laufendeNummer}`;
  await gemeinsam.query(
    `INSERT INTO tenant (id, status, owner_name, first_name) VALUES ($1, 'active', 'Mandant Test', 'Mandant')`,
    [tenant],
  );
  const a = await instanz(runnerFuer(gemeinsam));
  const b = await instanz(runnerFuer(gemeinsam, vorQuery));
  return { a, b, tenant };
}

const aboZeile = async (tenantId) => (await gemeinsam.query(ABO_ZEILE_SQL, [tenantId])).rows[0];

test("Kriterium 19: der Plan von A steht in der Zeile und im Leseweg von B und einer neuen Instanz", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await a.setTenantSubscription(tenant, { planSlug: "starter" });

  assert.equal((await aboZeile(tenant)).stripe_plan_slug, "starter");
  assert.equal((await b.tenantSubscription(tenant)).planSlug, "starter");
  const neu = await instanz(runnerFuer(gemeinsam));
  assert.equal((await neu.tenantSubscription(tenant)).planSlug, "starter");
});

test("Kriterium 19: Abo-Kennung, Periode und Kündigungsvermerk werden gezielt geschrieben", async () => {
  const { a, tenant } = await zweiInstanzen();

  await a.setTenantSubscription(tenant, {
    subscriptionId: "sub_A",
    currentPeriodEnd: PERIODE_ENDE,
    currentPeriodStart: PERIODE_START,
    cancelAtPeriodEnd: true,
  });

  const zeile = await aboZeile(tenant);
  assert.equal(zeile.stripe_subscription_id, "sub_A");
  assert.equal(Number(zeile.stripe_current_period_end), PERIODE_ENDE);
  assert.equal(Number(zeile.stripe_current_period_start), PERIODE_START);
  assert.equal(zeile.stripe_cancel_at_period_end, true);
});

test("Kriterium 19: die Rücknahme des Kündigungsvermerks auf false steht in der Zeile und im Leseweg von B", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  await a.setTenantSubscription(tenant, { cancelAtPeriodEnd: true });

  await a.setTenantSubscription(tenant, { cancelAtPeriodEnd: false });

  assert.equal((await aboZeile(tenant)).stripe_cancel_at_period_end, false);
  assert.equal((await b.tenantSubscription(tenant)).cancelAtPeriodEnd, false);
});

test("Kriterium 19: die Abo-Kennung auf null löscht sie in der Zeile und im Leseweg von B", async () => {
  const { a, b, tenant } = await zweiInstanzen();
  await a.setTenantSubscription(tenant, { subscriptionId: "sub_A" });

  await a.setTenantSubscription(tenant, { subscriptionId: null });

  assert.equal((await aboZeile(tenant)).stripe_subscription_id, null);
  assert.equal((await b.tenantSubscription(tenant)).subscriptionId, null);
});

test("Kriterium 19: verschiedene Felder von A und B stehen beide in der Zeile", async () => {
  const { a, b, tenant } = await zweiInstanzen();

  await a.setTenantSubscription(tenant, { planSlug: "business" });
  await b.setTenantSubscription(tenant, { currentPeriodStart: NEUER_START });

  const zeile = await aboZeile(tenant);
  assert.equal(zeile.stripe_plan_slug, "business");
  assert.equal(Number(zeile.stripe_current_period_start), NEUER_START);

  await a.setTenantSubscription(tenant, { subscriptionId: "sub_folge" });

  const danach = await aboZeile(tenant);
  assert.equal(danach.stripe_subscription_id, "sub_folge");
  assert.equal(Number(danach.stripe_current_period_start), NEUER_START, "eine Folgeänderung lässt den Beginn des Abrechnungszeitraums stehen");
});

test("Kriterium 19: Plan und Kopie des Kundenzustands in einem Aufruf stehen beide in der Zeile", async () => {
  const { a, tenant } = await zweiInstanzen();

  await a.setTenantSubscription(tenant, { planSlug: "starter", zustand: "aktiv" });

  const zeile = await aboZeile(tenant);
  assert.equal(zeile.stripe_plan_slug, "starter");
  assert.equal(zeile.abo_zustand, "aktiv");
});

test("Kriterium 19: ein leeres Setzen schreibt nichts und die Kopie bleibt unverändert", async (t) => {
  const { a, tenant } = await zweiInstanzen();
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  await a.setTenantSubscription(tenant, { planSlug: "starter" });

  await a.setTenantSubscription(tenant, {});

  assert.equal(fehlerausgabe.mock.calls.length, 0);
  assert.equal((await aboZeile(tenant)).stripe_plan_slug, "starter");
  assert.equal((await a.tenantSubscription(tenant)).planSlug, "starter");
});

test("Kriterium 19: scheitert das Schreiben, bekommt der Aufrufer den Fehler und die Spalte bleibt leer", async () => {
  const zustand = { kaputt: false };
  const { b, tenant } = await zweiInstanzen((text) => {
    if (zustand.kaputt && /^UPDATE tenant SET stripe_plan_slug = /.test(text)) throw new Error("Datenbank weg");
  });

  zustand.kaputt = true;
  await assert.rejects(b.setTenantSubscription(tenant, { planSlug: "starter" }), /Datenbank weg/);
  zustand.kaputt = false;

  assert.equal((await aboZeile(tenant)).stripe_plan_slug, null);
});

test("Kriterium 19: fehlt der Kunde in der Datenbank, bekommt der Aufrufer den Fehler", async () => {
  const { b, tenant } = await zweiInstanzen();
  await gemeinsam.query(`DELETE FROM tenant WHERE id = $1`, [tenant]);

  await assert.rejects(b.setTenantSubscription(tenant, { planSlug: "starter" }), /Mandant nicht in der Datenbank/);
});
