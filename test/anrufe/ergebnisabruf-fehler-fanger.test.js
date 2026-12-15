import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { warteBis } from "../pg-helpers.js";
import { baueElMitStore, baueHarness, leererZustand, seedAusgehenderElCall, seedInboundElCall } from "../_iel-inbound-harness.js";

const LAUFZEIT_S = 60;
const ZEITGRENZE_MS = 120_000;
const ZEILE = "[el-outbound] Ergebnisabruf unerwartet gescheitert";

async function beobachte(aufgabe) {
  const zeilen = [];
  const meldungsquelle = new EventEmitter();
  const unbehandelt = [];
  const bisherFehler = console.error;
  const bisherListener = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  const zaehler = (grund) => unbehandelt.push(String(grund));
  process.on("unhandledRejection", zaehler);
  console.error = (...teile) => {
    zeilen.push(teile.map(String).join(" "));
    meldungsquelle.emit("aenderung");
  };
  try {
    await aufgabe(zeilen, meldungsquelle);
  } finally {
    console.error = bisherFehler;
    process.off("unhandledRejection", zaehler);
    for (const listener of bisherListener) process.on("unhandledRejection", listener);
  }
  return { zeilen, unbehandelt };
}

const meldungen = (zeilen, callId) => zeilen.filter((z) => z.includes(ZEILE) && z.includes(`call=${callId}`));

test("Der Nachlauf eines beendeten Anrufs meldet einen unerwartet gescheiterten Ergebnisabruf mit Anruf-ID und Meldung, ohne unhandledRejection", { timeout: ZEITGRENZE_MS }, async (t) => {
  const state = leererZustand();
  const call = seedInboundElCall(state, { answeredVorS: LAUFZEIT_S });
  const { store } = baueHarness(state);
  const el = baueElMitStore(store);
  store.leseCall = async () => {
    throw new Error("lesen weg 6174");
  };
  const { zeilen, unbehandelt } = await beobachte(async (laufend, meldungsquelle) => {
    await el.startInboundNachlauf(call.id);
    await warteBis(t, { quellen: [meldungsquelle] }, () => meldungen(laufend, call.id).length > 0);
  });
  assert.deepEqual(unbehandelt, []);
  assert.equal(meldungen(zeilen, call.id).length, 1, zeilen.join("\n"));
  assert.ok(meldungen(zeilen, call.id)[0].endsWith("lesen weg 6174"), zeilen.join("\n"));
});

test("Im Abfragetakt meldet ein gescheiterter Ergebnisabruf eine Zeile je Takt, ohne unhandledRejection, und der nächste Takt läuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const state = leererZustand();
  const call = seedAusgehenderElCall(state, { answeredVorS: LAUFZEIT_S, mitGespraech: true });
  const { store } = baueHarness(state);
  const el = baueElMitStore(store);
  const lesen = store.leseCall;
  let lesungen = 0;
  store.leseCall = async (id) => {
    lesungen += 1;
    if (lesungen % 2 === 0) throw new Error("takt weg 6174");
    return lesen(id);
  };
  const { zeilen, unbehandelt } = await beobachte(async (laufend, meldungsquelle) => {
    await el.abfrageDurchLauf(call.id);
    await warteBis(t, { quellen: [meldungsquelle] }, () => meldungen(laufend, call.id).length === 1);
    await el.abfrageDurchLauf(call.id);
    await warteBis(t, { quellen: [meldungsquelle] }, () => meldungen(laufend, call.id).length === 2);
  });
  assert.deepEqual(unbehandelt, []);
  assert.equal(meldungen(zeilen, call.id).length, 2, zeilen.join("\n"));
  assert.ok(meldungen(zeilen, call.id).every((z) => z.endsWith("takt weg 6174")), zeilen.join("\n"));
});

test("Scheitert der Ergebnisabruf ohne Fehlerobjekt, steht die Zeile ohne Meldung und es gibt keine unhandledRejection", { timeout: ZEITGRENZE_MS }, async (t) => {
  const state = leererZustand();
  const call = seedInboundElCall(state, { answeredVorS: LAUFZEIT_S });
  const { store } = baueHarness(state);
  const el = baueElMitStore(store);
  store.leseCall = () => Promise.reject(null);
  const { zeilen, unbehandelt } = await beobachte(async (laufend, meldungsquelle) => {
    await el.startInboundNachlauf(call.id);
    await warteBis(t, { quellen: [meldungsquelle] }, () => meldungen(laufend, call.id).length > 0);
  });
  assert.deepEqual(unbehandelt, []);
  assert.equal(meldungen(zeilen, call.id).length, 1, zeilen.join("\n"));
});
