import assert from "node:assert/strict";
import { test } from "node:test";

import { TAUSCH_ERGEBNIS } from "../../src/begriffe/nummern-vergabe.ts";
import { runNummerntausch } from "../../src/nummern/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { nummerEinfuegen } from "../helpers/nummern-in-datenbank.js";
import { legeMandantAn, makePgStore, makePgTestStore } from "../pg-helpers.js";

const KUNDE = "t_h7b_kunde";
const FREMD = "t_h7b_fremd";
const NUMMER = "+4930555000771";
const GEGENSTELLE = "+4915112349971";

async function zweiInstanzen() {
  const { store: b, runner, db } = await makePgTestStore();
  await legeMandantAn(b, KUNDE);
  await legeMandantAn(b, FREMD);
  await b.init();
  const a = makePgStore(runner);
  await a.init();
  return { a, b, db };
}

async function aktiverAnruf(store, { tenantId = KUNDE, direction = "outbound", from = NUMMER, to = GEGENSTELLE } = {}) {
  const call = store.createCall({ direction, from, to, goal: "Test", tenantId, provider: "telnyx" });
  await store.persistCall(call.id);
  return call;
}

async function ohneLogs(lauf) {
  const geloggt = console.error;
  console.error = () => {};
  try {
    return await lauf();
  } finally {
    console.error = geloggt;
  }
}

const anrufsucheStoeren = (t, db) => stoereDatenbank(t, (text, werte) => db.query(text, werte), sucheUeberAlleKunden("call"));

test("Eine Nummer gilt als belegt, solange irgendwo ein Anruf auf ihr läuft", async (t) => {
  const { a, b } = await zweiInstanzen();

  for (const { fall, nummer, anruf } of [
    { fall: "H7b-1: ausgehender Anruf auf einer anderen Instanz", nummer: "+4930555000101", anruf: { from: "+4930555000101" } },
    { fall: "H7b-2: eingehender Anruf auf einer anderen Instanz", nummer: "+4930555000102", anruf: { direction: "inbound", from: GEGENSTELLE, to: "+4930555000102" } },
    { fall: "H7b-5: Anruf eines anderen Kunden", nummer: "+4930555000105", anruf: { tenantId: FREMD, from: "+4930555000105" } },
  ])
    await t.test(fall, async () => {
      assert.equal(await b.numberHasActiveCall(nummer), false, "Vorbedingung: vor dem Anruf ist die Nummer frei");
      await aktiverAnruf(a, anruf);
      assert.equal(await b.numberHasActiveCall(nummer), true);
    });

  await t.test("H7b-3: ein Anruf auf einer Nummer belegt keine andere", async () => {
    await aktiverAnruf(a, { from: "+4930555000103" });
    assert.equal(await b.numberHasActiveCall("+4930555000203"), false);
  });

  await t.test("H7b-4: ein beendeter Anruf belegt die Nummer nicht mehr", async () => {
    const call = await aktiverAnruf(a, { from: "+4930555000104" });
    await a.endCallRecord(call.id, "completed");
    assert.equal(await b.numberHasActiveCall("+4930555000104"), false);
  });

  await t.test("H7b-7: ohne Nummer gilt nichts als belegt, auch nicht durch einen Anruf ohne Ziel", async () => {
    const call = b.createCall({ direction: "inbound", from: GEGENSTELLE, to: null, goal: "Test", tenantId: KUNDE, provider: "telnyx" });
    await b.persistCall(call.id);
    assert.equal(await b.numberHasActiveCall(null), false);
  });
});

test("H7b-6: ein Anruf, den nur der eigene Spiegel kennt, sperrt die Nummer nicht", async () => {
  const { b, db } = await zweiInstanzen();
  await aktiverAnruf(b);
  await db.query(`SELECT set_config('app.current_tenant', $1, false)`, [KUNDE]);
  await db.query("DELETE FROM call WHERE tenant_id = $1", [KUNDE]);
  assert.equal(await b.numberHasActiveCall(NUMMER), false);
});

test("H7b-8: ein Lesefehler wirft und gilt nie als frei", async (t) => {
  const { b, db } = await zweiInstanzen();
  const { meldung, beheben } = await anrufsucheStoeren(t, db);
  await ohneLogs(() => assert.rejects(() => b.numberHasActiveCall(NUMMER), { message: meldung }));
  await beheben();
});

const ALTE_NUMMER = "+4915799990771";
const ERSATZ = "+12025550771";
const KONFIGURATION = withConfigNamespaces({
  provisioningEnabled: true,
  maxNumbersPerTenant: 1,
  paymentEnabled: true,
});

async function tauschFuer(store, db, { vorRegistrierung = async () => {} } = {}) {
  await nummerEinfuegen(db, {
    id: "n_h7b",
    tenantId: KUNDE,
    status: "active",
    providerNumberId: "ext_h7b",
    e164: ALTE_NUMMER,
    country: "DE",
  });
  await store.init();
  const freigaben = [];
  const anbieter = {
    searchNumbers: async () => [{ e164: ERSATZ }],
    bestellungenZurReferenz: async () => [],
    orderNumber: async ({ e164 }) => ({ e164, providerNumberId: "ext_h7b_neu" }),
    releaseNumber: async (id) => freigaben.push(id),
  };
  const sipRegistrar = {
    ensureRegistration: async ({ numberId }) => {
      await vorRegistrierung();
      return { phoneNumberId: `phnum_${numberId}`, angelegt: true };
    },
  };
  const lauf = runNummerntausch({
    store,
    config: KONFIGURATION,
    numberProvisioning: () => anbieter,
    sipRegistrar,
    inboundTrunkSchreiber: null,
    audit: { record: () => Promise.resolve() },
    logger: { log() {}, warn() {}, error() {} },
  });
  return { lauf, freigaben };
}

async function nummernDesKunden(db) {
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [KUNDE]);
  const { rows } = await db.query("SELECT e164, status, provider_agent_phone_number_id IS NOT NULL AS registriert FROM number WHERE tenant_id = $1 ORDER BY e164", [KUNDE]);
  return rows;
}

const ERSATZ_BEREIT = { e164: "+12025550771", status: "active", registriert: true };
const ALTE_BLEIBT = { e164: "+4915799990771", status: "active", registriert: false };

async function erwarteKeineFreigabe({ lauf, freigaben, db, nummern }) {
  const eintraege = await lauf;
  assert.deepEqual(freigaben, [], "beim Anbieter wird keine Nummer gelöscht");
  assert.deepEqual(await nummernDesKunden(db), nummern);
  assert.deepEqual(eintraege.map(({ ergebnis }) => ergebnis), [TAUSCH_ERGEBNIS.FREIGABE_FEHLGESCHLAGEN]);
}

test("H7b-9: der Tausch gibt die alte Nummer nicht frei, solange auf einer anderen Instanz ein Anruf auf ihr läuft", async () => {
  const { a, b, db } = await zweiInstanzen();
  await aktiverAnruf(a, { from: ALTE_NUMMER });
  const { lauf, freigaben } = await tauschFuer(b, db);
  await erwarteKeineFreigabe({ lauf, freigaben, db, nummern: [ERSATZ_BEREIT, ALTE_BLEIBT] });
});

test("H7b-10: kann Hermes vor der Freigabe nicht lesen, ob ein Anruf läuft, behält der Kunde die alte Nummer", async (t) => {
  const { b, db } = await zweiInstanzen();
  let stoerung;
  const { lauf, freigaben } = await tauschFuer(b, db, {
    vorRegistrierung: async () => {
      stoerung = await anrufsucheStoeren(t, db);
    },
  });
  await ohneLogs(() => lauf);
  await stoerung.beheben();
  await erwarteKeineFreigabe({ lauf, freigaben, db, nummern: [ERSATZ_BEREIT, ALTE_BLEIBT] });
});

for (const { fall, sql, nummern } of [
  { fall: "H7b-15: aus der Datenbank verschwindet", sql: "DELETE FROM number WHERE id = $1", nummern: [ERSATZ_BEREIT] },
  {
    fall: "H7b-16: schon freigegeben ist",
    sql: "UPDATE number SET status = 'released' WHERE id = $1",
    nummern: [ERSATZ_BEREIT, { ...ALTE_BLEIBT, status: "released" }],
  },
])
  test(`Der Tausch löscht eine alte Nummer nicht beim Anbieter, die während des Tauschs ${fall}`, async () => {
    const { b, db } = await zweiInstanzen();
    const { lauf, freigaben } = await tauschFuer(b, db, {
      vorRegistrierung: async () => {
        await db.query("SELECT set_config('app.current_tenant', $1, false)", [KUNDE]);
        await db.query(sql, ["n_h7b"]);
      },
    });
    await erwarteKeineFreigabe({ lauf, freigaben, db, nummern });
  });
