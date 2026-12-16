import assert from "node:assert/strict";
import { test } from "node:test";

import request from "../gemeinsam/testserver-anfrage.mjs";
import { makePgTestStore } from "../pg-helpers.js";
import { speicherBereiche } from "../../src/store.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { STRINGS } from "../../apps/web/src/lib/i18n.js";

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
const BETREFF_DE = "Bestätigung deiner Buchung und deiner Zustimmung zum Leistungsbeginn";
const BETREFF_EN = "Confirmation of your booking and your consent to the start of service";
const SIE_FORM = /\b(Sie|Ihre|Ihren|Ihrer|Ihr)\b/u;

function mailText({ tarif, preis, version = VERSION }) {
  return [
    "Hallo,",
    "",
    "vielen Dank für deine Buchung. Hiermit bestätigen wir deinen Vertrag auf einem dauerhaften Datenträger.",
    "",
    `Tarif: ${tarif}`,
    `Preis: ${preis} pro Monat`,
    "",
    `Deine ausdrückliche Zustimmung zum Leistungsbeginn vor Ablauf der Widerrufsfrist, erteilt am 2026-12-01 10:07 UTC (Textfassung ${version}):`,
    "",
    `„${WORTLAUT}“`,
    "",
    "AGB und Widerrufsbelehrung: https://test.local/agb",
    "",
    "Viele Grüße",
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
    listCustomerSubscriptions: async (customerId) => (customerId === CUSTOMER ? [stripeAbo(plan)] : []),
    retrievePaymentMethodType: async () => "card",
  };
}

const PREIS_JE_TARIF = Object.freeze({ starter: CONFIG.stripeStarterPriceId, business: CONFIG.stripeBusinessPriceId });

function stripeAbo(plan) {
  return {
    id: ABO,
    object: "subscription",
    customer: CUSTOMER,
    status: "active",
    cancel_at_period_end: false,
    cancel_at: null,
    default_payment_method: { id: "pm_bestaetigung", object: "payment_method", type: "card" },
    items: {
      object: "list",
      data: [{ id: `si_${ABO}`, price: { id: PREIS_JE_TARIF[plan] }, current_period_start: 1890864000, current_period_end: 1893456000 }],
    },
  };
}

function fakeMailer(gesendet, ausfaelle) {
  let offen = ausfaelle;
  return {
    sendMail: async (m) => {
      if (offen > 0) {
        offen -= 1;
        throw Object.assign(new Error("smtp down"), { code: "ECONNRESET" });
      }
      gesendet.push(m);
    },
  };
}

async function vorbelegen(store, { beginn, marker }) {
  store.load().tenants.push({ id: TENANT, status: "active", idpSubject: SUB });
  store.setTenantStripe(TENANT, { customerId: CUSTOMER });
  const widerruf = speicherBereiche(store).widerruf;
  if (beginn) await store.widerrufBeginnErfassen(TENANT, { nowMs: ZUSTIMMUNG_MS, version: beginn.version });
  if (marker) await widerruf.bestaetigungMarkieren(TENANT, marker);
}

async function setup({ plan = "starter", beginn = { version: VERSION }, mailer = "ok", zweiteAdresse = false, marker = null, ausfaelle = 0 } = {}) {
  const { store, runner } = await makePgTestStore();
  await vorbelegen(store, { beginn, marker });
  const gesendet = [];
  const audits = [];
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
    mailer: mailer === "ok" ? fakeMailer(gesendet, ausfaelle) : null,
  });
  if (zweiteAdresse)
    await runner.withClient((c) =>
      c.query("INSERT INTO account (sub, email, tenant_id) VALUES ('sub-zwei', 'anders@kunde.de', $1)", [TENANT]),
    );
  app.runner = runner;
  return { ...app, store, gesendet, audits };
}

const markerVon = (s) => {
  const widerruf = speicherBereiche(s.store).widerruf;
  return widerruf.bestaetigtesAbo(TENANT);
};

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
      subject: BETREFF_DE,
      text: mailText({ tarif: "Starter", preis: "4,99 EUR" }),
    });
    const { text } = s.gesendet[0];
    assert.ok(!text.includes(ABO));
    assert.ok(!text.includes(CUSTOMER));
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

const zeilenVon = (text) => text.split("\n");

function englischeMail({ tarif, preis, version }) {
  return [
    "Hello,",
    "",
    "Thank you for your booking. We hereby confirm your contract on a durable medium.",
    "",
    `Plan: ${tarif}`,
    `Price: ${preis} per month`,
    "",
    `Your express consent to the start of service before the withdrawal period expires, given on 2026-12-01 10:07 UTC (text version ${version}):`,
    "",
    `“${STRINGS.en.widerrufBeginnLabel}”`,
    "",
    "Terms and cancellation policy: https://test.local/agb",
    "",
    "Kind regards",
    "Sundartha — provider of the phone assistant Hermes",
    "Provider information: https://test.local/impressum",
  ].join("\n");
}

test("Zustimmung auf Englisch: englischer Betreff, Preis, wörtliches englisches Zitat und Textfassung", async () => {
  const s = await setup({ beginn: { version: "widerruf-beginn-v1-en" } });
  try {
    await rueckkehr(s);
    assert.equal(s.gesendet.length, 1, "genau eine Mail nach der Rückkehr");
    const { subject, text } = s.gesendet[0];
    assert.equal(subject, BETREFF_EN, "englischer Betreff bei englischer Zustimmung");
    assert.ok(text.includes("4.99 EUR per month"), "Preis im englischen Format");
    assert.ok(
      zeilenVon(text).includes(`“${STRINGS.en.widerrufBeginnLabel}”`),
      "eine Zeile mit dem englischen Zustimmungstext der Seite in “ und ”",
    );
    assert.ok(text.includes("(text version widerruf-beginn-v1-en)"), "englische Textfassung genannt");
    for (const wort of ["Tarif", "Preis", "Zustimmung"]) assert.ok(!text.includes(wort), `kein deutsches Wort: ${wort}`);
    assert.deepEqual(
      s.gesendet[0],
      {
        to: EMAIL,
        subject: BETREFF_EN,
        text: englischeMail({ tarif: "Starter", preis: "4.99 EUR", version: "widerruf-beginn-v1-en" }),
      },
      "die ganze englische Mail mit Leerzeilen und dem Link auf AGB und Widerrufsbelehrung",
    );
  } finally {
    await s.close();
  }
});

test("Zustimmung auf Deutsch: Betreff per du, deutscher Preis, wörtliches deutsches Zitat und Textfassung", async () => {
  const s = await setup({ beginn: { version: "widerruf-beginn-v1-de" } });
  try {
    await rueckkehr(s);
    assert.equal(s.gesendet.length, 1, "genau eine Mail nach der Rückkehr");
    const { subject, text } = s.gesendet[0];
    assert.equal(subject, BETREFF_DE, "deutscher Betreff per du");
    assert.ok(text.includes("4,99 EUR pro Monat"), "Preis im deutschen Format");
    assert.ok(
      zeilenVon(text).includes(`„${STRINGS.de.widerrufBeginnLabel}“`),
      "eine Zeile mit dem deutschen Zustimmungstext der Seite in „ und “",
    );
    assert.ok(text.includes("(Textfassung widerruf-beginn-v1-de)"), "deutsche Textfassung genannt");
    assert.doesNotMatch(`${subject}\n${text}`, SIE_FORM, "die deutsche Mail duzt");
  } finally {
    await s.close();
  }
});

test("alte Zustimmung ohne Sprache: deutsche Mail per du mit dem Zustimmungstext der deutschen Seite", async () => {
  const s = await setup();
  try {
    await rueckkehr(s);
    const { subject, text } = s.gesendet[0];
    assert.equal(subject, BETREFF_DE, "alte Fassung bekommt den deutschen Betreff per du");
    assert.ok(zeilenVon(text).includes(`„${STRINGS.de.widerrufBeginnLabel}“`), "deutscher Wortlaut der Seite");
    assert.ok(text.includes("(Textfassung widerruf-beginn-v1)"), "alte Textfassung genannt");
    assert.doesNotMatch(`${subject}\n${text}`, SIE_FORM, "die deutsche Mail duzt");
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
    assert.equal(await markerVon(s), ABO);
  } finally {
    await s.close();
  }
});

test("Versandfehler: Buchung gilt, kein Marker, die naechste Rueckkehr holt die Mail nach", async () => {
  const s = await setup({ ausfaelle: 1 });
  try {
    const erste = await rueckkehr(s);
    assert.equal(erste.location, "/app?sub=ok");
    assert.equal(s.gesendet.length, 0);
    assert.equal(await markerVon(s), null);
    assert.deepEqual(s.audits, [
      { tenantId: TENANT, action: "abo_bestaetigung_mail_send_failed", detail: "reason=provider_error" },
    ]);
    await rueckkehr(s);
    assert.equal(s.gesendet.length, 1);
    assert.equal(s.gesendet[0].text, mailText({ tarif: "Starter", preis: "4,99 EUR" }));
    assert.equal(await markerVon(s), ABO);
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
    assert.equal(await markerVon(s), null);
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
    assert.equal(await markerVon(s), null);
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
    assert.equal(await markerVon(s), null);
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
  const { tenants } = s.store.load();
  const mandant = tenants.find((t) => t.id === TENANT);
  mandant.widerrufBeginnAt = "kaputt";
  try {
    const res = await rueckkehr(s);
    assert.equal(res.location, "/app?sub=ok");
    assert.equal(s.gesendet.length, 0);
  } finally {
    await s.close();
  }
});

test("falscher Tarif in der Rueckkehr: es gilt der Tarif von Stripe, die Mail nennt ihn", async () => {
  const s = await setup();
  try {
    const res = await rueckkehr(s, "business");
    assert.equal(res.location, "/app?sub=ok", "das Abo bei Stripe ist aktiv, der Parameter plan zaehlt nicht");
    assert.equal(s.gesendet.length, 1);
    assert.equal(s.gesendet[0].text, mailText({ tarif: "Starter", preis: "4,99 EUR" }));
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

test("Marker eines anderen Abos haelt die Mail fuer das neue Abo nicht auf, der des selben schon", async () => {
  const anderes = await setup({ marker: "sub_alt" });
  const gleiches = await setup({ marker: ABO });
  try {
    await rueckkehr(anderes);
    await rueckkehr(gleiches);
    assert.equal(anderes.gesendet.length, 1);
    assert.equal(gleiches.gesendet.length, 0);
  } finally {
    await anderes.close();
    await gleiches.close();
  }
});

const WARNZEILE = "[abo-bestaetigung-mail] Bestaetigung nicht abgeschlossen tenant=t_sub-bestaetigung: ";

function warnungenSammeln(t) {
  const zeilen = [];
  t.mock.method(console, "warn", (zeile) => zeilen.push(String(zeile)));
  return () => zeilen.filter((zeile) => zeile.startsWith("[abo-bestaetigung-mail]"));
}

const markerSperren = (s) =>
  s.runner.withClient((c) =>
    c.query("ALTER TABLE tenant ADD CONSTRAINT marker_gesperrt CHECK (widerruf_bestaetigt_abo IS NULL)"),
  );

function auditAusfall() {
  throw Object.assign(new Error(`Audit nicht schreibbar fuer ${EMAIL}`), { code: "ECONNREFUSED" });
}

test("Marker scheitert nach dem Versand: eine Mail, Versand steht im Audit, Weiterleitung bleibt", async (t) => {
  warnungenSammeln(t);
  const s = await setup();
  try {
    await markerSperren(s);
    const res = await rueckkehr(s);
    assert.equal(res.location, "/app?sub=ok");
    assert.equal(s.gesendet.length, 1);
    assert.deepEqual(s.audits, [{ tenantId: TENANT, action: "abo_bestaetigung_mail_sent", detail: null }]);
  } finally {
    await s.close();
  }
});

test("Marker scheitert: eine Warnung mit Mandant und Fehlercode, ohne Meldungstext und Adresse", async (t) => {
  const warnungen = warnungenSammeln(t);
  const s = await setup();
  try {
    await markerSperren(s);
    await rueckkehr(s);
    assert.deepEqual(warnungen(), [`${WARNZEILE}Error`]);
  } finally {
    await s.close();
  }
});

test("unlesbarer Zeitpunkt der Zustimmung: eine Warnung mit Mandant und RangeError", async (t) => {
  const warnungen = warnungenSammeln(t);
  const s = await setup();
  const { tenants } = s.store.load();
  tenants.find((eintrag) => eintrag.id === TENANT).widerrufBeginnAt = "kaputt";
  try {
    const res = await rueckkehr(s);
    assert.equal(res.location, "/app?sub=ok");
    assert.equal(s.gesendet.length, 0);
    assert.deepEqual(warnungen(), [`${WARNZEILE}RangeError`]);
  } finally {
    await s.close();
  }
});

test("Versand-Audit scheitert: eine Warnung mit Mandant und Fehlercode, ohne Meldungstext und Adresse", async (t) => {
  const warnungen = warnungenSammeln(t);
  const s = await setup();
  try {
    s.audits.push = auditAusfall;
    const res = await rueckkehr(s);
    assert.equal(res.location, "/app?sub=ok");
    assert.deepEqual(warnungen(), [`${WARNZEILE}ECONNREFUSED`]);
  } finally {
    await s.close();
  }
});

test("Versand-Audit scheitert: der Marker steht trotzdem, die naechste Rueckkehr schickt keine zweite Mail", async (t) => {
  warnungenSammeln(t);
  const s = await setup();
  try {
    s.audits.push = auditAusfall;
    await rueckkehr(s);
    assert.equal(await markerVon(s), ABO);
    await rueckkehr(s);
    assert.equal(s.gesendet.length, 1);
  } finally {
    await s.close();
  }
});
