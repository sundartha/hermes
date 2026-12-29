import assert from "node:assert/strict";
import { test } from "node:test";

import { KYC_LEVEL, KYC_OUTBOUND_MIN, TENANT_STATUS } from "../../src/begriffe/mandant.ts";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const MIT_NAMEN = "t_mit_namen";
const OHNE_NAMEN = "t_ohne_namen";
const UNBEKANNT = "t_unbekannt";
const NUMMER = "+4930123456";
const ABO_ENDET_AM_S = 1893456000;
const PERIODE_BEGINN_S = 1893456000;
const PERIODE_ENDE_S = 1896134400;

async function speicherMitMandanten() {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, OHNE_NAMEN);
  await legeMandantAn(store, MIT_NAMEN);
  await db.query(`UPDATE tenant SET owner_name = 'Anna Berg', first_name = 'Annchen' WHERE id = $1`, [MIT_NAMEN]);
  await store.init();
  return store;
}

test("tenantContext: gespeicherter Name und Vorname haben Vorrang, ohne Namen und ohne Mandant bleiben sie leer", async () => {
  const store = await speicherMitMandanten();
  const mit = await store.tenantContext(MIT_NAMEN);
  assert.equal(mit.ownerName, "Anna Berg");
  assert.equal(mit.firstName, "Annchen");
  const ohne = await store.tenantContext(OHNE_NAMEN);
  assert.equal(ohne.ownerName, "");
  assert.equal(ohne.firstName, "");
  const unbekannt = await store.tenantContext(UNBEKANNT);
  assert.equal(unbekannt.ownerName, "");
  assert.equal(unbekannt.firstName, "");
});

test("clearSuspendedAt: setzt eine Sperrzeit zurueck, ohne Sperrzeit und ohne Mandant bleibt alles leer", async () => {
  const store = await speicherMitMandanten();
  await store.setSuspendedAtIfAbsent(MIT_NAMEN);
  assert.notEqual(await store.tenantSuspendedAt(MIT_NAMEN), null);
  await store.clearSuspendedAt(MIT_NAMEN);
  assert.equal(await store.tenantSuspendedAt(MIT_NAMEN), null);
  await store.clearSuspendedAt(OHNE_NAMEN);
  assert.equal(await store.tenantSuspendedAt(OHNE_NAMEN), null);
  await store.clearSuspendedAt(UNBEKANNT);
  assert.equal(await store.tenantSuspendedAt(UNBEKANNT), null);
});

test("kycReached und tenantActiveSubscriber: Stufe, Status und fehlender Mandant", async () => {
  const store = await speicherMitMandanten();
  assert.equal(await store.kycReached(OHNE_NAMEN, KYC_LEVEL.CARD), false);
  await store.setKycLevel(OHNE_NAMEN, KYC_LEVEL.CARD);
  assert.equal(await store.kycReached(OHNE_NAMEN, KYC_LEVEL.CARD), true);
  assert.equal(await store.kycReached(OHNE_NAMEN, KYC_LEVEL.ID_VERIFIED), false);
  assert.equal(await store.kycReached(UNBEKANNT, KYC_LEVEL.CARD), false);
  assert.equal(await store.tenantActiveSubscriber(OHNE_NAMEN, KYC_LEVEL.CARD), true);
  assert.equal(await store.tenantActiveSubscriber(MIT_NAMEN, KYC_LEVEL.CARD), false);
  assert.equal(await store.tenantActiveSubscriber(UNBEKANNT, KYC_LEVEL.CARD), false);
  assert.equal(await store.tenantInactive(UNBEKANNT), true, "ein Mandant, den die Datenbank nicht kennt, ist nicht aktiv");
});

for (const [stufe, reicht] of [
  [KYC_LEVEL.NONE, false],
  [KYC_LEVEL.OTP, false],
  [KYC_LEVEL.CARD, true],
  [KYC_LEVEL.ID_VERIFIED, true],
]) {
  test(`KYC-Stufe ${stufe} ${reicht ? "reicht" : "reicht nicht"} fuer ausgehende Anrufe eines aktiven Kunden`, async () => {
    const store = await speicherMitMandanten();
    await store.setKycLevel(OHNE_NAMEN, stufe);
    assert.equal(await store.kycReached(OHNE_NAMEN, KYC_OUTBOUND_MIN), reicht);
    assert.equal(await store.tenantActiveSubscriber(OHNE_NAMEN, KYC_OUTBOUND_MIN), reicht);
  });
}

test("setKycLevel: die zuletzt gesetzte Stufe gilt, unbekannte Stufe und unbekannter Mandant werfen", async () => {
  const store = await speicherMitMandanten();
  await store.setKycLevel(OHNE_NAMEN, KYC_LEVEL.OTP);
  await store.setKycLevel(OHNE_NAMEN, KYC_LEVEL.CARD);
  await assert.rejects(store.setKycLevel(OHNE_NAMEN, "platinum"), /unbekannte KYC-Stufe/);
  assert.equal(await store.kycReached(OHNE_NAMEN, KYC_LEVEL.CARD), true, "die abgelehnte Stufe aendert nichts");
  await assert.rejects(store.setKycLevel(UNBEKANNT, KYC_LEVEL.CARD), /Mandant nicht in der Datenbank/);
});

test("Ein gesperrter oder geschlossener Kunde ist nicht aktiv und trotz ausreichender KYC-Stufe kein Abonnent", async () => {
  const { store } = await makePgTestStore();
  for (const status of [TENANT_STATUS.SUSPENDED, TENANT_STATUS.CLOSED]) {
    await legeMandantAn(store, `t_${status}`, { status, kycLevel: KYC_LEVEL.CARD });
    assert.equal(await store.tenantInactive(`t_${status}`), true, status);
    assert.equal(await store.tenantActiveSubscriber(`t_${status}`, KYC_OUTBOUND_MIN), false, status);
  }
  await legeMandantAn(store, "t_aktiv");
  assert.equal(await store.tenantInactive("t_aktiv"), false);
});

test("numberRecordByE164: aktive Nummer wird gefunden, unbekannte und leere nicht", async () => {
  const store = await speicherMitMandanten();
  await store.seedBootstrapNumber(NUMMER, OHNE_NAMEN, "telnyx");
  assert.equal((await store.numberRecordByE164(NUMMER)).tenantId, OHNE_NAMEN);
  assert.equal(await store.numberRecordByE164("+4930999999"), null);
  assert.equal(await store.numberRecordByE164(""), null);
});

test("tenantContext: ohne gespeicherten Vorname ist der Vorname das erste Wort des vollen Namens", async () => {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, MIT_NAMEN);
  await db.query(`UPDATE tenant SET owner_name = 'Anna Beispiel' WHERE id = $1`, [MIT_NAMEN]);
  await store.init();
  const kontext = await store.tenantContext(MIT_NAMEN);
  assert.equal(kontext.ownerName, "Anna Beispiel");
  assert.equal(kontext.firstName, "Anna");
});

test("tenantSubscription: gesetzte Abo-Felder kommen je Schluessel an, ungesetzte und fehlender Mandant liefern die Standardwerte", async () => {
  const store = await speicherMitMandanten();
  const standard = {
    subscriptionId: null,
    planSlug: null,
    preisKennung: null,
    currentPeriodEnd: null,
    currentPeriodStart: null,
    cancelAtPeriodEnd: false,
    zustand: null,
    endetAm: null,
  };
  assert.deepEqual((await store.tenantSubscription(OHNE_NAMEN)), standard);
  assert.deepEqual((await store.tenantSubscription(UNBEKANNT)), standard);
  await store.setTenantSubscription(MIT_NAMEN, {
    subscriptionId: "sub_x1",
    preisKennung: "price_x1",
    currentPeriodEnd: PERIODE_ENDE_S,
    currentPeriodStart: PERIODE_BEGINN_S,
    cancelAtPeriodEnd: true,
    zustand: "zahlung_offen",
    endetAm: ABO_ENDET_AM_S,
  });
  assert.deepEqual((await store.tenantSubscription(MIT_NAMEN)), {
    subscriptionId: "sub_x1",
    planSlug: null,
    preisKennung: "price_x1",
    currentPeriodEnd: PERIODE_ENDE_S,
    currentPeriodStart: PERIODE_BEGINN_S,
    cancelAtPeriodEnd: true,
    zustand: "zahlung_offen",
    endetAm: ABO_ENDET_AM_S,
  });
});
