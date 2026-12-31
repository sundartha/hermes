import test from "node:test";
import assert from "node:assert/strict";
import { makeAccounts } from "../../src/kundenkonto/web-auth.js";
import { KYC_OUTBOUND_MIN } from "../../src/begriffe/mandant.ts";
import { planProfileFor } from "../../src/begriffe/plans.ts";
import { makePgTestStore } from "../pg-helpers.js";
import { bezahltMitTarif } from "../helpers/stripe-meldung-an-route.js";

const KEIN_PREIS_IM_KATALOG = "price_unbekannt";
const HTTP_OK = 200;

const KUNDE = "t_a";

async function gesperrterKunde() {
  const { store, runner } = await makePgTestStore();
  const accounts = makeAccounts(runner);
  const { tenantId, status } = await accounts.upsertOnFirstLogin({ sub: "a", email: "a@kunde.invalid" });
  assert.deepEqual({ tenantId, status }, { tenantId: KUNDE, status: "suspended" }, "Ausgangslage: der Kunde ist noch nicht freigeschaltet");
  await store.setTenantStripe(KUNDE, { customerId: `cus_${KUNDE}` });
  const bezahle = (t, angaben = {}) => bezahltMitTarif(t, { store, accounts, tenant: KUNDE, ...angaben });
  const stand = async () => ({
    konto: (await accounts.resolve("a")).status,
    kyc: await store.kycReached(KUNDE, KYC_OUTBOUND_MIN),
    profil: (await store.kunde(KUNDE)).profile,
  });
  return { store, bezahle, stand };
}

test("bezahlter Checkout schaltet den Kunden frei und gibt ihm das Profil seines Tarifs", async (t) => {
  const { bezahle, stand } = await gesperrterKunde();

  const antwort = await bezahle(t);

  assert.equal(antwort.statusCode, HTTP_OK, "die bezahlte Meldung wird angenommen");
  assert.deepEqual(await stand(), { konto: "active", kyc: true, profil: planProfileFor("starter") });
});

test("vorbestehendes unrestricted=true + allowedNumbers -> nach Aktivierung false/[]", async (t) => {
  const { store, bezahle } = await gesperrterKunde();
  const vorher = { unrestricted: true, allowedNumbers: ["+491701234567"], maxCallsPerHour: 99 };
  await store.setProfile(KUNDE, vorher);
  assert.deepEqual((await store.kunde(KUNDE)).profile, vorher, "Vorbedingung: das alte Profil steht am Kunden");
  await bezahle(t, { tarif: "business" });
  const { profile } = await store.kunde(KUNDE);
  assert.equal(profile.unrestricted, false);
  assert.deepEqual(profile.allowedNumbers, []);
  assert.equal(profile.maxCallsPerHour, null);
});

test("Preis ohne Tarif im Katalog: die Meldung wird angenommen, der Kunde bleibt gesperrt, ohne KYC und ohne Profil", async (t) => {
  const { bezahle, stand } = await gesperrterKunde();

  const antwort = await bezahle(t, { preis: KEIN_PREIS_IM_KATALOG });

  assert.equal(antwort.statusCode, HTTP_OK);
  assert.deepEqual(antwort.body, { received: true });
  assert.deepEqual(await stand(), { konto: "suspended", kyc: false, profil: null });
});
