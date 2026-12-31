import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, makePgTestStore } from "../pg-helpers.js";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";

const ZEITGRENZE_MS = 20_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const KUNDE = "t_ereignis_ohne_spiegel";
const PERIODENBEGINN_ISO = "2026-01-01T00:00:00.000Z";
const IN_DER_PERIODE_ISO = "2026-01-02T10:00:00.000Z";

const MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";
const KUNDE_ANLEGEN = "INSERT INTO tenant (id, status) VALUES ($1, 'active')";
const GEMELDETES_EREIGNIS_ANLEGEN = `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at, stripe_meter_sent)
  VALUES ($1, $2, $3, $4, $5, 0, $6, true)`;
const ZEILEN_SQL = `SELECT id, tenant_id, kind, quantity::int AS quantity, stripe_meter_sent FROM usage_event
  WHERE tenant_id = $1 ORDER BY id`;

function anhaltbarerLaeufer(runner) {
  const zustand = { halt: null };
  const laeufer = {
    withClient: (arbeit) => {
      const halt = zustand.halt;
      zustand.halt = null;
      if (!halt) return runner.withClient(arbeit);
      halt.erreicht();
      return halt.frei.then(() => runner.withClient(arbeit));
    },
  };
  function halteNaechsteVerbindung() {
    const halt = {};
    halt.erreichtVersprechen = new Promise((resolve) => {
      halt.erreicht = resolve;
    });
    halt.frei = new Promise((resolve) => {
      halt.freigeben = resolve;
    });
    zustand.halt = halt;
    return halt;
  }
  return { laeufer, halteNaechsteVerbindung };
}

async function oeffneSpeicher(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

async function zweiInstanzen() {
  const { db, runner } = await makePgTestStore();
  await db.query(MANDANT_SETZEN, [KUNDE]);
  await db.query(KUNDE_ANLEGEN, [KUNDE]);
  const a = anhaltbarerLaeufer(runner);
  const storeA = await oeffneSpeicher(a.laeufer);
  const storeB = await oeffneSpeicher(runner);
  return { db, a: { ...a, store: storeA }, storeB };
}

async function zeilen(db) {
  await db.query(MANDANT_SETZEN, [KUNDE]);
  return (await db.query(ZEILEN_SQL, [KUNDE])).rows;
}

const sprachminute = (id, menge) => ({
  id,
  tenantId: KUNDE,
  callId: null,
  kind: USAGE_EVENT_KIND.VOICE_MINUTE,
  quantity: menge,
  costCents: 0,
  occurredAt: IN_DER_PERIODE_ISO,
});

async function speichernHaengt(t, instanz) {
  const halt = instanz.halteNaechsteVerbindung();
  const gespeichert = instanz.store.setKycLevel(KUNDE, "card");
  await halt.erreichtVersprechen;
  t.after(async () => {
    halt.freigeben();
    await Promise.allSettled([gespeichert]);
  });
}

function vorDerFreigabe(t, arbeit, was) {
  return new Promise((resolve, reject) => {
    const abbruch = () => reject(new Error(`${was}: nicht fertig, solange das Speichern haengt`));
    if (t.signal.aborted) return abbruch();
    t.signal.addEventListener("abort", abbruch, { once: true });
    Promise.resolve(arbeit)
      .then(resolve, reject)
      .finally(() => t.signal.removeEventListener("abort", abbruch));
  });
}

test("Zwei Instanzen buchen gleichzeitig je 4 Sprachminuten mit eigener Kennung: beide sehen ohne Neustart 8 Minuten", GRENZE, async () => {
  const { db, a, storeB } = await zweiInstanzen();

  await Promise.all([
    a.store.recordUsageEventBestaetigt(sprachminute("ue_voice_call_von_a", 4)),
    storeB.recordUsageEventBestaetigt(sprachminute("ue_voice_call_von_b", 4)),
  ]);

  assert.equal(await a.store.gebuchteSprachminuten(KUNDE, PERIODENBEGINN_ISO), 8, "A sieht die eigene und die Buchung von B");
  assert.equal(await storeB.gebuchteSprachminuten(KUNDE, PERIODENBEGINN_ISO), 8, "B sieht die eigene und die Buchung von A");
  assert.deepEqual((await zeilen(db)).map((zeile) => zeile.id), ["ue_voice_call_von_a", "ue_voice_call_von_b"]);
});

test("Dieselbe Sprachminuten-Buchung kommt gleichzeitig auf zwei Instanzen an: eine Zeile, die Minuten zaehlen einmal", GRENZE, async () => {
  const { db, a, storeB } = await zweiInstanzen();
  const dieselbe = sprachminute("ue_voice_call_doppelt", 4);

  await Promise.all([a.store.recordUsageEventBestaetigt(dieselbe), storeB.recordUsageEventBestaetigt(dieselbe)]);
  await a.store.recordUsageEventBestaetigt(dieselbe);

  assert.deepEqual(await zeilen(db), [
    { id: "ue_voice_call_doppelt", tenant_id: KUNDE, kind: USAGE_EVENT_KIND.VOICE_MINUTE, quantity: 4, stripe_meter_sent: false },
  ]);
  assert.equal(await a.store.gebuchteSprachminuten(KUNDE, PERIODENBEGINN_ISO), 4);
  assert.equal(await storeB.gebuchteSprachminuten(KUNDE, PERIODENBEGINN_ISO), 4);
});

test("Ein an Stripe gemeldetes Ereignis bleibt gemeldet, wenn eine Instanz dieselbe Kennung noch einmal schreibt", GRENZE, async () => {
  const { db, a } = await zweiInstanzen();
  await db.query(MANDANT_SETZEN, [KUNDE]);
  await db.query(GEMELDETES_EREIGNIS_ANLEGEN, ["ue_voice_call_gemeldet", KUNDE, "call_gemeldet", USAGE_EVENT_KIND.VOICE_MINUTE, 3, IN_DER_PERIODE_ISO]);

  await a.store.recordUsageEventBestaetigt({ ...sprachminute("ue_voice_call_gemeldet", 3), callId: "call_gemeldet" });

  const [zeile] = await zeilen(db);
  assert.equal(zeile.stripe_meter_sent, true, "die Meldung an Stripe wird nicht zurueckgenommen, sonst meldet ein Sender doppelt");
  assert.equal(await a.store.gebuchteSprachminuten(KUNDE, PERIODENBEGINN_ISO), 3);
});

test("Haengt das Speichern, ist eine Buchung ueber recordUsageEventBestaetigt fertig und in der Datenbank", GRENZE, async (t) => {
  const { db, a, storeB } = await zweiInstanzen();
  await speichernHaengt(t, a);

  await vorDerFreigabe(t, a.store.recordUsageEventBestaetigt(sprachminute("ue_voice_call_bestaetigt", 7)), "recordUsageEventBestaetigt");

  assert.deepEqual((await zeilen(db)).map((zeile) => zeile.id), ["ue_voice_call_bestaetigt"]);
  assert.equal(await storeB.gebuchteSprachminuten(KUNDE, PERIODENBEGINN_ISO), 7);
});

test("Haengt das Speichern, ist eine KI-Token-Buchung ueber recordUsageEventOhneVormerkung fertig und in der Datenbank", GRENZE, async (t) => {
  const { db, a } = await zweiInstanzen();
  await speichernHaengt(t, a);

  await vorDerFreigabe(
    t,
    a.store.recordUsageEventOhneVormerkung({
      id: "ue_ai_token_ohne_spiegel",
      tenantId: KUNDE,
      callId: "call_ki",
      kind: USAGE_EVENT_KIND.AI_TOKEN,
      quantity: 1200,
      costCents: 2,
      occurredAt: IN_DER_PERIODE_ISO,
    }),
    "recordUsageEventOhneVormerkung",
  );

  assert.deepEqual(await zeilen(db), [
    { id: "ue_ai_token_ohne_spiegel", tenant_id: KUNDE, kind: USAGE_EVENT_KIND.AI_TOKEN, quantity: 1200, stripe_meter_sent: false },
  ]);
});
