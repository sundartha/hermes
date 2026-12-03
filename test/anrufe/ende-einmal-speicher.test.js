import assert from "node:assert/strict";
import { test } from "node:test";

import { beanspruchtesEnde } from "../../src/telephony/ende-anspruch.ts";
import { BOOTSTRAP_TENANT_ID, makePgStore, makePgTestStore } from "../pg-helpers.js";

async function instanz(runner) {
  const store = makePgStore(runner);
  await store.init();
  return store;
}

async function neuerAnruf(store) {
  const call = store.createCall({ direction: "outbound", from: "+4915112345678", to: "+4915112399001", tenantId: BOOTSTRAP_TENANT_ID });
  await store.persistCall(call.id);
  return call;
}

const zeile = async (db, callId) => (await db.query("SELECT status, failure_reason FROM call WHERE id = $1", [callId])).rows[0];

test("Beenden einmal: von zwei Instanzen, die den Anruf als aktiv im Spiegel haben, gewinnt die erste, die zweite meldet verloren und aendert die Zeile nicht", async () => {
  const { db, runner } = await makePgTestStore();
  const a = await instanz(runner);
  const b = await instanz(runner);
  const call = await neuerAnruf(a);
  await b.leseCall(call.id);
  assert.equal(await a.beendeAnrufEinmal(call.id, "completed"), true);
  assert.equal(await b.beendeAnrufEinmal(call.id, "failed"), false);
  assert.deepEqual(await zeile(db, call.id), { status: "completed", failure_reason: null });
});

test("Beenden einmal: ein zweiter Aufruf auf derselben Instanz und ein unbekannter Anruf melden verloren", async () => {
  const { runner } = await makePgTestStore();
  const a = await instanz(runner);
  const call = await neuerAnruf(a);
  assert.equal(await a.beendeAnrufEinmal(call.id), true);
  assert.equal(await a.beendeAnrufEinmal(call.id), false);
  assert.equal(await a.beendeAnrufEinmal("call_gibt_es_nicht"), false);
});

function speicher({ gewinnt }) {
  const aufrufe = [];
  return {
    aufrufe,
    beendeAnrufEinmal: async (callId, status) => {
      aufrufe.push(["ende", callId, status]);
      return gewinnt;
    },
    recordFailureReason: async (callId, grund) => {
      aufrufe.push(["grund", callId, grund]);
    },
  };
}

const FAELLE = [
  { name: "Gewinner schreibt den Grund, meldet und legt auf", gewinnt: true, nurEinmal: true, grund: "g", aufgelegt: 1, gemeldet: 1, grundAufrufe: [["grund", "c1", "g"]] },
  { name: "Verlierer legt nicht auf, meldet nichts und schreibt keinen Grund", gewinnt: false, nurEinmal: true, grund: "g", aufgelegt: 0, gemeldet: 0, grundAufrufe: [] },
  { name: "Ohne Einmal-Pflicht legt auch der Verlierer auf und schreibt den Grund", gewinnt: false, nurEinmal: false, grund: "g", aufgelegt: 1, gemeldet: 1, grundAufrufe: [["grund", "c1", "g"]] },
];

for (const fall of FAELLE) {
  test(`Beanspruchtes Ende: ${fall.name}`, async () => {
    const store = speicher({ gewinnt: fall.gewinnt });
    let aufgelegt = 0;
    let gemeldet = 0;
    const { ende, auflegen } = beanspruchtesEnde({
      store,
      callId: "c1",
      endstatus: "failed",
      grund: fall.grund,
      nurEinmal: fall.nurEinmal,
      auflegen: async () => {
        aufgelegt += 1;
      },
      beiGewonnen: () => {
        gemeldet += 1;
      },
    });
    await ende();
    await auflegen();
    assert.deepEqual(store.aufrufe[0], ["ende", "c1", "failed"]);
    assert.deepEqual(store.aufrufe.slice(1), fall.grundAufrufe);
    assert.equal(aufgelegt, fall.aufgelegt);
    assert.equal(gemeldet, fall.gemeldet);
  });
}

test("Beanspruchtes Ende: scheitert das Beanspruchen, legt der Aufruf trotzdem auf und der Fehler geht weiter", async () => {
  const store = { beendeAnrufEinmal: async () => { throw new Error("db weg"); }, recordFailureReason: async () => {} };
  let aufgelegt = 0;
  const { ende, auflegen } = beanspruchtesEnde({ store, callId: "c1", endstatus: "failed", grund: null, nurEinmal: true, auflegen: async () => { aufgelegt += 1; } });
  await assert.rejects(ende(), /db weg/);
  await auflegen();
  assert.equal(aufgelegt, 1);
});

test("Beanspruchtes Ende: ohne Auflegen bleibt das Auflegen leer", () => {
  const { auflegen } = beanspruchtesEnde({ store: speicher({ gewinnt: true }), callId: "c1", endstatus: "failed", grund: null, nurEinmal: true, auflegen: null });
  assert.equal(auflegen, null);
});
