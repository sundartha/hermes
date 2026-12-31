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

const { store } = await makePgTestStore();

test("tenantContext: gespeicherter Name und Vorname haben Vorrang, ohne Namen und ohne Mandant bleiben sie leer", async () => {
  await legeMandantAn(store, OHNE_NAMEN);
  await legeMandantAn(store, MIT_NAMEN, { ownerName: "Anna Berg", firstName: "Annchen" });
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

test("Ein Kunde erreicht seine eigene KYC-Stufe, aber keine höhere, und ohne Stufe oder ohne Kunde keine", async () => {
  await legeMandantAn(store, "t_ohne_stufe");
  await legeMandantAn(store, "t_mit_karte", { kycLevel: KYC_LEVEL.CARD });
  assert.equal(await store.kycReached("t_ohne_stufe", KYC_LEVEL.CARD), false);
  assert.equal(await store.kycReached("t_mit_karte", KYC_LEVEL.CARD), true);
  assert.equal(await store.kycReached("t_mit_karte", KYC_LEVEL.ID_VERIFIED), false);
  assert.equal(await store.kycReached(UNBEKANNT, KYC_LEVEL.CARD), false);
});

test("Abonnent ist nur ein Kunde mit ausreichender KYC-Stufe, und ein unbekannter Kunde gilt als nicht aktiv", async () => {
  await legeMandantAn(store, "t_abonnent", { kycLevel: KYC_LEVEL.CARD });
  await legeMandantAn(store, "t_ohne_karte");
  assert.equal(await store.tenantActiveSubscriber("t_abonnent", KYC_LEVEL.CARD), true);
  assert.equal(await store.tenantActiveSubscriber("t_ohne_karte", KYC_LEVEL.CARD), false);
  assert.equal(await store.tenantActiveSubscriber(UNBEKANNT, KYC_LEVEL.CARD), false);
  assert.equal(await store.tenantInactive(UNBEKANNT), true);
});

test("setKycLevel: die zuletzt gesetzte Stufe gilt, unbekannte Stufe und unbekannter Mandant werfen", async () => {
  await legeMandantAn(store, "t_neue_stufe");
  await store.setKycLevel("t_neue_stufe", KYC_LEVEL.OTP);
  await store.setKycLevel("t_neue_stufe", KYC_LEVEL.CARD);
  await assert.rejects(store.setKycLevel("t_neue_stufe", "platinum"), /unbekannte KYC-Stufe/);
  assert.equal(await store.kycReached("t_neue_stufe", KYC_LEVEL.CARD), true, "die abgelehnte Stufe aendert nichts");
  await assert.rejects(store.setKycLevel(UNBEKANNT, KYC_LEVEL.CARD), /Mandant nicht in der Datenbank/);
});

test("Ein gesperrter oder geschlossener Kunde ist nicht aktiv und trotz ausreichender KYC-Stufe kein Abonnent", async () => {
  for (const status of [TENANT_STATUS.SUSPENDED, TENANT_STATUS.CLOSED]) {
    await legeMandantAn(store, `t_${status}`, { status, kycLevel: KYC_LEVEL.CARD });
    assert.equal(await store.tenantInactive(`t_${status}`), true, status);
    assert.equal(await store.tenantActiveSubscriber(`t_${status}`, KYC_OUTBOUND_MIN), false, status);
  }
  await legeMandantAn(store, "t_aktiv");
  assert.equal(await store.tenantInactive("t_aktiv"), false);
});

test("numberRecordByE164: aktive Nummer wird gefunden, unbekannte und leere nicht", async () => {
  await legeMandantAn(store, "t_mit_nummer");
  await store.seedBootstrapNumber(NUMMER, "t_mit_nummer", "telnyx");
  assert.equal((await store.numberRecordByE164(NUMMER)).tenantId, "t_mit_nummer");
  assert.equal(await store.numberRecordByE164("+4930999999"), null);
  assert.equal(await store.numberRecordByE164(""), null);
});

test("tenantSubscription: gesetzte Abo-Felder kommen je Schluessel an, ungesetzte und fehlender Mandant liefern die Standardwerte", async () => {
  await legeMandantAn(store, "t_ohne_abo");
  await legeMandantAn(store, "t_mit_abo");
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
  assert.deepEqual((await store.tenantSubscription("t_ohne_abo")), standard);
  assert.deepEqual((await store.tenantSubscription(UNBEKANNT)), standard);
  await store.setTenantSubscription("t_mit_abo", {
    subscriptionId: "sub_x1",
    preisKennung: "price_x1",
    currentPeriodEnd: PERIODE_ENDE_S,
    currentPeriodStart: PERIODE_BEGINN_S,
    cancelAtPeriodEnd: true,
    zustand: "zahlung_offen",
    endetAm: ABO_ENDET_AM_S,
  });
  assert.deepEqual((await store.tenantSubscription("t_mit_abo")), {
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
