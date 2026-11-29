import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore } from "../pg-helpers.js";

const MANDANT_SCHREIBEN = /^\s*INSERT INTO tenant\b/;
const UMGEBUNG_FEHLER = "[pg] Flush fehlgeschlagen:";
const ZEITPUNKT = "2026-11-29T08:00:00.000Z";
const PERIODE_ENDE = 1_900_000_000;
const PERIODE_START = 1_897_000_000;

const VOLLER_MANDANT = {
  status: "active",
  ownerName: "Eva Muster",
  firstName: "Eva",
  idpSubject: "sub_anlegen_voll",
  kycLevel: "card",
  stripeCustomerId: "cus_anlegen",
  stripePaymentMethodId: "pm_anlegen",
  stripePaymentMethodType: "card",
  stripeSubscriptionId: "sub_anlegen",
  stripePlanSlug: "starter",
  stripeCurrentPeriodEnd: PERIODE_ENDE,
  stripeCurrentPeriodStart: PERIODE_START,
  stripeNumberSetupFeeExempt: true,
  country: "DE",
  defaultLanguage: "de",
  timezone: "Europe/Berlin",
  privateNumber: "+4915112345678",
  numberProvisionSkipReason: "grund_anlegen",
  numberProvisionSkipAt: ZEITPUNKT,
  suspendedAt: ZEITPUNKT,
  stripeActivationPending: true,
  billingHold: "paused",
  billingHoldDueAt: ZEITPUNKT,
  stripePeriodCreditRevoked: true,
  stripeCancelAtPeriodEnd: true,
  numberReleasePending: true,
  workosDeletePending: true,
  cancellationMailPending: true,
  cancellationMailReceivedAt: ZEITPUNKT,
  newsletterConsent: true,
  newsletterConsentAt: ZEITPUNKT,
  newsletterRecipients: ["a@example.com", "b@example.com"],
  newsletterConfirmMailLog: [{ to: "a@example.com", at: ZEITPUNKT }],
};

const SPALTE_JE_FELD = {
  status: "status",
  ownerName: "owner_name",
  firstName: "first_name",
  idpSubject: "idp_subject",
  kycLevel: "kyc_level",
  stripeCustomerId: "stripe_customer_id",
  stripePaymentMethodId: "stripe_payment_method_id",
  stripePaymentMethodType: "stripe_payment_method_type",
  stripeSubscriptionId: "stripe_subscription_id",
  stripePlanSlug: "stripe_plan_slug",
  stripeCurrentPeriodEnd: "stripe_current_period_end",
  stripeCurrentPeriodStart: "stripe_current_period_start",
  stripeNumberSetupFeeExempt: "stripe_number_setup_fee_exempt",
  country: "country",
  defaultLanguage: "default_language",
  timezone: "timezone",
  privateNumber: "private_number",
  numberProvisionSkipReason: "number_provision_skip_reason",
  numberProvisionSkipAt: "number_provision_skip_at",
  suspendedAt: "suspended_at",
  stripeActivationPending: "stripe_activation_pending",
  billingHold: "stripe_billing_hold",
  billingHoldDueAt: "stripe_billing_hold_due_at",
  stripePeriodCreditRevoked: "stripe_period_credit_revoked",
  stripeCancelAtPeriodEnd: "stripe_cancel_at_period_end",
  numberReleasePending: "number_release_pending",
  workosDeletePending: "workos_delete_pending",
  cancellationMailPending: "cancellation_mail_pending",
  cancellationMailReceivedAt: "cancellation_mail_received_at",
  newsletterConsent: "newsletter_consent",
  newsletterConsentAt: "newsletter_consent_at",
  newsletterRecipients: "newsletter_recipients",
  newsletterConfirmMailLog: "newsletter_confirm_mail_log",
};

let laufendeNummer = 0;
const neueKennung = (name) => `t_anlegen_${name}_${++laufendeNummer}`;

function aufzeichnenderRunner(runner, { scheitereBeimAnlegen = 0 } = {}) {
  const mitschnitt = [];
  let verbleibend = scheitereBeimAnlegen;
  const client = {
    query: async (text, params) => {
      if (MANDANT_SCHREIBEN.test(text) && params[0] !== BOOTSTRAP_TENANT_ID) {
        mitschnitt.push(params[0]);
        if (verbleibend > 0) {
          verbleibend -= 1;
          throw new Error("Anlegen abgelehnt");
        }
      }
      return runner.withClient((echt) => echt.query(text, params));
    },
    exec: (sql) => runner.withClient((echt) => echt.exec(sql)),
  };
  return { mitschnitt, runner: { withClient: (fn) => fn(client) } };
}

async function instanzMit(runner, optionen) {
  const aufzeichnung = aufzeichnenderRunner(runner, optionen);
  const store = makePgStore(aufzeichnung.runner);
  await store.init();
  return { store, mitschnitt: aufzeichnung.mitschnitt };
}

async function mandantZeile(db, id) {
  return (await db.query("SELECT * FROM tenant WHERE id = $1", [id])).rows[0];
}

test("Mandant anlegen: ein neuer Mandant landet mit jedem Feld in der Datenbank", async () => {
  const { db, runner } = await makePgTestStore();
  const { store } = await instanzMit(runner);
  const id = neueKennung("voll");
  store.load().tenants.push({ id, ...VOLLER_MANDANT });

  await store.save();

  const zeile = await mandantZeile(db, id);
  for (const [feld, spalte] of Object.entries(SPALTE_JE_FELD)) {
    const erwartet = VOLLER_MANDANT[feld];
    const ist = zeile[spalte];
    assert.deepEqual(
      typeof erwartet === "number" ? Number(ist) : ist instanceof Date ? ist.toISOString() : ist,
      erwartet,
      `Spalte ${spalte}`,
    );
  }
});

test("Mandant anlegen: ein Mandant ohne weitere Felder bekommt Status active und sonst NULL", async () => {
  const { db, runner } = await makePgTestStore();
  const { store } = await instanzMit(runner);
  const id = neueKennung("leer");
  store.load().tenants.push({ id, status: "active" });

  await store.save();

  const zeile = await mandantZeile(db, id);
  assert.equal(zeile.status, "active");
  assert.equal(zeile.owner_name, null);
  assert.equal(zeile.newsletter_recipients, null);
  assert.equal(zeile.newsletter_confirm_mail_log, null);
});

test("Mandant anlegen: ein neuer Mandant wird genau einmal geschrieben, auch bei weiterem Speichern", async () => {
  const { runner } = await makePgTestStore();
  const { store, mitschnitt } = await instanzMit(runner);
  const id = neueKennung("einmal");
  store.load().tenants.push({ id, status: "active" });

  await store.save();
  await store.save();

  assert.deepEqual(mitschnitt.filter((kennung) => kennung === id), [id]);
});

test("Mandant anlegen: eine Instanz schreibt beim Speichern keinen Mandanten, den die Datenbank schon hat", async () => {
  const { db, runner } = await makePgTestStore();
  const id = neueKennung("bekannt");
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [id]);
  const { store, mitschnitt } = await instanzMit(runner);

  await store.save();

  assert.deepEqual(mitschnitt, []);
});

test("Mandant anlegen: ein Mandant, den eine andere Instanz angelegt hat, wird nach ensureTenant nicht noch einmal geschrieben", async () => {
  const { runner } = await makePgTestStore();
  const a = await instanzMit(runner);
  const b = await instanzMit(runner);
  const id = neueKennung("nachgeladen");
  const { tenants } = a.store.load();
  tenants.push({ id, status: "active" });
  await a.store.save();

  assert.equal(await b.store.ensureTenant(id), true);
  await b.store.save();

  assert.deepEqual(b.mitschnitt, []);
});

test("Mandant anlegen: eine Instanz legt einen geloeschten Mandanten, den sie kannte, nicht wieder an", async () => {
  const { db, runner } = await makePgTestStore();
  const id = neueKennung("geloescht");
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [id]);
  const { store } = await instanzMit(runner);
  await db.query("DELETE FROM tenant WHERE id = $1", [id]);

  await store.save().catch(() => {});

  assert.equal(await mandantZeile(db, id), undefined);
});

test("Mandant anlegen: scheitert das Anlegen, bleibt der Mandant ungeschrieben und das naechste Speichern versucht es erneut", async (t) => {
  const { db, runner } = await makePgTestStore();
  const fehlerausgabe = t.mock.method(console, "error", () => {});
  const { store, mitschnitt } = await instanzMit(runner, { scheitereBeimAnlegen: 1 });
  const id = neueKennung("fehler");
  store.load().tenants.push({ id, status: "active" });

  await store.save();
  assert.equal(await mandantZeile(db, id), undefined);
  assert.ok(fehlerausgabe.mock.calls.some((aufruf) => aufruf.arguments[0] === UMGEBUNG_FEHLER));
  await store.save();

  assert.equal((await mandantZeile(db, id)).status, "active");
  assert.deepEqual(mitschnitt, [id, id]);
});

test("Mandant anlegen: nach erneutem init gilt nur, was die Datenbank dann kennt", async () => {
  const { db, runner } = await makePgTestStore();
  const id = neueKennung("neustart");
  await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [id]);
  const { store } = await instanzMit(runner);
  await db.query("DELETE FROM tenant WHERE id = $1", [id]);
  await store.init();
  store.load().tenants.push({ id, status: "active" });

  await store.save();

  assert.equal((await mandantZeile(db, id)).status, "active");
});

test("Mandant anlegen: ein Feld mit dem Wert null wird als NULL gespeichert, nicht als Text oder JSON-null", async () => {
  const { db, runner } = await makePgTestStore();
  const { store } = await instanzMit(runner);
  const id = neueKennung("null");
  store.load().tenants.push({ id, status: "active", ownerName: null, newsletterRecipients: null });

  await store.save();

  const zeile = await db.query(
    "SELECT owner_name IS NULL AS name_leer, newsletter_recipients IS NULL AS liste_leer FROM tenant WHERE id = $1",
    [id],
  );
  assert.deepEqual(zeile.rows[0], { name_leer: true, liste_leer: true });
});

function parameterDesAnlegens(runner) {
  const parameter = [];
  const client = {
    query: async (text, params) => {
      if (MANDANT_SCHREIBEN.test(text) && params[0] !== BOOTSTRAP_TENANT_ID) parameter.push({ text, params });
      return runner.withClient((echt) => echt.query(text, params));
    },
    exec: (sql) => runner.withClient((echt) => echt.exec(sql)),
  };
  return { parameter, runner: { withClient: (fn) => fn(client) } };
}

test("Mandant anlegen: Liste und Objektliste gehen als JSON-Text an die Datenbank, ohne diese Felder bleibt NULL", async () => {
  const { runner } = await makePgTestStore();
  const aufzeichnung = parameterDesAnlegens(runner);
  const store = makePgStore(aufzeichnung.runner);
  await store.init();
  const mitFeldern = neueKennung("json");
  const ohneFelder = neueKennung("ohnejson");
  store.load().tenants.push({ id: mitFeldern, ...VOLLER_MANDANT }, { id: ohneFelder, status: "active" });

  await store.save();

  const einfuegungen = aufzeichnung.parameter;
  const kopf = /\(([^)]*)\)\s*VALUES/.exec(einfuegungen[0].text)[1];
  const spalten = kopf.split(",").map((s) => s.trim());
  const wert = (kennung, spalte) => {
    const { params } = einfuegungen.find((eintrag) => eintrag.params[0] === kennung);
    return params[spalten.indexOf(spalte)];
  };
  const erwartet = (feld) => JSON.stringify(VOLLER_MANDANT[feld]);
  assert.equal(wert(mitFeldern, "newsletter_recipients"), erwartet("newsletterRecipients"));
  assert.equal(wert(mitFeldern, "newsletter_confirm_mail_log"), erwartet("newsletterConfirmMailLog"));
  assert.equal(wert(ohneFelder, "newsletter_recipients"), null);
  assert.equal(wert(ohneFelder, "newsletter_confirm_mail_log"), null);
});
