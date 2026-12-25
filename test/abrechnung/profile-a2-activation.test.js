import test from "node:test";
import assert from "node:assert/strict";
import { profileAuditDetail } from "../../src/billing/eingang.ts";
import { sanitizeProfile } from "../../src/begriffe/profil.ts";
import { KYC_OUTBOUND_MIN } from "../../src/begriffe/mandant.ts";
import { planProfileFor } from "../../src/begriffe/plans.ts";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";
import { abgleichMitAbos, stripeAbo } from "../helpers/abo-abgleich-mit-liste.js";
import { bezahltMitTarif } from "../helpers/stripe-meldung-an-route.js";

const KEIN_PREIS_IM_KATALOG = "price_unbekannt";
const PROFIL_FELDER = Object.keys(planProfileFor("starter")).length;
const HTTP_OK = 200;

async function speicherMitKunde(tenant, stripePlanSlug = null) {
  const { store } = await makePgTestStore();
  await legeMandantAn(store, tenant, { stripeCustomerId: `cus_${tenant}`, stripePlanSlug });
  return store;
}

function fakeAccounts() {
  const calls = { setStatus: [] };
  return {
    calls,
    setStatus: async (t, st) => calls.setStatus.push([t, st]),
  };
}

test("sanitizeProfile haelt maxCallsPerHour=null, droppt Nicht-Zahl", () => {
  assert.deepEqual(sanitizeProfile({ maxCallsPerHour: null }), { maxCallsPerHour: null });
  assert.deepEqual(sanitizeProfile({ maxCallsPerHour: 5 }), { maxCallsPerHour: 5 });
  assert.deepEqual(sanitizeProfile({ maxCallsPerHour: "viele" }), {});
});

test("profileAuditDetail mappt ok/skip/none auf das Audit-Fragment", () => {
  assert.equal(profileAuditDetail({ provisioned: true, keys: 6 }), "profile=ok:6");
  assert.equal(profileAuditDetail({ provisioned: false, reason: "no_plan" }), "profile=skip:no_plan");
  assert.equal(profileAuditDetail(undefined), "profile=none");
});

test("bezahlter Checkout provisioniert das Tier-Profil auf die tenantId (alle Felder des Tarifs)", async (t) => {
  const store = await speicherMitKunde("t_a", "starter");
  const acc = fakeAccounts();
  const auditZeilen = [];
  const antwort = await bezahltMitTarif(t, {
    store,
    accounts: acc,
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    audit: (aktion, _anfrage, detail) => auditZeilen.push([aktion, detail]),
    tenant: "t_a",
  });

  assert.equal(antwort.statusCode, HTTP_OK, "die bezahlte Meldung wird angenommen");

  const { profile } = await store.kunde("t_a");
  assert.deepEqual(profile, planProfileFor("starter"));
  assert.equal(profile.maxCallsPerHour, null);
  assert.deepEqual(
    auditZeilen.filter(([aktion]) => aktion === "stripe_webhook_activate").map(([, detail]) => detail.split(" ")[1]),
    [`profile=ok:${PROFIL_FELDER}`],
  );
  assert.deepEqual(acc.calls.setStatus, [["t_a", "active"]]);
  assert.equal(await store.kycReached("t_a", KYC_OUTBOUND_MIN), true);
});

test("vorbestehendes unrestricted=true + allowedNumbers -> nach Aktivierung false/[]", async (t) => {
  const store = await speicherMitKunde("t_a", "business");
  const vorher = { unrestricted: true, allowedNumbers: ["+491701234567"], maxCallsPerHour: 99 };
  await store.setProfile("t_a", vorher);
  assert.deepEqual((await store.kunde("t_a")).profile, vorher, "Vorbedingung: das alte Profil steht am Kunden");
  await bezahltMitTarif(t, {
    store,
    accounts: fakeAccounts(),
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    tarif: "business",
    tenant: "t_a",
  });
  const { profile } = await store.kunde("t_a");
  assert.equal(profile.unrestricted, false);
  assert.deepEqual(profile.allowedNumbers, []);
  assert.equal(profile.maxCallsPerHour, null);
});

test("Preis ohne Tarif im Katalog -> Abgleich weiss nicht: Meldung angenommen, keine Aktivierung, kein Profil", async (t) => {
  const store = await speicherMitKunde("t_a");
  const acc = fakeAccounts();
  const auditZeilen = [];
  const antwort = await bezahltMitTarif(t, {
    store,
    accounts: acc,
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    audit: (aktion) => auditZeilen.push(aktion),
    preis: KEIN_PREIS_IM_KATALOG,
    tenant: "t_a",
  });
  assert.equal(antwort.statusCode, HTTP_OK, "die Meldung wird angenommen, auch wenn der Preis keinen Tarif hat");
  assert.deepEqual(antwort.body, { received: true });
  assert.deepEqual(auditZeilen.filter((aktion) => aktion === "stripe_webhook_activate"), [], "ohne Tarif keine Freischaltung");
  assert.deepEqual(acc.calls.setStatus, []);
  assert.equal(await store.kycReached("t_a", KYC_OUTBOUND_MIN), false, "ohne Tarif laeuft die Aktivierung nicht (kein KYC)");
  assert.equal((await store.kunde("t_a")).profile, null, "ohne Tarif bekommt der Kunde kein Profil");
});

test("Webhook-ACTIVATE mit plan_slug provisioniert identisch (auf die tenantId)", async () => {
  const store = await speicherMitKunde("t_a");
  await abgleichMitAbos({ tenant: "t_a", store, abos: [stripeAbo({ id: "sub_1", tarif: "business" })], accounts: fakeAccounts() });
  assert.deepEqual((await store.kunde("t_a")).profile, planProfileFor("business"));
});
