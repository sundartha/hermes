import assert from "node:assert/strict";
import { test } from "node:test";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { makePgTestStore } from "../pg-helpers.js";
import { speicherBereiche } from "../../src/store.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { sendeAboBestaetigung } from "../../src/billing/abo-bestaetigung-mail.ts";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const SUB = "sub-bestaetigung";
const TENANT = "t_sub-bestaetigung";
const CUSTOMER = "cus_bestaetigung";
const SESSION = "cs_bestaetigung";
const ABO = "sub_bestaetigung_1";
const EMAIL = "bestaetigung@kunde.de";
const VERSION = "widerruf-beginn-v1";
const ZUSTIMMUNG_MS = Date.parse("2026-12-01T10:07:42.000Z");
const CONFIG = {
  paymentEnabled: true,
  publicUrl: "https://test.local",
  stripeStarterPriceId: "price_starter",
  stripeBusinessPriceId: "price_business",
  stripeCustomerRetryDelayMs: 0,
};
const WORTLAUT =
  "Ich verlange ausdrücklich, dass Sundartha vor Ablauf der Widerrufsfrist mit der Leistung beginnt. " +
  "Mir ist bekannt, dass ich bei Widerruf einen anteiligen Wertersatz für die bis dahin erbrachte Leistung zahle " +
  "und mein Widerrufsrecht bei vollständiger Erfüllung erlischt.";

function mailText({ tarif, preis }) {
  return [
    "Hallo,",
    "",
    "vielen Dank für Ihre Buchung. Hiermit bestätigen wir Ihren Vertrag auf einem dauerhaften Datenträger.",
    "",
    `Tarif: ${tarif}`,
    `Preis: ${preis} pro Monat`,
    "",
    "Ihre ausdrückliche Zustimmung zum Leistungsbeginn vor Ablauf der Widerrufsfrist, erteilt am 2026-12-01 10:07 UTC (Textfassung widerruf-beginn-v1):",
    "",
    `„${WORTLAUT}“`,
    "",
    "AGB und Widerrufsbelehrung: https://test.local/agb",
    "",
    "Mit freundlichen Grüßen",
    "Sundartha — Anbieter des Telefon-Assistenten Hermes",
    "Anbieterangaben: https://test.local/impressum",
  ].join("\n");
}

function fakeBilling(plan) {
  return {
    getSubscriptionCheckoutResult: async () => ({
      customerId: CUSTOMER,
      paymentMethodId: "pm_bestaetigung",
      subscriptionId: ABO,
      currentPeriodStart: 1890864000,
      currentPeriodEnd: 1893456000,
      planSlug: plan,
    }),
  };
}

async function setup({ plan = "starter", beginn = { version: VERSION }, mailer = "ok", zweiteAdresse = false } = {}) {
  const { store, runner } = await makePgTestStore();
  store.load().tenants.push({ id: TENANT, status: "active", idpSubject: SUB });
  store.setTenantStripe(TENANT, { customerId: CUSTOMER });
  if (beginn) await store.widerrufBeginnErfassen(TENANT, { nowMs: ZUSTIMMUNG_MS, version: beginn.version });
  const gesendet = [];
  const audits = [];
  const fehler = { n: 0 };
  const mail =
    mailer === "ok"
      ? {
          sendMail: async (m) => {
            if (fehler.n > 0) {
              fehler.n -= 1;
              throw Object.assign(new Error("smtp down"), { code: "ECONNRESET" });
            }
            gesendet.push(m);
          },
        }
      : null;
  const app = await starteSelfServiceApp({
    store,
    runner,
    secret: WEB_SITZUNGS_GEHEIMNIS,
    sub: SUB,
    tenantId: TENANT,
    email: EMAIL,
    audit: () => {},
    config: withConfigNamespaces(CONFIG),
    billing: fakeBilling(plan),
    provision: async () => ({ ok: true, wert: { reason: "queued" } }),
    auditStore: { record: async (e) => audits.push(e) },
    mailer: mail,
  });
  if (zweiteAdresse)
    await runner.withClient((c) =>
      c.query("INSERT INTO account (sub, email, tenant_id) VALUES ('sub-zwei', 'anders@kunde.de', $1)", [TENANT]),
    );
  return { ...app, store, gesendet, audits, fehler };
}

const rueckkehr = (s, plan = "starter") =>
  request("GET", `${s.base}/api/self-service/billing/return?session_id=${SESSION}&plan=${plan}`, { cookie: s.cookie });

test("Rueckkehr nach der Buchung: eine Bestaetigungs-Mail mit Tarif, Preis, Wortlaut mit Zeitpunkt und Link", async () => {
  const s = await setup();
  try {
    const res = await rueckkehr(s);
    assert.equal(res.location, "/app?sub=ok");
    assert.equal(s.gesendet.length, 1);
    assert.deepEqual(s.gesendet[0], {
      to: EMAIL,
      subject: "Bestätigung Ihrer Buchung und Ihrer Zustimmung zum Leistungsbeginn",
      text: mailText({ tarif: "Starter", preis: "4,99 EUR" }),
    });
    assert.ok(!s.gesendet[0].text.includes(ABO));
    assert.ok(!s.gesendet[0].text.includes(CUSTOMER));
    assert.deepEqual(s.audits, [{ tenantId: TENANT, action: "abo_bestaetigung_mail_sent", detail: null }]);
  } finally {
    await s.close();
  }
});

test("Tarif Pro: Name und Preis stehen in der Mail", async () => {
  const s = await setup({ plan: "business" });
  try {
    await rueckkehr(s, "business");
    assert.equal(s.gesendet[0].text, mailText({ tarif: "Pro", preis: "9,99 EUR" }));
  } finally {
    await s.close();
  }
});

test("zweite Rueckkehr zum selben Abo: keine zweite Mail, Marker steht am Mandanten", async () => {
  const s = await setup();
  try {
    await rueckkehr(s);
    const zweite = await rueckkehr(s);
    assert.equal(zweite.status, 302);
    assert.equal(s.gesendet.length, 1);
    assert.equal(await speicherBereiche(s.store).widerruf.bestaetigtesAbo(TENANT), ABO);
  } finally {
    await s.close();
  }
});

test("Versandfehler: Buchung gilt, kein Marker, die naechste Rueckkehr holt die Mail nach", async () => {
  const s = await setup();
  s.fehler.n = 1;
  try {
    const erste = await rueckkehr(s);
    assert.equal(erste.location, "/app?sub=ok");
    assert.equal(s.gesendet.length, 0);
    assert.equal(await speicherBereiche(s.store).widerruf.bestaetigtesAbo(TENANT), null);
    assert.deepEqual(s.audits, [
      { tenantId: TENANT, action: "abo_bestaetigung_mail_send_failed", detail: "reason=provider_error" },
    ]);
    await rueckkehr(s);
    assert.equal(s.gesendet.length, 1);
    assert.equal(s.gesendet[0].text, mailText({ tarif: "Starter", preis: "4,99 EUR" }));
    assert.equal(await speicherBereiche(s.store).widerruf.bestaetigtesAbo(TENANT), ABO);
  } finally {
    await s.close();
  }
});

test("ohne gespeicherte Zustimmung keine Mail und kein Eintrag", async () => {
  const s = await setup({ beginn: null });
  try {
    await rueckkehr(s);
    assert.equal(s.gesendet.length, 0);
    assert.deepEqual(s.audits, []);
    assert.equal(await speicherBereiche(s.store).widerruf.bestaetigtesAbo(TENANT), null);
  } finally {
    await s.close();
  }
});

test("ohne Mail-Versand eingerichtet: Buchung gilt, Auslassung steht im Audit, kein Marker", async () => {
  const s = await setup({ mailer: null });
  try {
    const res = await rueckkehr(s);
    assert.equal(res.location, "/app?sub=ok");
    assert.deepEqual(s.audits, [
      { tenantId: TENANT, action: "abo_bestaetigung_mail_send_skipped", detail: "reason=smtp_not_configured" },
    ]);
    assert.equal(await speicherBereiche(s.store).widerruf.bestaetigtesAbo(TENANT), null);
  } finally {
    await s.close();
  }
});

test("Konto ohne eindeutige Adresse: keine Mail, Auslassung steht im Audit, kein Marker", async () => {
  const s = await setup({ zweiteAdresse: true });
  try {
    await rueckkehr(s);
    assert.equal(s.gesendet.length, 0);
    assert.deepEqual(s.audits, [
      { tenantId: TENANT, action: "abo_bestaetigung_mail_send_skipped", detail: "reason=no_address" },
    ]);
    assert.equal(await speicherBereiche(s.store).widerruf.bestaetigtesAbo(TENANT), null);
  } finally {
    await s.close();
  }
});

test("unbekannte Textfassung: keine Mail, Auslassung steht im Audit", async () => {
  const s = await setup({ beginn: { version: "widerruf-beginn-v0" } });
  try {
    await rueckkehr(s);
    assert.equal(s.gesendet.length, 0);
    assert.deepEqual(s.audits, [
      { tenantId: TENANT, action: "abo_bestaetigung_mail_send_skipped", detail: "reason=unknown_text_version" },
    ]);
  } finally {
    await s.close();
  }
});

test("unlesbarer Zeitpunkt der Zustimmung: Buchung gilt trotzdem, keine Mail", async () => {
  const s = await setup();
  s.store.load().tenants.find((t) => t.id === TENANT).widerrufBeginnAt = "kaputt";
  try {
    const res = await rueckkehr(s);
    assert.equal(res.location, "/app?sub=ok");
    assert.equal(s.gesendet.length, 0);
  } finally {
    await s.close();
  }
});

test("falscher Tarif in der Rueckkehr: 403, keine Mail", async () => {
  const s = await setup();
  try {
    const res = await rueckkehr(s, "business");
    assert.equal(res.status, 403);
    assert.equal(s.gesendet.length, 0);
  } finally {
    await s.close();
  }
});

test("Rueckkehr ohne Tarif (Karten-Session): keine Mail", async () => {
  const s = await setup();
  try {
    await request("GET", `${s.base}/api/self-service/billing/return?session_id=${SESSION}`, { cookie: s.cookie });
    assert.equal(s.gesendet.length, 0);
  } finally {
    await s.close();
  }
});

async function direkt({ planSlug, subscriptionId = ABO, marker = null }) {
  const s = await setup();
  const bereiche = speicherBereiche(s.store);
  s.store.setTenantSubscription(TENANT, { subscriptionId, planSlug, currentPeriodEnd: 1893456000 });
  if (marker) await bereiche.widerruf.bestaetigungMarkieren(TENANT, marker);
  const gesendet = [];
  try {
    await sendeAboBestaetigung({
      store: s.store,
      mailer: { sendMail: async (m) => gesendet.push(m) },
      accounts: s.accounts,
      config: { server: { publicUrl: "https://test.local" } },
      auditStore: { record: async () => {} },
      tenantId: TENANT,
    });
  } finally {
    await s.close();
  }
  return gesendet;
}

test("Abo ohne Kennung oder ohne Tarif: keine Mail", async () => {
  assert.equal((await direkt({ planSlug: "starter", subscriptionId: null })).length, 0);
  assert.equal((await direkt({ planSlug: null })).length, 0);
});

test("Marker eines anderen Abos haelt die Mail fuer das neue Abo nicht auf, der des selben schon", async () => {
  assert.equal((await direkt({ planSlug: "starter", marker: "sub_alt" })).length, 1);
  assert.equal((await direkt({ planSlug: "starter", marker: ABO })).length, 0);
});
