import { test, before } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore, oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";
import { ohneZuWarten } from "./speicher-mit-haltestellen.js";

const ZEITGRENZE = { timeout: 120_000 };

let store;
before(async () => {
  ({ speicher: store } = await oeffneFassadeAufTestdatenbank());
});

test("T1: verschachtelter withStoreLock-Aufruf lehnt sofort mit reentrant-Fehler ab", ZEITGRENZE, async () => {
  const nested = store.withStoreLock(() => store.withStoreLock(() => "unerreichbar"));
  await assert.rejects(
    ohneZuWarten(nested, "der verschachtelte withStoreLock kehrt nicht zurück (Deadlock)"),
    /reentrant/i,
    "verschachtelter Aufruf muss reentrant-abgelehnt werden, nicht deadlocken",
  );
});

test("T2: nach gescheitertem verschachteltem Aufruf laeuft ein folgender withStoreLock normal", ZEITGRENZE, async () => {
  await store.withStoreLock(() => store.withStoreLock(() => null)).catch(() => {});
  const result = await ohneZuWarten(
    store.withStoreLock(() => "ok"),
    "der folgende unabhängige withStoreLock kehrt nicht zurück (Deadlock)",
  );
  assert.equal(result, "ok", "der Lock nimmt nach einem reentrant-Fehler weitere Laeufe an (kein Freeze)");
});

test("T3: zwei parallele nicht verschachtelte Aufrufe laufen beide durch und serialisiert", ZEITGRENZE, async () => {
  let active = 0;
  let maxConcurrent = 0;
  const order = [];
  const body = (tag) => async () => {
    active += 1;
    maxConcurrent = Math.max(maxConcurrent, active);
    order.push(`${tag}-start`);
    await Promise.resolve();
    order.push(`${tag}-end`);
    active -= 1;
    return tag;
  };
  const [a, b] = await ohneZuWarten(
    Promise.all([store.withStoreLock(body("A")), store.withStoreLock(body("B"))]),
    "zwei parallele withStoreLock kehren nicht zurück (Deadlock)",
  );
  assert.equal(a, "A", "erster Aufruf liefert sein Ergebnis (kein false-positive-Throw)");
  assert.equal(b, "B", "zweiter Aufruf liefert sein Ergebnis (kein false-positive-Throw)");
  assert.equal(maxConcurrent, 1, "die Bodies laufen serialisiert, nie gleichzeitig");
  assert.deepEqual(
    order,
    ["A-start", "A-end", "B-start", "B-end"],
    "serielle Reihenfolge, kein Interleave zwischen den Bodies",
  );
});

test("T4: Reentrancy wird auch ueber eine await-Schicht hinweg erkannt", ZEITGRENZE, async () => {
  const nested = store.withStoreLock(async () => {
    await Promise.resolve();
    return store.withStoreLock(() => "unerreichbar");
  });
  await assert.rejects(
    ohneZuWarten(nested, "der über await verschachtelte withStoreLock kehrt nicht zurück (Deadlock)"),
    /reentrant/i,
    "auch nach einem await im Body muss der verschachtelte Aufruf reentrant-abgelehnt werden",
  );
});

test("T5: ein haengender Abschnitt im einen Speicher blockiert einen zweiten Speicher nicht", ZEITGRENZE, async () => {
  const { store: zweiter } = await makePgTestStore();
  const { promise: angehalten, resolve: freigeben } = Promise.withResolvers();
  const haengt = store.withStoreLock(() => angehalten);
  try {
    const ergebnis = await ohneZuWarten(
      zweiter.withStoreLock(() => "zweiter frei"),
      "der zweite Speicher wartet auf den haengenden Abschnitt des ersten",
    );
    assert.equal(ergebnis, "zweiter frei");
  } finally {
    freigeben("erster fertig");
  }
  assert.equal(await haengt, "erster fertig");
});
