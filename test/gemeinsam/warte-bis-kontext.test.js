import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { warteBis } from "../pg-helpers.js";

test("warteBis prüft die Bedingung im Kontext des Tests, auch wenn die Meldung aus einer Transaktion von Hermes kommt", async (t) => {
  const kontext = new AsyncLocalStorage();
  const quelle = new EventEmitter();
  const gesehen = [];
  const fertig = kontext.run("Test", () => warteBis(t, { quellen: [quelle] }, () => gesehen.push(kontext.getStore()) === 2));
  await new Promise((weiter) => setImmediate(weiter));
  kontext.run("Transaktion von Hermes", () => quelle.emit("aenderung"));
  await fertig;
  assert.deepEqual(gesehen, ["Test", "Test"]);
});
