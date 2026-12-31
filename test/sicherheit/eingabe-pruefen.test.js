import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { pruefeAbfrage, pruefeKoerper } from "../../src/utils/eingabe-pruefen.ts";

const HTTP_BAD_REQUEST = 400;
const SCHEMA = z.object({ session_id: z.string().min(1) });

function antwort() {
  const res = { gesendet: null };
  res.status = (code) => {
    res.code = code;
    return res;
  };
  res.json = (nutzlast) => {
    res.gesendet = nutzlast;
    return res;
  };
  return res;
}

const ABGELEHNT = [
  ["ohne session_id", {}],
  ["mit leerer session_id", { session_id: "" }],
  ["mit einer Zahl als session_id", { session_id: 5 }],
  ["mit null als session_id", { session_id: null }],
  ["mit einer Liste als session_id", { session_id: ["a", "b"] }],
  ["mit einem Objekt als session_id", { session_id: { a: 1 } }],
  ["als Text statt Objekt", "text"],
  ["als null statt Objekt", null],
];

const PRUEFER = [
  ["pruefeAbfrage", pruefeAbfrage],
  ["pruefeKoerper", pruefeKoerper],
];

const MELDUNGEN = [
  ["ohne eigene Meldung", { schema: SCHEMA }, "invalid_body"],
  ["mit eigener Meldung", { schema: SCHEMA, meldung: "session_id ist Pflicht" }, "session_id ist Pflicht"],
];

for (const [name, pruefe] of PRUEFER) {
  for (const [art, regel, fehler] of MELDUNGEN) {
    for (const [fall, eingabe] of ABGELEHNT) {
      test(`${name} ${art}: eine Eingabe ${fall} wird mit 400 ${fehler} abgelehnt`, () => {
        const res = antwort();
        assert.equal(pruefe(res, regel, eingabe), undefined);
        assert.equal(res.code, HTTP_BAD_REQUEST);
        assert.deepEqual(res.gesendet, { error: fehler });
      });
    }

    test(`${name} ${art}: eine gültige Eingabe wird angenommen, und es geht keine Antwort hinaus`, () => {
      const res = antwort();
      assert.deepEqual(pruefe(res, regel, { session_id: "cs_1" }), { session_id: "cs_1" });
      assert.equal(res.code, undefined);
      assert.equal(res.gesendet, null);
    });
  }
}
