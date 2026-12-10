import assert from "node:assert/strict";
import crypto from "node:crypto";
import { mock, test } from "node:test";

import { makeStripeWebhookRoute } from "../../src/routes/stripe-webhook.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";

const MS_PER_SECOND = 1000;
const JETZT = new Date("2026-09-15T08:00:00.000Z");
const ROUTE_SECRET = STRIPE_ROUTEN_GEHEIMNIS;
const ALARM_SMS_TO = "+491711234567";
const BOOTSTRAP_SENDER = {
  tenantId: "owner",
  status: "active",
  provider: "telnyx",
  e164: "+491700000000",
};

function signHeader(body, secret, ts) {
  const mac = crypto.createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
  return `t=${ts},v1=${mac}`;
}

function fakeRes() {
  const res = { statusCode: null, body: null };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    return res;
  };
  return res;
}

function makeAuditSpy() {
  const calls = [];
  const audit = (...args) => calls.push(args);
  return { audit, calls };
}

function fakeMessaging() {
  const calls = [];
  return { calls, messaging: () => ({ sendSms: async (args) => { calls.push(args); } }) };
}

function webhookRoute({ secret, audit, store, platformAlertSmsTo, betterstackAlertUrl, messaging }) {
  return makeStripeWebhookRoute({
    config: withConfigNamespaces({ paymentEnabled: true, stripeWebhookSecret: secret, platformAlertSmsTo, betterstackAlertUrl }),
    store,
    audit,
    accounts: {},
    sessions: {},
    billing: {},
    provision: async () => {},
    messaging,
  });
}

async function postSignedBody(handler, body, signingSecret) {
  const zeit = JETZT.getTime() / MS_PER_SECOND;
  const req = { rawBody: Buffer.from(body), headers: { "stripe-signature": signHeader(body, signingSecret, zeit) } };
  const res = fakeRes();
  mock.timers.enable({ apis: ["Date"], now: JETZT });
  try {
    await handler(req, res);
  } finally {
    mock.timers.reset();
  }
  return res;
}

const VERWORFEN_MELDUNG = "verworfenes Zahlungsereignis nennt Art und Ereignis-ID nicht";
const VERWORFEN_GEIST_TENANT = "t_verworfen_geist";
const BEKANNTER_KUNDE = "cus_verworfen_bekannt";

const BOOTSTRAP_SENDER_NUMMER_ID = "num_bootstrap_sender";
const { speicher, db } = await oeffneFassadeAufPglite();
speicher.load().numbers.push({ ...BOOTSTRAP_SENDER, id: BOOTSTRAP_SENDER_NUMMER_ID });
speicher.save();
await speicher.drainFlushes();
const { rows: gesaeteNummern } = await db.query("SELECT 1 FROM number WHERE e164 = $1 AND tenant_id = $2", [
  BOOTSTRAP_SENDER.e164,
  BOOTSTRAP_SENDER.tenantId,
]);
if (gesaeteNummern.length !== 1) {
  throw new Error("Vorbedingung: der Speicher schreibt die Absendernummer nicht in die Datenbank");
}

const EREIGNIS_REGISTER = "stripe_ereignis_register";
const REGISTER_AKTION_ZAHLUNGSEREIGNIS = "money_event";

async function datenbankInhalt() {
  const { rows: tabellen } = await db.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name",
  );
  const inhalt = {};
  for (const { table_name: tabelle } of tabellen) {
    const { rows } = await db.query(`SELECT t::text AS zeile, to_jsonb(t) AS felder FROM "${tabelle.replaceAll('"', '""')}" t`);
    inhalt[tabelle] = rows.sort((a, b) => a.zeile.localeCompare(b.zeile));
  }
  return inhalt;
}

async function speicherStand() {
  return { imSpeicher: JSON.stringify(speicher.load()), datenbank: await datenbankInhalt() };
}

function zeilenTexte(zeilen) {
  return zeilen.map(({ zeile }) => zeile);
}

function assertEreignisRegisterNurFreigegebeneSperre(vorher, nachher, meldung) {
  const nachherTexte = zeilenTexte(nachher);
  for (const zeile of zeilenTexte(vorher)) {
    assert.ok(nachherTexte.includes(zeile), `${meldung}: Zeile im Ereignis-Register verändert oder entfernt: ${zeile}`);
  }
  const vorherTexte = new Set(zeilenTexte(vorher));
  const neu = nachher.filter(({ zeile }) => !vorherTexte.has(zeile));
  assert.ok(neu.length <= 1, `${meldung}: höchstens eine neue Zeile im Ereignis-Register, gefunden ${neu.length}`);
  for (const { zeile, felder } of neu) {
    const { schluessel, ...uebrige } = felder;
    assert.ok(schluessel, `${meldung}: neue Zeile im Ereignis-Register ohne Schlüssel`);
    for (const [spalte, wert] of Object.entries(uebrige)) {
      assert.equal(wert, null, `${meldung}: neue Zeile im Ereignis-Register hat ${spalte} gesetzt: ${zeile}`);
    }
  }
}

function assertAnkerEingetragen(vorher, nachher, { schluessel, ereignisIdVorher, ereignisId, aktion, meldung }) {
  const istAnker = ({ felder }) => felder.schluessel === schluessel;
  const ankerVorher = vorher.filter(istAnker);
  assert.equal(ankerVorher.length, 1, `${meldung}: vorher genau eine Zeile für ${schluessel} im Ereignis-Register`);
  assert.equal(ankerVorher[0].felder.ereignis_id, ereignisIdVorher, `${meldung}: Ereignis-Register trägt vorher ${ereignisIdVorher} als Anker`);
  assert.equal(nachher.length, vorher.length, `${meldung}: gleiche Zahl der Zeilen im Ereignis-Register`);
  const anker = nachher.filter(istAnker);
  assert.equal(anker.length, 1, `${meldung}: genau eine Zeile für ${schluessel} im Ereignis-Register`);
  assert.equal(anker[0].felder.ereignis_id, ereignisId, `${meldung}: Ereignis-Register trägt ${ereignisId} als Anker`);
  assert.equal(anker[0].felder.aktion, aktion, `${meldung}: Ereignis-Register trägt die Aktion ${aktion}`);
  assert.equal(anker[0].felder.erstellt_s, null, `${meldung}: Ereignis ohne created hat kein erstellt_s`);
  assert.notEqual(anker[0].felder.angewendet_um, null, `${meldung}: Ereignis-Register trägt den Zeitpunkt der Anwendung`);
  assert.equal(anker[0].felder.sperre_inhaber, null, `${meldung}: Sperre im Ereignis-Register freigegeben`);
  assert.equal(anker[0].felder.sperre_bis, null, `${meldung}: Sperre im Ereignis-Register freigegeben`);
  const ohneAnker = (zeilen) => zeilenTexte(zeilen.filter((zeile) => !istAnker(zeile)));
  assert.deepEqual(ohneAnker(nachher), ohneAnker(vorher), `${meldung}: übrige Zeilen im Ereignis-Register`);
}

function assertSpeicherUnveraendert(ergebnis, meldung, eingetragenerAnker) {
  const { vorher, nachher } = ergebnis;
  assert.equal(nachher.imSpeicher, vorher.imSpeicher, `${meldung}: Speicherstand der Fassade`);
  assert.deepEqual(Object.keys(nachher.datenbank), Object.keys(vorher.datenbank), `${meldung}: Tabellen der Datenbank`);
  assert.ok(EREIGNIS_REGISTER in vorher.datenbank, `${meldung}: Tabelle ${EREIGNIS_REGISTER} fehlt im Abzug`);
  for (const [tabelle, zeilen] of Object.entries(vorher.datenbank)) {
    const danach = nachher.datenbank[tabelle];
    if (tabelle !== EREIGNIS_REGISTER) {
      assert.deepEqual(zeilenTexte(danach), zeilenTexte(zeilen), `${meldung}: Tabelle ${tabelle}`);
    } else if (eingetragenerAnker) {
      assertAnkerEingetragen(zeilen, danach, { ...eingetragenerAnker, meldung });
    } else {
      assertEreignisRegisterNurFreigegebeneSperre(zeilen, danach, meldung);
    }
  }
}

function speicherRoute(audit, messaging, betterstackAlertUrl) {
  return webhookRoute({
    secret: ROUTE_SECRET,
    audit,
    store: speicher,
    platformAlertSmsTo: ALARM_SMS_TO,
    betterstackAlertUrl,
    messaging,
  });
}

async function sendeEreignis(ereignis, betterstackAlertUrl) {
  const { audit, calls: auditCalls } = makeAuditSpy();
  const { calls: smsCalls, messaging } = fakeMessaging();
  await speicher.drainFlushes();
  const vorher = await speicherStand();
  const res = await postSignedBody(speicherRoute(audit, messaging, betterstackAlertUrl), JSON.stringify(ereignis), ROUTE_SECRET);
  await speicher.drainFlushes();
  const zeilen = auditCalls.map(([event, , detail]) => [event, detail]);
  return { res, zeilen, smsCalls, vorher, nachher: await speicherStand() };
}

function ignoriertDetail(zeilen) {
  const zeile = zeilen.find(([event]) => event === "stripe_money_event_ignored");
  assert.ok(zeile, "Auditzeile stripe_money_event_ignored fehlt");
  return zeile[1];
}

test("verworfene Erstattung ohne Tenant: Audit nennt type= und event= vor no_tenant", async () => {
  const ergebnis = await sendeEreignis({
    id: "evt_verworfen_ohne_tenant",
    type: "charge.refunded",
    data: { object: { customer: "cus_verworfen_ohne_tenant" } },
  });
  assert.deepEqual(ergebnis.res.body, { received: true });
  assertSpeicherUnveraendert(ergebnis, "kein Schreibzugriff auf den Speicher");
  assert.equal(
    ignoriertDetail(ergebnis.zeilen),
    "type=charge.refunded event=evt_verworfen_ohne_tenant no_tenant",
    VERWORFEN_MELDUNG,
  );
});

test("verworfene Erstattung mit unbekanntem tenant_ref: Audit nennt type= und event= vor unknown_tenant", async () => {
  const ergebnis = await sendeEreignis({
    id: "evt_verworfen_geist",
    type: "charge.refunded",
    data: { object: { customer: "cus_verworfen_geist", metadata: { tenant_ref: VERWORFEN_GEIST_TENANT } } },
  });
  assert.deepEqual(ergebnis.res.body, { received: true });
  assertSpeicherUnveraendert(ergebnis, "kein Schreibzugriff auf den Speicher");
  assert.equal(
    ignoriertDetail(ergebnis.zeilen),
    `type=charge.refunded event=evt_verworfen_geist tenant=${VERWORFEN_GEIST_TENANT} unknown_tenant`,
    VERWORFEN_MELDUNG,
  );
});

test("verworfene Rückbuchung ohne Tenant: keine Alarm-SMS, Audit nennt type= und event=", async () => {
  const ergebnis = await sendeEreignis({
    id: "evt_verworfen_dispute",
    type: "charge.dispute.created",
    data: { object: { customer: "cus_verworfen_dispute" } },
  });
  assert.deepEqual(ergebnis.res.body, { received: true });
  assert.equal(ergebnis.smsCalls.length, 0, "keine Alarm-SMS fuer ein verworfenes Ereignis");
  assert.equal(
    ignoriertDetail(ergebnis.zeilen),
    "type=charge.dispute.created event=evt_verworfen_dispute no_tenant",
    VERWORFEN_MELDUNG,
  );
});

test("[NIE1] Zahlungsereignisse ohne Tenant: received:true, Speicher unveraendert, keine Alarm-SMS", async () => {
  const ereignisse = [
    { id: "evt_nie1_dispute", type: "charge.dispute.created", data: { object: { customer: "cus_nie1_dispute" } } },
    { id: "evt_nie1_aktion", type: "invoice.payment_action_required", data: { object: { customer: "cus_nie1_aktion" } } },
    {
      id: "evt_nie1_geist",
      type: "charge.dispute.created",
      data: { object: { customer: "cus_nie1_geist", metadata: { tenant_ref: "t_nie1_geist" } } },
    },
  ];
  for (const ereignis of ereignisse) {
    const ergebnis = await sendeEreignis(ereignis);
    assert.deepEqual(ergebnis.res.body, { received: true }, `${ereignis.id}: Antwort received:true`);
    assertSpeicherUnveraendert(ergebnis, `${ereignis.id}: kein Schreibzugriff`);
    assert.equal(ergebnis.smsCalls.length, 0, `${ereignis.id}: keine Alarm-SMS`);
  }
});

test("[NIE2] Auditzeile des verworfenen Ereignisses behaelt den Grund und nennt keine Kunden-ID", async () => {
  const ohneTenant = await sendeEreignis({
    id: "evt_nie2_ohne",
    type: "customer.subscription.paused",
    data: { object: { customer: "cus_nie2_ohne" } },
  });
  const ohneDetail = ignoriertDetail(ohneTenant.zeilen);
  assert.match(ohneDetail, /(^| )no_tenant$/, "Grund no_tenant bleibt am Ende der Zeile");
  assert.equal(ohneDetail.includes("cus_nie2_ohne"), false, "keine Kunden-ID in der Zeile");

  const geist = await sendeEreignis({
    id: "evt_nie2_geist",
    type: "charge.refunded",
    data: { object: { customer: "cus_nie2_geist", metadata: { tenant_ref: "t_nie2_geist" } } },
  });
  const geistDetail = ignoriertDetail(geist.zeilen);
  assert.match(geistDetail, /(^| )tenant=t_nie2_geist unknown_tenant$/, "Grund unknown_tenant bleibt");
  assert.equal(geistDetail.includes("cus_nie2_geist"), false, "keine Kunden-ID in der Zeile");
});

test("[NIE3] stripe_money_event-Zeile und aufgeloeste Zahlungsereignisse bleiben wie bisher", async () => {
  const verworfen = await sendeEreignis({
    id: "evt_nie3_verworfen",
    type: "charge.refunded",
    data: { object: { customer: "cus_nie3_verworfen" } },
  });
  assert.deepEqual(verworfen.zeilen[0], [
    "stripe_money_event",
    "type=charge.refunded event=evt_nie3_verworfen action=revoke_period_credit",
  ]);

  speicher.setTenantStripe(BOOTSTRAP_SENDER.tenantId, { customerId: BEKANNTER_KUNDE });
  const erstattung = await sendeEreignis({
    id: "evt_nie3_erstattung",
    type: "charge.refunded",
    data: { object: { customer: BEKANNTER_KUNDE } },
  });
  assert.deepEqual(erstattung.res.body, { received: true });
  assert.deepEqual(erstattung.zeilen, [
    ["stripe_money_event", "type=charge.refunded event=evt_nie3_erstattung action=revoke_period_credit"],
  ]);
  assert.equal(speicher.tenantSubscription(BOOTSTRAP_SENDER.tenantId).periodCreditRevoked, true);
  assert.equal(erstattung.smsCalls.length, 0, "Erstattung ohne Alarm");

  const betterStack = await starteBetterStackAttrappe();
  let rueckbuchung;
  try {
    rueckbuchung = await sendeEreignis(
      {
        id: "evt_nie3_dispute",
        type: "charge.dispute.created",
        data: { object: { customer: BEKANNTER_KUNDE } },
      },
      betterStack.url,
    );
    await betterStack.aufMeldungen(1);
  } finally {
    await betterStack.close();
  }
  assert.deepEqual(rueckbuchung.zeilen, [
    ["stripe_money_event", "type=charge.dispute.created event=evt_nie3_dispute action=warn"],
  ]);
  assertSpeicherUnveraendert(rueckbuchung, "Rueckbuchung schreibt nichts", {
    schluessel: BEKANNTER_KUNDE,
    ereignisIdVorher: "evt_nie3_erstattung",
    ereignisId: "evt_nie3_dispute",
    aktion: REGISTER_AKTION_ZAHLUNGSEREIGNIS,
  });
  assert.equal(rueckbuchung.smsCalls.length, 0, "keine SMS mehr");
  assert.equal(betterStack.meldungen.length, 1, "aufgeloeste Rueckbuchung alarmiert weiter");
  assert.match(betterStack.meldungen[0].text, /type=charge\.dispute\.created tenant=owner$/);
});
