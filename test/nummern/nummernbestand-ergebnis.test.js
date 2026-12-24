import assert from "node:assert/strict";
import { test } from "node:test";

import express from "express";

import { makeOnboardRoutes } from "../../src/kundenkonto/routen/api-onboard.js";
import { runNummerntausch } from "../../src/nummern/eingang.ts";
import { mitRoutenServer, postJson } from "../anrufe/routen-server.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { nummerAendern, speicherMitNummern } from "../helpers/nummern-in-datenbank.js";
import { makePgTestStore, nummernIn } from "../pg-helpers.js";

const MANDANT = "t_nummernbestand";
const ALT = "num_bestand_alt";
const NEU = "+12025550188";
const WEIT = 50;

const ERSATZ_LESEN = `SELECT n.id, n.status, j.attempts FROM number n
  JOIN provisioning_job j ON j.number_id = n.id AND j.kind = 'number_swap'
  WHERE n.tenant_id = $1 AND n.id <> $2`;
const NUMMERN_ZAEHLEN = "SELECT count(*)::int AS anzahl FROM number WHERE tenant_id = $1";
const ERSATZ_AKTIVIEREN = "UPDATE number SET status = 'active', e164 = $2, provider_agent_phone_number_id = 'phnum_ersatz' WHERE id = $1";

async function tauschbestand() {
  const { store, db } = await speicherMitNummern({
    nummern: [{ id: ALT, tenantId: MANDANT, e164: "+4915799990088", provider: "telnyx", status: "active", providerNumberId: "pnum_alt", country: "DE" }],
  });
  const alsMandant = async (sql, werte) => {
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);
    return (await db.query(sql, werte)).rows.map((zeile) => ({ ...zeile }));
  };
  const ersatzInDatenbank = () => alsMandant(ERSATZ_LESEN, [MANDANT, ALT]);
  const nummernzahl = async () => (await alsMandant(NUMMERN_ZAEHLEN, [MANDANT]))[0].anzahl;
  async function ersatzAktivieren() {
    const [{ id }] = await ersatzInDatenbank();
    await alsMandant(ERSATZ_AKTIVIEREN, [id, NEU]);
    await store.init();
  }
  async function ersatzFreigeben() {
    const [{ id }] = await ersatzInDatenbank();
    await nummerAendern(db, { id, tenantId: MANDANT, status: "released" });
    await store.init();
  }
  return { store, ersatzInDatenbank, nummernzahl, ersatzAktivieren, ersatzFreigeben };
}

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

const protokoll = (neu, ergebnis) => `[nummerntausch] tenant=${MANDANT} alt=…0088 neu=${neu} ergebnis=${ergebnis}`;

test("ersatzanspruch: ein neuer und ein offener Ersatz werden bestellt, es bleibt bei einer Ersatznummer", async () => {
  const { store, ersatzInDatenbank } = await tauschbestand();

  const neu = await tauschlauf(store, WEIT);
  const offen = await tauschlauf(store, WEIT);

  assert.deepEqual([neu.bestellungen, offen.bestellungen], [1, 1]);
  assert.equal((await ersatzInDatenbank()).length, 1);
});

test("ersatzanspruch: in der Datenbank steht nur nach einem Kaufauftrag ein neuer Versuch, ein aktiver Ersatz aendert nichts", async () => {
  const { store, ersatzInDatenbank, ersatzAktivieren } = await tauschbestand();

  assert.equal((await tauschlauf(store, WEIT)).bestellungen, 1);
  const [erster] = await ersatzInDatenbank();
  assert.equal(erster.attempts, 1);
  assert.equal((await tauschlauf(store, WEIT)).bestellungen, 1);
  assert.deepEqual((await ersatzInDatenbank()).map(({ id, attempts }) => [id, attempts]), [[erster.id, 2]]);
  await ersatzAktivieren();
  const ohneKauf = await tauschlauf(store, WEIT);
  assert.equal(ohneKauf.bestellungen, 0);
  assert.deepEqual(await ersatzInDatenbank(), [{ id: erster.id, status: "active", attempts: 2 }]);
});

test("ersatzanspruch: eine volle Plattform liefert beim ersten und beim wiederholten Anspruch plattformdecke", async () => {
  const { store, nummernzahl } = await tauschbestand();

  assert.deepEqual(await tauschlauf(store, 1), { bestellungen: 0, zeile: protokoll("-", "plattformdecke") });
  assert.equal(await nummernzahl(), 1, "an der Decke wird keine Ersatznummer angelegt");
  await tauschlauf(store, WEIT);
  assert.deepEqual(await tauschlauf(store, 1), { bestellungen: 0, zeile: protokoll("-", "plattformdecke") });
});

test("ersatzanspruch: ein freigegebener Ersatz liefert manuell und wird nicht bestellt", async () => {
  const { store, ersatzFreigeben } = await tauschbestand();
  await tauschlauf(store, WEIT);
  await ersatzFreigeben();

  assert.deepEqual(await tauschlauf(store, WEIT), { bestellungen: 0, zeile: protokoll("-", "manuell") });
});

test("nummerntausch: ein bereits aktiver Ersatz wird nicht erneut bestellt", async () => {
  const { store, ersatzAktivieren } = await tauschbestand();
  await tauschlauf(store, WEIT);
  await ersatzAktivieren();

  assert.deepEqual(await tauschlauf(store, WEIT), { bestellungen: 0, zeile: protokoll("…0188", "ersatz_aktiv") });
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
  await store.schreibvorgaengeAbwarten();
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
