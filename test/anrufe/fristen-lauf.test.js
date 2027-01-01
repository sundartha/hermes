import { test } from "node:test";
import assert from "node:assert/strict";
import { makeFristenLauf } from "../../src/anrufe/eingang.ts";

const TAKT_MS = 15000;
const LIMIT = 5;
const ANRUF = "call_fl";

function makeBetrieb() {
  const betrieb = {
    status: "active",
    faelligAb: 0,
    uhr: 0,
    leaseBis: 0,
    versuche: 0,
    beendet: [],
    beendenScheitert: false,
    lesenScheitert: false,
  };
  const spiegel = new Map();
  const store = {
    faelligeFristen: async (anfrage) => {
      if (betrieb.lesenScheitert) throw new Error("db nicht erreichbar");
      const faellig = anfrage.art === "hoechstdauer" && betrieb.status === "active" && betrieb.uhr >= betrieb.faelligAb && betrieb.leaseBis <= betrieb.uhr;
      if (!faellig) return [];
      betrieb.leaseBis = betrieb.uhr + anfrage.leaseMs;
      betrieb.versuche += 1;
      return [{ callId: ANRUF, tenantId: "tenant_fl", faelligAt: "x", versuche: betrieb.versuche }];
    },
    attachActiveCall: async (id) => {
      if (betrieb.status !== "active") return null;
      if (!spiegel.has(id)) spiegel.set(id, { id, status: "active", twilioSid: "CA_fl" });
      return spiegel.get(id);
    },
    anrufHierBewacht: (id) => spiegel.get(id)?.status === "active",
  };
  const beende = async (call) => {
    if (betrieb.beendenScheitert) throw new Error("db weg");
    betrieb.beendet.push(call.id);
    betrieb.status = "failed";
    spiegel.get(call.id).status = "failed";
  };
  const lauf = () => makeFristenLauf({ store, beende, limitJeMandant: LIMIT, leaseMs: TAKT_MS });
  return { betrieb, store, lauf, spiegel };
}

test("Fristenlauf: vor Ablauf der Hoechstdauer laeuft der Anruf weiter, danach wird er genau einmal beendet", async () => {
  const { betrieb, lauf } = makeBetrieb();
  const fristen = lauf();
  betrieb.faelligAb = 1;

  await fristen.takt();
  assert.deepEqual(betrieb.beendet, []);

  betrieb.uhr = 1;
  await fristen.takt();
  assert.deepEqual(betrieb.beendet, [ANRUF]);

  betrieb.uhr += TAKT_MS;
  await fristen.takt();
  assert.deepEqual(betrieb.beendet, [ANRUF]);
});

test("Fristenlauf: war die Zeile in der Datenbank schon beendet, wird nichts beendet", async () => {
  const { betrieb, store } = makeBetrieb();
  const faellig = [{ callId: ANRUF, tenantId: "tenant_fl", faelligAt: "x", versuche: 1 }];
  betrieb.status = "completed";
  const lauf = makeFristenLauf({
    store: { ...store, faelligeFristen: async () => faellig },
    beende: async (call) => betrieb.beendet.push(call.id),
    limitJeMandant: LIMIT,
    leaseMs: TAKT_MS,
  });
  assert.deepEqual(await lauf.takt(), { beendet: 0, offen: 0, gelesen: true });
  assert.deepEqual(betrieb.beendet, []);
});

test("Fristenlauf: liefert die Uebernahme einen nicht mehr aktiven Anruf, wird er nicht beendet", async () => {
  const { betrieb, store } = makeBetrieb();
  const lauf = makeFristenLauf({
    store: {
      ...store,
      faelligeFristen: async () => [{ callId: ANRUF, tenantId: "tenant_fl", faelligAt: "x", versuche: 1 }],
      attachActiveCall: async () => ({ id: ANRUF, status: "completed" }),
    },
    beende: async (call) => betrieb.beendet.push(call.id),
    limitJeMandant: LIMIT,
    leaseMs: TAKT_MS,
  });
  assert.deepEqual(await lauf.takt(), { beendet: 0, offen: 0, gelesen: true });
  assert.deepEqual(betrieb.beendet, []);
});

test("Fristenlauf: scheitert das Beenden dreimal, versucht es jeder weitere Takt erneut, bis der Anruf beendet ist", async (t) => {
  t.mock.method(console, "error", () => {});
  const { betrieb, lauf } = makeBetrieb();
  const fristen = lauf();
  betrieb.beendenScheitert = true;
  for (const nummer of [1, 2, 3]) {
    betrieb.uhr = nummer * TAKT_MS;
    await fristen.takt();
  }
  assert.deepEqual(betrieb.beendet, []);

  betrieb.beendenScheitert = false;
  betrieb.uhr += TAKT_MS;
  await fristen.takt();
  assert.deepEqual(betrieb.beendet, [ANRUF]);
});

test("Fristenlauf: sind die faelligen Fristen einmal nicht lesbar, beendet der naechste Takt den faelligen Anruf", async (t) => {
  t.mock.method(console, "error", () => {});
  const { betrieb, lauf } = makeBetrieb();
  const fristen = lauf();
  betrieb.lesenScheitert = true;
  await fristen.takt();
  assert.deepEqual(betrieb.beendet, []);

  betrieb.lesenScheitert = false;
  await fristen.takt();
  assert.deepEqual(betrieb.beendet, [ANRUF]);
});

test("Fristenlauf: laeuft der Anruf nach dem ersten Beenden noch, beendet ihn der naechste Takt", async () => {
  const { betrieb, store, spiegel } = makeBetrieb();
  const lauf = makeFristenLauf({
    store,
    beende: async (call) => {
      if (betrieb.versuche === 2) spiegel.get(call.id).status = "failed";
    },
    limitJeMandant: LIMIT,
    leaseMs: TAKT_MS,
  });
  await lauf.takt();
  assert.equal(spiegel.get(ANRUF).status, "active");

  betrieb.uhr = TAKT_MS;
  await lauf.takt();
  assert.equal(spiegel.get(ANRUF).status, "failed");
});
