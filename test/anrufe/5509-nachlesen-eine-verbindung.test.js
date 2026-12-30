import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_5509_kunde";
const ZIEL = "+4915112345509";
const ABSENDER = "+4930555005509";
const UNBEKANNT = "call_5509_unbekannt";
const GELESENE_ZEILE = "FROM call WHERE";
const ZEITGRENZE_MS = 120_000;

const setzeKontext = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

function stoerbarerRunner(db, fehler) {
  const client = {
    query: (text, params) => {
      if (fehler.haengt && text.includes(GELESENE_ZEILE)) {
        fehler.haengt.resolve();
        return new Promise(() => {});
      }
      if (fehler.an && text.includes(GELESENE_ZEILE)) throw new Error("lesen-ausgefallen-5509");
      return db.query(text, params);
    },
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

async function zweiInstanzen() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const roh = { withClient: (fn) => fn({ query: (t, p) => db.query(t, p), exec: (s) => db.exec(s) }) };
  const a = makePgStore(roh);
  await a.init();
  await setzeKontext(db, KUNDE);
  await db.query(`INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)`, [KUNDE]);
  const fehler = { an: false };
  const b = makePgStore(stoerbarerRunner(db, fehler));
  await b.init();
  const call = a.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: KUNDE, provider: "telnyx" });
  await a.persistCall(call.id);
  return { a, b, call, fehler };
}

const transkriptTexte = async (instanz, callId) => (await instanz.leseCallUngebunden(callId)).transcript.map(({ text }) => text);

test("NACHLESEN-1: ergänzt Instanz B das Transkript eines Anrufs von Instanz A, lesen danach beide die neue Zeile", async () => {
  const { a, b, call } = await zweiInstanzen();
  await b.addTranscript(call.id, "agent", "Hallo");
  assert.deepEqual(await transkriptTexte(b, call.id), ["Hallo"]);
  assert.deepEqual(await transkriptTexte(a, call.id), ["Hallo"]);
});

test("NACHLESEN-2: löscht Instanz B das Transkript eines Anrufs von Instanz A, ist es danach auf beiden leer", async () => {
  const { a, b, call } = await zweiInstanzen();
  await a.addTranscript(call.id, "agent", "Geheim");
  assert.deepEqual(await transkriptTexte(b, call.id), ["Geheim"]);
  await b.purgeTranscript(call.id);
  assert.deepEqual(await transkriptTexte(b, call.id), []);
  assert.deepEqual(await transkriptTexte(a, call.id), []);
});

test("NACHLESEN-3: ein unbekannter Anruf ergibt null, und das Löschen seines Transkripts lässt andere Anrufe unberührt", async () => {
  const { a, b, call } = await zweiInstanzen();
  await a.addTranscript(call.id, "agent", "Hallo");
  await b.purgeTranscript(UNBEKANNT);
  assert.equal(await b.leseCall(UNBEKANNT), null);
  assert.deepEqual(await transkriptTexte(b, call.id), ["Hallo"]);
});

test("NACHLESEN-4: ein Lesefehler wird weitergereicht und die Zeile bleibt unabgerechnet", async () => {
  const { b, call, fehler } = await zweiInstanzen();
  fehler.an = true;
  const meldung = console.error;
  console.error = () => {};
  try {
    await assert.rejects(b.markBilled(call.id), /lesen-ausgefallen-5509/);
  } finally {
    console.error = meldung;
  }
  fehler.an = false;
  assert.equal((await b.leseCall(call.id)).billedAt ?? null, null);
});

test("NACHLESEN-5: eine haengende Nachlesung ueber den Client der Schlange bricht nach der Zugriffsfrist ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { b, call, fehler } = await zweiInstanzen();
  t.mock.method(console, "error", () => {});
  fehler.haengt = Promise.withResolvers();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let stand = "offen";
  b.markBilled(call.id).then(
    () => {
      stand = "abgerechnet";
    },
    (abbruch) => {
      stand = abbruch.message;
    },
  );
  await fehler.haengt.promise;
  t.mock.timers.tick(config.store.webhookZustellungZugriffFristMs - 1);
  await new Promise((weiter) => setImmediate(weiter));
  assert.equal(stand, "offen", "1 ms vor Ablauf der Zugriffsfrist");
  t.mock.timers.tick(1);
  await new Promise((weiter) => setImmediate(weiter));
  assert.equal(stand, "webhook_zustellung: Zugriffsfrist abgelaufen", "bei Ablauf der Zugriffsfrist");
});
