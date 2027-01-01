import { test } from "node:test";
import assert from "node:assert/strict";
import { billThunk } from "../../src/anrufe/eingang.ts";
import * as utils from "../../src/utils/eingang.ts";
import { neueAbrechnungsverfolgung } from "../helpers/abrechnungsverfolgung.js";

const ZEITGRENZE_MS = 120_000;
const endeGespeichert = () => ({ status: "completed" });

test("Wer auf die offene Arbeit wartet, wartet auch auf eine angestossene Abrechnung, bis sie fertig ist", async () => {
  const { promise: abgerechnet, resolve: abrechnungFertig } = Promise.withResolvers();
  await neueAbrechnungsverfolgung().terminateAndBillCall({ persistEnd: endeGespeichert, bill: () => abgerechnet });

  let fertig = false;
  const ende = utils.offeneArbeitAbwarten().then(() => {
    fertig = true;
  });
  await new Promise((weiter) => setImmediate(weiter));
  assert.equal(fertig, false, "die Abrechnung laeuft noch");

  abrechnungFertig();
  await ende;
});

test("hangUp wird VOLLSTAENDIG abgewartet, BEVOR bill (Buchung/Summary/SMS) angestossen wird", { timeout: ZEITGRENZE_MS }, async () => {
  const order = [];
  const begonnen = Promise.withResolvers();
  const aufgelegt = Promise.withResolvers();
  const ende = neueAbrechnungsverfolgung().terminateAndBillCall({
    persistEnd: () => order.push("persistEnd"),
    hangUp: async () => {
      order.push("hangUp-start");
      begonnen.resolve();
      await aufgelegt.promise;
      order.push("hangUp-end");
    },
    bill: () => order.push("bill-start"),
  });
  await begonnen.promise;
  await new Promise((weiter) => setImmediate(weiter));
  assert.deepEqual(order, ["persistEnd", "hangUp-start"], "solange das Auflegen laeuft, beginnt keine Abrechnung");
  aufgelegt.resolve();
  await ende;
  assert.deepEqual(
    order,
    ["persistEnd", "hangUp-start", "hangUp-end", "bill-start"],
    "bill darf erst NACH dem vollstaendig abgewarteten hangUp starten - nie davor/parallel",
  );
});

test("bill wird NICHT awaited (fire-and-forget): terminateAndBillCall loest auf, ohne auf das Ende von bill zu warten", { timeout: ZEITGRENZE_MS }, async () => {
  const order = [];
  const verfolgung = neueAbrechnungsverfolgung();
  const begonnen = Promise.withResolvers();
  const abgerechnet = Promise.withResolvers();
  const ende = verfolgung
    .terminateAndBillCall({
      persistEnd: endeGespeichert,
      hangUp: async () => order.push("hangUp"),
      bill: async () => {
        order.push("bill-start");
        begonnen.resolve();
        await abgerechnet.promise;
        order.push("bill-end");
      },
    })
    .then(() => order.push("zurueckgekehrt"));
  await begonnen.promise;
  await new Promise((weiter) => setImmediate(weiter));
  assert.deepEqual(order, ["hangUp", "bill-start", "zurueckgekehrt"], "terminateAndBillCall ist zurueck, waehrend die Abrechnung noch laeuft");
  abgerechnet.resolve();
  await ende;
  await verfolgung.warteAufOffeneAbrechnungen();
  assert.deepEqual(order, ["hangUp", "bill-start", "zurueckgekehrt", "bill-end"]);
});

test("das Warten auf offene Abrechnungen kehrt erst zurueck, wenn die eigene laufende Abrechnung fertig ist, eine andere Verfolgung wartet nicht mit", { timeout: ZEITGRENZE_MS }, async () => {
  const verfolgung = neueAbrechnungsverfolgung();
  const abrechnung = Promise.withResolvers();
  const ablauf = [];
  await verfolgung.terminateAndBillCall({
    persistEnd: endeGespeichert,
    bill: () => abrechnung.promise.then(() => ablauf.push("abgerechnet")),
    callId: "call_verfolgt",
  });
  await neueAbrechnungsverfolgung().warteAufOffeneAbrechnungen();
  const gewartet = verfolgung.warteAufOffeneAbrechnungen().then(() => ablauf.push("gewartet"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(ablauf, [], "solange die Abrechnung laeuft, kehrt das Warten nicht zurueck");
  abrechnung.resolve();
  await gewartet;
  assert.deepEqual(ablauf, ["abgerechnet", "gewartet"]);
});

test("Scheitert die Abrechnung, ist der Anruf trotzdem beendet und aufgelegt, und das Warten auf offene Abrechnungen kehrt zurueck", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  const order = [];
  const verfolgung = neueAbrechnungsverfolgung();
  await verfolgung.terminateAndBillCall({
    persistEnd: () => order.push("persistEnd"),
    hangUp: async () => order.push("hangUp"),
    bill: async () => {
      order.push("bill");
      throw new Error("kasse zu");
    },
  });
  await verfolgung.warteAufOffeneAbrechnungen();
  assert.deepEqual(order, ["persistEnd", "hangUp", "bill"]);
});

test("hangUp-Fehler wird geschluckt (onHangUpError statt Exception) - bill laeuft trotzdem", async () => {
  const order = [];
  const errors = [];
  await neueAbrechnungsverfolgung().terminateAndBillCall({
    persistEnd: () => order.push("persistEnd"),
    hangUp: async () => {
      throw new Error("provider-timeout");
    },
    bill: () => order.push("bill"),
    onHangUpError: (e) => errors.push(e.message),
  });
  assert.deepEqual(order, ["persistEnd", "bill"], "bill laeuft trotz gescheitertem Hangup (best-effort)");
  assert.deepEqual(errors, ["provider-timeout"]);
});

test("ohne hangUp-Thunk (z.B. fehlender providerCallSid) wird nur persistiert+gebucht, kein Crash", async () => {
  const order = [];
  await neueAbrechnungsverfolgung().terminateAndBillCall({
    persistEnd: () => order.push("persistEnd"),
    hangUp: null,
    bill: () => order.push("bill"),
  });
  assert.deepEqual(order, ["persistEnd", "bill"]);
});

test("terminateAndBillCall wirft TypeError VOR jedem Seiteneffekt, wenn bill fehlt oder kein Function ist", async () => {
  for (const badBill of [undefined, null, "not-a-function", 42]) {
    const order = [];
    await assert.rejects(
      () =>
        neueAbrechnungsverfolgung().terminateAndBillCall({
          persistEnd: () => order.push("persistEnd"),
          hangUp: null,
          bill: badBill,
        }),
      TypeError,
    );
    assert.deepEqual(order, [], "persistEnd darf VOR dem Guard-Throw nicht laufen (fail-fast)");
  }
});

test("billThunk liest den Call bei JEDEM Aufruf des Thunks frisch (nicht einmalig beim Erzeugen)", async () => {
  const calls = { "call-1": { id: "call-1", status: "active" } };
  const store = { leseCallUngebunden: async (callId) => calls[callId] };
  const finishCallArgs = [];
  const thunk = billThunk((call) => finishCallArgs.push(call), store, "call-1");
  calls["call-1"] = { id: "call-1", status: "completed", billedAt: "2026-07-15T00:00:00.000Z" };
  await thunk();
  assert.equal(
    finishCallArgs[0],
    calls["call-1"],
    "abgerechnet wird der Anruf, wie er beim Abrechnen gespeichert ist, nicht wie er beim Erzeugen war",
  );
});

test("ein Fehler beim Ende-Schreiben verhindert das Auflegen nicht, bill laeuft nicht und der Fehler wird weitergeworfen", async () => {
  const order = [];
  await assert.rejects(
    neueAbrechnungsverfolgung().terminateAndBillCall({
      persistEnd: async () => {
        throw new Error("db weg");
      },
      hangUp: async () => order.push("hangUp"),
      bill: () => order.push("bill"),
    }),
    /db weg/,
  );
  assert.deepEqual(order, ["hangUp"]);
});

test("ein Fehler beim Ende-Schreiben und ein gescheitertes Auflegen melden das Auflegen und werfen den Schreibfehler", async () => {
  const errors = [];
  await assert.rejects(
    neueAbrechnungsverfolgung().terminateAndBillCall({
      persistEnd: async () => {
        throw new Error("db weg");
      },
      hangUp: async () => {
        throw new Error("provider-timeout");
      },
      bill: () => {},
      onHangUpError: (e) => errors.push(e.message),
    }),
    /db weg/,
  );
  assert.deepEqual(errors, ["provider-timeout"]);
});

test("ein gescheitertes Auflegen ohne onHangUpError bricht das Beenden nicht ab und bill laeuft", async () => {
  const order = [];
  await neueAbrechnungsverfolgung().terminateAndBillCall({
    persistEnd: () => order.push("persistEnd"),
    hangUp: async () => {
      throw new Error("provider-timeout");
    },
    bill: () => order.push("bill"),
  });
  assert.deepEqual(order, ["persistEnd", "bill"]);
});
