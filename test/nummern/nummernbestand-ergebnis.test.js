import assert from "node:assert/strict";
import { test } from "node:test";

import express from "express";

import { makeOnboardRoutes } from "../../src/routes/api-onboard.js";
import { speicherBereiche } from "../../src/store.js";
import { runNummerntausch } from "../../src/nummern/eingang.ts";
import { mitRoutenServer, postJson } from "../anrufe/routen-server.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { makePgTestStore, nummernIn, legeMandantAn } from "../pg-helpers.js";

const MANDANT = "t_nummernbestand";
const ALT = "num_bestand_alt";
const NEU = "+12025550188";
const WEIT = 50;

async function tauschbestand() {
  const { store } = await makePgTestStore();
  const zustand = store.load();
  zustand.tenants.push({ id: MANDANT, status: "active" });
  await legeMandantAn(store, MANDANT);
  zustand.numbers.push({
    id: ALT,
    tenantId: MANDANT,
    e164: "+4915799990088",
    provider: "telnyx",
    status: "active",
    providerNumberId: "pnum_alt",
    country: "DE",
    language: "de",
    paymentIntentId: null,
  });
  const anspruch = (maxNumbers = WEIT) =>
    speicherBereiche(store).nummern.ersatzNummerAnfordern({ oldNumberId: ALT, maxNumbers });
  const ersatz = () => zustand.numbers.find((nummer) => nummer.id !== ALT);
  return { store, anspruch, ersatz };
}

test("ersatzanspruch: ein neuer und ein offener Ersatz liefern ok mit Kaufauftrag", async () => {
  const { anspruch, ersatz } = await tauschbestand();

  const neu = await anspruch();
  const offen = await anspruch();

  assert.deepEqual(neu, { ok: true, wert: { number: ersatz(), purchase: true } });
  assert.deepEqual(offen, { ok: true, wert: { number: ersatz(), purchase: true } });
});

test("ersatzanspruch: ein aktiver Ersatz liefert ok ohne Kaufauftrag", async () => {
  const { anspruch, ersatz } = await tauschbestand();
  await anspruch();
  ersatz().status = "active";

  assert.deepEqual(await anspruch(), { ok: true, wert: { number: ersatz(), purchase: false } });
});

test("ersatzanspruch: gespeichert wird nur ein Anspruch mit Kaufauftrag", async (t) => {
  const { store, anspruch, ersatz } = await tauschbestand();
  const gespeichert = t.mock.method(store, "save");

  await anspruch();
  assert.equal(gespeichert.mock.callCount(), 1);
  await anspruch();
  assert.equal(gespeichert.mock.callCount(), 2);
  ersatz().status = "active";
  await anspruch();
  assert.equal(gespeichert.mock.callCount(), 2);
});

test("ersatzanspruch: eine volle Plattform liefert beim ersten und beim wiederholten Anspruch plattformdecke", async () => {
  const { anspruch } = await tauschbestand();

  assert.deepEqual(await anspruch(1), { ok: false, fehler: "plattformdecke" });
  await anspruch();
  assert.deepEqual(await anspruch(1), { ok: false, fehler: "plattformdecke" });
});

test("ersatzanspruch: ein freigegebener Ersatz liefert den Fehler manuell", async () => {
  const { anspruch, ersatz } = await tauschbestand();
  await anspruch();
  ersatz().status = "released";

  assert.deepEqual(await anspruch(), { ok: false, fehler: "manuell" });
});

async function tauschlauf(store, maxNumbers) {
  const zeilen = [];
  let bestellungen = 0;
  await runNummerntausch({
    store,
    config: withConfigNamespaces({ provisioningEnabled: true, maxNumbers, maxNumbersPerTenant: 1, paymentEnabled: true }),
    numberProvisioning: () => ({
      searchNumbers: async () => [{ e164: NEU }],
      bestellungenZurReferenz: async () => [],
      orderNumber: async () => {
        bestellungen += 1;
        throw new Error("Anbieter lehnt ab");
      },
      releaseNumber: async () => {},
    }),
    sipRegistrar: null,
    inboundTrunkSchreiber: null,
    logger: { log: (zeile) => zeilen.push(zeile), warn() {}, error() {} },
  });
  return { bestellungen, zeile: zeilen.find((eintrag) => eintrag.startsWith("[nummerntausch]")) };
}

test("nummerntausch: an der Plattformdecke steht plattformdecke im Protokoll und nichts wird bestellt", async () => {
  const { store } = await tauschbestand();

  assert.deepEqual(await tauschlauf(store, 1), {
    bestellungen: 0,
    zeile: `[nummerntausch] tenant=${MANDANT} alt=…0088 neu=- ergebnis=plattformdecke`,
  });
});

test("nummerntausch: ein bereits aktiver Ersatz wird nicht erneut bestellt", async () => {
  const { store, anspruch, ersatz } = await tauschbestand();
  await anspruch();
  Object.assign(ersatz(), { status: "active", e164: NEU, providerAgentPhoneNumberId: "phnum_ersatz" });

  assert.deepEqual(await tauschlauf(store, WEIT), {
    bestellungen: 0,
    zeile: `[nummerntausch] tenant=${MANDANT} alt=…0088 neu=…0188 ergebnis=ersatz_aktiv`,
  });
});

async function aufnehmen(t, { maxNumbers = 5, maxNumbersPerTenant = 1, sperre } = {}) {
  t.mock.method(console, "error", () => {});
  const { store, db } = await makePgTestStore();
  if (sperre) await db.exec(sperre);
  const pruefprotokoll = [];
  const router = express.Router();
  router.use(
    makeOnboardRoutes({
      store,
      config: withConfigNamespaces({
        maxNumbers,
        maxNumbersPerTenant,
        provisioningEnabled: false,
        provisioningCountry: "DE",
        forceNumberCountry: "",
        geoEnabled: false,
        defaultTenantBudgetCents: 0,
      }),
      audit: (aktion, _anfrage, detail) => pruefprotokoll.push([aktion, detail]),
      provisioning: {},
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
  const { status, text } = await mitRoutenServer(router, async (basis) => {
    const antwort = await postJson(`${basis}/api/onboard`, { tenantId: MANDANT });
    return { status: antwort.status, text: await antwort.text() };
  });
  await store.drainFlushes();
  const [mandant] = (await db.query("SELECT number_provision_skip_reason AS vermerk FROM tenant WHERE id = $1", [MANDANT])).rows;
  return { status, text, nummern: await nummernIn(db), vermerk: mandant?.vermerk ?? null, pruefprotokoll };
}

test("aufnahme: eine angenommene Anfrage antwortet unveraendert und wird gespeichert", async (t) => {
  const { status, text, nummern } = await aufnehmen(t);

  const numberId = nummern[0]?.id;
  assert.equal(status, 200);
  assert.equal(
    text,
    JSON.stringify({ tenantId: MANDANT, numberId, status: "provisioning", country: "DE", provisioning: "disabled" }),
  );
  assert.deepEqual(nummern, [{ id: numberId, status: "provisioning", e164: null }]);
});

async function pruefeAblehnung(t, decken, { status, grund, vermerk }) {
  const antwort = await aufnehmen(t, decken);

  assert.equal(antwort.status, status);
  assert.equal(antwort.text, JSON.stringify({ error: grund }), "error ist der Grund der Ablehnung");
  assert.deepEqual(antwort.nummern, []);
  assert.equal(antwort.vermerk, vermerk);
  assert.deepEqual(antwort.pruefprotokoll, [["onboard_denied", `tenant=${MANDANT} grund=${grund}`]]);
}

test("aufnahme: an der Plattformdecke bleibt die 429-Antwort gleich und der Vermerk wird gespeichert", async (t) => {
  await pruefeAblehnung(t, { maxNumbers: 0 }, { status: 429, grund: "global_cap", vermerk: "global_cap" });
});

test("aufnahme: an der Mandantendecke bleibt die 409-Antwort gleich, ohne Nummer und ohne Vermerk", async (t) => {
  await pruefeAblehnung(t, { maxNumbersPerTenant: 0 }, { status: 409, grund: "tenant_cap", vermerk: null });
});

test("aufnahme: scheitert die Speicherung, bleibt die 503-Antwort gleich und keine Nummer zurueck", async (t) => {
  const { status, text, nummern, pruefprotokoll } = await aufnehmen(t, {
    sperre: `
      CREATE FUNCTION test_aufnahme_gesperrt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
      CREATE TRIGGER test_aufnahme_gesperrt BEFORE INSERT ON tenant FOR EACH ROW EXECUTE FUNCTION test_aufnahme_gesperrt();`,
  });

  assert.equal(status, 503);
  assert.equal(text, JSON.stringify({ error: "persistence_failed" }), "Kennung statt Satz");
  assert.deepEqual(nummern, []);
  assert.deepEqual(pruefprotokoll, []);
});
