import assert from "node:assert/strict";
import { test } from "node:test";

import { makeFristenLauf } from "../../src/telephony/fristen-lauf.ts";
import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore } from "../pg-helpers.js";

const BEENDEN_SQL = "UPDATE call SET status = 'completed' WHERE id = $1";
const ANBIETER_ID = "CA_h7c2b3_anbieter";
const FREMDES_ZIEL = "+4915112345679";

const neuerAnruf = () => ({ direction: "outbound", from: "+4930555000300", to: "+4915112345678", tenantId: BOOTSTRAP_TENANT_ID });

async function legeAnrufAn(store, ueber = {}) {
  const call = store.createCall(neuerAnruf());
  Object.assign(call, ueber);
  await store.persistCall(call.id);
  return call;
}

async function zweiteInstanz(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

function mitHaengen(runner) {
  const schalter = { haengt: false };
  return {
    schalter,
    runner: {
      withClient: (fn) => (schalter.haengt ? new Promise(() => {}) : runner.withClient(fn)),
    },
  };
}

function mitAusfall(runner) {
  const schalter = { aus: false };
  return {
    schalter,
    runner: {
      withClient: (fn) => (schalter.aus ? Promise.reject(new Error("Datenbank haengt")) : runner.withClient(fn)),
    },
  };
}

const ids = (liste) => liste.map((call) => call.id).sort();
const anrufUndMandant = ({ id, tenantId }) => ({ id, tenantId });

test("H7c2b3-2: activeCallsFor zaehlt ohne gelesenen Stand nur eigene Anrufe, nicht die Fremdkopie", async () => {
  const { store: a, runner } = await makePgTestStore();
  const fremd = await legeAnrufAn(a);
  const b = await zweiteInstanz(runner);
  const eigen = await legeAnrufAn(b);
  assert.deepEqual(ids(b.activeCallsFor(BOOTSTRAP_TENANT_ID)), [eigen.id]);
  assert.deepEqual(ids(await b.activeCallsForSql(BOOTSTRAP_TENANT_ID)), ids([fremd, eigen]));
});

test("H7c2b3-3: haengt die Datenbank nach einer Lesung, zaehlt activeCallsFor den fremden aktiven Anruf mit dem gelesenen Stand", async () => {
  const { store: a, runner } = await makePgTestStore();
  const ausfall = mitAusfall(runner);
  const b = makePgStore(ausfall.runner);
  await b.init();
  const eigen = await legeAnrufAn(b);
  const fremd = await legeAnrufAn(a, { to: FREMDES_ZIEL });
  assert.deepEqual(ids(b.activeCallsFor(BOOTSTRAP_TENANT_ID)), [eigen.id]);
  await b.activeCallsForSql(BOOTSTRAP_TENANT_ID);
  assert.deepEqual(ids(b.activeCallsFor(BOOTSTRAP_TENANT_ID)), [eigen.id]);
  ausfall.schalter.aus = true;
  await assert.rejects(b.activeCallsForSql(BOOTSTRAP_TENANT_ID));
  assert.deepEqual(ids(b.activeCallsFor(BOOTSTRAP_TENANT_ID)), ids([fremd, eigen]));
  assert.equal(b.activeCallsFor(BOOTSTRAP_TENANT_ID).find((call) => call.id === fremd.id).to, FREMDES_ZIEL);
});

test("H7c2b3-9: nach einer erfolgreichen Lesung zaehlt activeCallsFor einen von der anderen Instanz beendeten Anruf nicht mehr", async () => {
  const { store: a, db, runner } = await makePgTestStore();
  const b = await zweiteInstanz(runner);
  const fremd = await legeAnrufAn(a);
  assert.deepEqual(ids(await b.activeCallsForSql(BOOTSTRAP_TENANT_ID)), [fremd.id]);
  await db.query(BEENDEN_SQL, [fremd.id]);
  assert.deepEqual(ids(await b.activeCallsForSql(BOOTSTRAP_TENANT_ID)), []);
  assert.deepEqual(b.activeCallsFor(BOOTSTRAP_TENANT_ID), []);
});

test("H7c2b3-4: ein selbst angelegter Anruf kommt aus leseCall und activeCallsFor unveraendert, und endet er hier, zaehlt ihn auch ein alter Stand nicht mehr", async () => {
  const { store: a, runner } = await makePgTestStore();
  const b = await zweiteInstanz(runner);
  const eigen = await legeAnrufAn(b);
  await a.activeCallsForSql(BOOTSTRAP_TENANT_ID);
  await b.activeCallsForSql(BOOTSTRAP_TENANT_ID);
  const gelesen = await b.leseCall(eigen.id);
  assert.deepEqual({ id: gelesen.id, status: gelesen.status }, { id: eigen.id, status: eigen.status });
  assert.deepEqual(ids(b.activeCallsFor(BOOTSTRAP_TENANT_ID)), [eigen.id]);
  await b.endCallRecord(eigen.id);
  assert.deepEqual(b.activeCallsFor(BOOTSTRAP_TENANT_ID), []);
});

test("H7c2b3-5: ein angehaengter Anruf einer anderen Instanz zaehlt nicht als eigener, leseCall liefert ihn", async () => {
  const { store: a, runner } = await makePgTestStore();
  const fremd = await legeAnrufAn(a);
  const b = await zweiteInstanz(runner);
  const angehaengt = await b.leseCall(fremd.id);
  assert.equal(angehaengt.id, fremd.id);
  const erneut = await b.leseCall(fremd.id);
  assert.deepEqual({ id: erneut.id, status: erneut.status }, { id: angehaengt.id, status: angehaengt.status });
  assert.deepEqual(b.activeCallsFor(BOOTSTRAP_TENANT_ID), []);
});

test("H7c2b3-6: der gemerkte Stand gilt nur fuer den Mandanten, dessen Lesung er war", async () => {
  const { store: a, runner } = await makePgTestStore();
  const ausfall = mitAusfall(runner);
  const b = makePgStore(ausfall.runner);
  await b.init();
  const fremd = await legeAnrufAn(a);
  await b.activeCallsForSql(BOOTSTRAP_TENANT_ID);
  ausfall.schalter.aus = true;
  await assert.rejects(b.activeCallsForSql(BOOTSTRAP_TENANT_ID));
  assert.deepEqual(b.activeCallsFor("tenant_ohne_anrufe"), []);
  assert.deepEqual(ids(b.activeCallsFor(BOOTSTRAP_TENANT_ID)), [fremd.id]);
});

test("H7c2b3-7: ein Neustart verwirft den gemerkten Stand, danach zaehlt activeCallsFor bei einem Lesefehler wieder nur eigene Anrufe", async () => {
  const { store: a, runner } = await makePgTestStore();
  const ausfall = mitAusfall(runner);
  const b = makePgStore(ausfall.runner);
  await b.init();
  await legeAnrufAn(a);
  await b.activeCallsForSql(BOOTSTRAP_TENANT_ID);
  await b.init();
  ausfall.schalter.aus = true;
  await assert.rejects(b.activeCallsForSql(BOOTSTRAP_TENANT_ID));
  assert.deepEqual(b.activeCallsFor(BOOTSTRAP_TENANT_ID), []);
});

test("H7c2b3-10: haengt eine Lesung und gelingt eine zweite, zaehlt activeCallsFor weiter den fremden Anruf des gemerkten Stands", async () => {
  const { store: a, runner } = await makePgTestStore();
  const haengen = mitHaengen(runner);
  const b = makePgStore(haengen.runner);
  await b.init();
  const fremd = await legeAnrufAn(a);
  await b.activeCallsForSql(BOOTSTRAP_TENANT_ID);
  haengen.schalter.haengt = true;
  b.activeCallsForSql(BOOTSTRAP_TENANT_ID);
  haengen.schalter.haengt = false;
  assert.deepEqual(ids(await b.activeCallsForSql(BOOTSTRAP_TENANT_ID)), [fremd.id]);
  assert.deepEqual(ids(b.activeCallsFor(BOOTSTRAP_TENANT_ID)), [fremd.id]);
});

test("H7c2b3-11: der Reserve-Lauf dieser Instanz gibt fuer einen von der anderen Instanz beendeten Anruf nur Anruf und Mandant frei, nicht die veraltete Fremdkopie", async () => {
  const { store: a, db, runner } = await makePgTestStore();
  const fremd = await legeAnrufAn(a, { reserveCents: 40 });
  const b = await zweiteInstanz(runner);
  await db.query(BEENDEN_SQL, [fremd.id]);
  const treffer = { callId: fremd.id, tenantId: BOOTSTRAP_TENANT_ID, faelligAt: new Date(Date.now() - 60_000).toISOString(), versuche: 0 };
  const freigegeben = [];
  const lauf = makeFristenLauf({
    store: {
      leseCallUngebunden: b.leseCallUngebunden,
      anrufHierBewacht: b.anrufHierBewacht,
      faelligeFristen: async () => [treffer],
      setzeReserveFrist: async () => {},
    },
    beende: async () => {},
    limitJeMandant: 5,
    leaseMs: 15_000,
    reserve: { freigeben: async (call) => freigegeben.push(call) },
  });
  assert.deepEqual(await lauf.reserveTakt(), { beendet: 1, offen: 0, gelesen: true });
  assert.equal(freigegeben.length, 1);
  assert.deepEqual(anrufUndMandant(freigegeben[0]), { id: fremd.id, tenantId: BOOTSTRAP_TENANT_ID });
});

test("H7c2b3-12: nach einer gescheiterten und einer folgenden gelungenen Lesung zaehlt activeCallsFor einen von der anderen Instanz beendeten Anruf nicht mehr", async () => {
  const { store: a, db, runner } = await makePgTestStore();
  const ausfall = mitAusfall(runner);
  const b = makePgStore(ausfall.runner);
  await b.init();
  const fremd = await legeAnrufAn(a);
  ausfall.schalter.aus = true;
  await assert.rejects(b.activeCallsForSql(BOOTSTRAP_TENANT_ID));
  ausfall.schalter.aus = false;
  assert.deepEqual(ids(await b.activeCallsForSql(BOOTSTRAP_TENANT_ID)), [fremd.id]);
  await db.query(BEENDEN_SQL, [fremd.id]);
  assert.deepEqual(ids(await b.activeCallsForSql(BOOTSTRAP_TENANT_ID)), []);
  assert.deepEqual(b.activeCallsFor(BOOTSTRAP_TENANT_ID), []);
});

test("H7c2b3-15: nach einer gescheiterten und einer folgenden gelungenen Lesung zaehlt activeCallsFor eine beim Laden gelesene Fremdkopie eines von der anderen Instanz beendeten Anrufs nicht mehr", async () => {
  const { store: a, db, runner } = await makePgTestStore();
  const fremd = await legeAnrufAn(a);
  const ausfall = mitAusfall(runner);
  const b = makePgStore(ausfall.runner);
  await b.init();
  ausfall.schalter.aus = true;
  await assert.rejects(b.activeCallsForSql(BOOTSTRAP_TENANT_ID));
  ausfall.schalter.aus = false;
  assert.deepEqual(ids(await b.activeCallsForSql(BOOTSTRAP_TENANT_ID)), [fremd.id]);
  await db.query(BEENDEN_SQL, [fremd.id]);
  await b.activeCallsForSql(BOOTSTRAP_TENANT_ID);
  assert.deepEqual(b.activeCallsFor(BOOTSTRAP_TENANT_ID), []);
});

test("H7c2b3-14: Geld-Wache und Reserve-Freigabe dieser Instanz beenden einen laufenden Anruf der anderen Instanz nicht mit der Fremdkopie", async () => {
  const { store: a, runner } = await makePgTestStore();
  const fremd = await legeAnrufAn(a, { reserveCents: 40, twilioSid: ANBIETER_ID });
  const b = await zweiteInstanz(runner);
  const beendet = [];
  const freigegeben = [];
  const treffer = { callId: fremd.id, tenantId: BOOTSTRAP_TENANT_ID, faelligAt: new Date(Date.now() - 60_000).toISOString(), versuche: 0 };
  const lauf = makeFristenLauf({
    store: {
      leseCallUngebunden: b.leseCallUngebunden,
      anrufHierBewacht: b.anrufHierBewacht,
      attachActiveCall: b.attachActiveCall,
      faelligeFristen: async () => [treffer],
      setzeGeldFrist: async () => {},
      setzeReserveFrist: async () => {},
    },
    beende: async () => {},
    limitJeMandant: 5,
    leaseMs: 15_000,
    geld: { blockingAxisFor: async () => false, jetzt: () => Date.now(), intervalMs: 15_000, beende: async (call) => beendet.push(call) },
    reserve: { freigeben: async (call) => freigegeben.push(call) },
  });
  assert.deepEqual(await lauf.geldTakt(), { beendet: 0, offen: 0, gelesen: true });
  assert.deepEqual(beendet, []);
  assert.deepEqual(await lauf.reserveTakt(), { beendet: 1, offen: 0, gelesen: true });
  assert.equal(freigegeben.length, 1);
  assert.deepEqual(anrufUndMandant(freigegeben[0]), { id: fremd.id, tenantId: BOOTSTRAP_TENANT_ID });
});
