import assert from "node:assert/strict";
import { test } from "node:test";

import { makePgStore, makePgTestStore } from "../pg-helpers.js";
import { USAGE_EVENT_KIND } from "../../src/begriffe/abrechnung.ts";
import * as fassade from "../../src/store.js";

const ZEITGRENZE_MS = 20_000;
const GRENZE = { timeout: ZEITGRENZE_MS };
const KUNDE = "t_ereignis_ohne_spiegel";
const NEUER_KUNDE = "t_ereignis_ohne_spiegel_neu";
const PERIODENBEGINN_ISO = "2026-01-01T00:00:00.000Z";
const IN_DER_PERIODE_ISO = "2026-01-02T10:00:00.000Z";
const VOR_DER_PERIODE_ISO = "2025-12-20T10:00:00.000Z";
const VIELE_KUNDEN = 20;
const VIELE_ALTE_EREIGNISSE = 200;
const LESEN_AUS_NUTZUNGSEREIGNISSEN = /\bFROM\s+usage_event\b/i;
const SCHREIBEN_IN_NUTZUNGSEREIGNISSE = /\bINSERT\s+INTO\s+usage_event\b/i;

const MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";
const KUNDE_ANLEGEN = "INSERT INTO tenant (id, status) VALUES ($1, 'active')";
const KUNDEN_ANLEGEN = `INSERT INTO tenant (id, status)
  SELECT 't_ereignis_weitere_' || g, 'active' FROM generate_series(1, $1::int) AS g`;
const ALTE_EREIGNISSE_ANLEGEN = `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at)
  SELECT 'ue_alt_' || g, $1, NULL, $2, 1, 0, $3 FROM generate_series(1, $4::int) AS g`;
const GEMELDETES_EREIGNIS_ANLEGEN = `INSERT INTO usage_event (id, tenant_id, call_id, kind, quantity, cost_cents, occurred_at, stripe_meter_sent)
  VALUES ($1, $2, $3, $4, $5, 0, $6, true)`;
const ZEILEN_SQL = `SELECT id, tenant_id, kind, quantity::int AS quantity, stripe_meter_sent FROM usage_event
  WHERE tenant_id = $1 ORDER BY id`;

function protokollierenderLaeufer(runner) {
  const protokoll = [];
  const zustand = { halt: null };
  const wartende = [];
  const mitProtokoll = (client) => ({
    ...client,
    query: async (text, werte) => {
      protokoll.push(text);
      const ergebnis = await client.query(text, werte);
      for (const wartend of wartende.filter((eintrag) => eintrag.muster.test(text))) wartend.erledigt();
      return ergebnis;
    },
  });
  const naechsteAbfrage = (muster) =>
    new Promise((erledigt) => {
      wartende.push({ muster, erledigt });
    });
  const laeufer = {
    withClient: (arbeit) => {
      const halt = zustand.halt;
      zustand.halt = null;
      if (!halt) return runner.withClient((client) => arbeit(mitProtokoll(client)));
      halt.erreicht();
      return halt.frei.then(() => runner.withClient((client) => arbeit(mitProtokoll(client))));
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
  return { laeufer, protokoll, halteNaechsteVerbindung, naechsteAbfrage };
}

async function oeffneSpeicher(runner) {
  const store = makePgStore(runner);
  Object.assign(store, fassade.zustandsFunktionen(store));
  await store.init();
  return store;
}

async function zweiInstanzen() {
  const { db, runner } = await makePgTestStore();
  await db.query(MANDANT_SETZEN, [KUNDE]);
  await db.query(KUNDE_ANLEGEN, [KUNDE]);
  const a = protokollierenderLaeufer(runner);
  const storeA = await oeffneSpeicher(a.laeufer);
  const storeB = await oeffneSpeicher(runner);
  return { db, runner, a: { ...a, store: storeA }, storeB };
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
  const gespeichert = instanz.store.save();
  await halt.erreichtVersprechen;
  t.after(async () => {
    halt.freigeben();
    await gespeichert;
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

test("Haengt das Speichern, steht ein Ereignis aus recordUsageEvent trotzdem in der Datenbank und zaehlt auf der anderen Instanz", GRENZE, async (t) => {
  const { db, a, storeB } = await zweiInstanzen();
  await speichernHaengt(t, a);

  const geschrieben = a.naechsteAbfrage(SCHREIBEN_IN_NUTZUNGSEREIGNISSE);

  const ereignis = a.store.recordUsageEvent(sprachminute("ue_ohne_spiegel_sofort", 6));

  assert.equal(ereignis.id, "ue_ohne_spiegel_sofort");
  await vorDerFreigabe(t, geschrieben, "recordUsageEvent schreibt in usage_event");
  assert.deepEqual((await zeilen(db)).map((zeile) => zeile.id), [ereignis.id]);
  assert.equal(await storeB.gebuchteSprachminuten(KUNDE, PERIODENBEGINN_ISO), 6);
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

test("Nach dem Start haelt der Speicher keine Liste der Nutzungsereignisse mehr", GRENZE, async () => {
  const { db, storeB } = await zweiInstanzen();
  await db.query(MANDANT_SETZEN, [KUNDE]);
  await db.query(ALTE_EREIGNISSE_ANLEGEN, [KUNDE, USAGE_EVENT_KIND.VOICE_MINUTE, IN_DER_PERIODE_ISO, 3]);

  await storeB.init();

  assert.equal(Object.hasOwn(storeB.load(), "usageEvents"), false, "die Ereignisse stehen nur in der Datenbank");
  assert.equal(await storeB.gebuchteSprachminuten(KUNDE, PERIODENBEGINN_ISO), 3);
});

test("Start und Anlegen eines neuen Kunden lesen keine Nutzungsereignisse aus der Datenbank", GRENZE, async () => {
  const { db, runner } = await makePgTestStore();
  await db.query(MANDANT_SETZEN, [KUNDE]);
  await db.query(KUNDE_ANLEGEN, [KUNDE]);
  await db.query(ALTE_EREIGNISSE_ANLEGEN, [KUNDE, USAGE_EVENT_KIND.VOICE_MINUTE, IN_DER_PERIODE_ISO, 3]);
  const instanz = protokollierenderLaeufer(runner);
  const store = await oeffneSpeicher(instanz.laeufer);
  const beimStart = instanz.protokoll.filter((text) => LESEN_AUS_NUTZUNGSEREIGNISSEN.test(text));

  await db.query(MANDANT_SETZEN, [NEUER_KUNDE]);
  await db.query(KUNDE_ANLEGEN, [NEUER_KUNDE]);
  const vorher = instanz.protokoll.length;
  assert.ok(await store.ensureTenant(NEUER_KUNDE), "Vorbedingung: der neue Kunde wird geladen");
  const beimAnlegen = instanz.protokoll.slice(vorher).filter((text) => LESEN_AUS_NUTZUNGSEREIGNISSEN.test(text));

  assert.deepEqual(beimStart, [], "der Start liest usage_event nicht mehr in den Speicher");
  assert.deepEqual(beimAnlegen, [], "ensureTenant liest usage_event nicht mehr in den Speicher");
});

test("Der Speicher bietet kein Nachladen der Nutzungsereignisse in eine Kopie mehr an", GRENZE, async () => {
  const { a } = await zweiInstanzen();

  assert.equal(a.store.nutzungsereignisseNachladen, undefined, "Instanz ohne nutzungsereignisseNachladen");
  assert.equal(Object.hasOwn(fassade, "nutzungsereignisseNachladen"), false, "src/store.js ohne nutzungsereignisseNachladen");
  assert.equal(Object.hasOwn(fassade, "voiceMinutesUsedSince"), false, "src/store.js ohne voiceMinutesUsedSince");
});

async function abfragenFuerBuchung(instanz, id) {
  const vorher = instanz.protokoll.length;
  await instanz.store.recordUsageEventBestaetigt(sprachminute(id, 1));
  return instanz.protokoll.length - vorher;
}

test("Eine Buchung ueber recordUsageEventBestaetigt braucht mit 1 und 20 Kunden und mit 0 und 200 alten Ereignissen gleich viele Abfragen", GRENZE, async () => {
  const { db, a } = await zweiInstanzen();
  const kleinerBestand = await abfragenFuerBuchung(a, "ue_voice_call_klein");

  await db.query(KUNDEN_ANLEGEN, [VIELE_KUNDEN - 1]);
  await a.store.init();
  const vieleKunden = await abfragenFuerBuchung(a, "ue_voice_call_viele_kunden");
  await db.query(MANDANT_SETZEN, [KUNDE]);
  await db.query(ALTE_EREIGNISSE_ANLEGEN, [KUNDE, USAGE_EVENT_KIND.VOICE_MINUTE, VOR_DER_PERIODE_ISO, VIELE_ALTE_EREIGNISSE]);
  await a.store.init();
  const vieleEreignisse = await abfragenFuerBuchung(a, "ue_voice_call_viele_ereignisse");

  assert.ok(kleinerBestand > 0, "Vorbedingung: die Buchung schreibt in die Datenbank");
  assert.equal(vieleKunden, kleinerBestand, "20 statt 1 Kunde: gleich viele Abfragen");
  assert.equal(vieleEreignisse, kleinerBestand, "200 alte Ereignisse: gleich viele Abfragen");
  assert.equal(await a.store.gebuchteSprachminuten(KUNDE, PERIODENBEGINN_ISO), 3);
});
