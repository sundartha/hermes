import assert from "node:assert/strict";
import { test } from "node:test";

import { errorHandler } from "../../src/utils/middleware.ts";
import { fehlerausgabeVon } from "./fehlerausgabe.js";

function fehlerMitStapel(stapel) {
  const err = new Error("meldung");
  err.stack = stapel;
  return err;
}

for (const [name, wurf] of [
  ["ein Fehler mit Stapel", fehlerMitStapel("Stapeltext")],
  ["ein Fehler ohne Stapel", fehlerMitStapel("")],
  ["ein Text", "text"],
  ["null", null],
  ["undefined", undefined],
  ["ein Objekt mit stack, das kein Fehler ist", { stack: "x" }],
]) {
  test(`Scheitert eine Anfrage und geworfen wurde ${name}, bekommt der Aufrufer 500 und nur die Kennung internal_error`, () => {
    const status = [];
    const antworten = [];
    const res = {
      headersSent: false,
      status(code) {
        status.push(code);
        return { json: (koerper) => antworten.push(koerper) };
      },
    };
    fehlerausgabeVon(() => errorHandler(wurf, {}, res, () => undefined));
    assert.deepEqual(status, [500]);
    assert.deepEqual(antworten, [{ error: "internal_error" }], "der Aufrufer bekommt nur die Kennung, keinen Text des Fehlers");
  });
}
