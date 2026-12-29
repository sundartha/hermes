import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

const KONFIG = { ziele: ["http://z"], tokens: ["t"], webhooks: { gueltig: [], ungueltig: [] }, appSub: "s", appEmail: "e" };
const ANTWORT = {
  status: 200,
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { isError: false, structuredContent: { call_id: "c1", status: "completed" } } }),
  timings: { duration: 1 },
  cookies: {},
};
const DEUTSCHE_MOBILNUMMER = /^\+49151\d{8}$/;

globalThis.__k6 = { antwort: null, zaehler: [], exec: { scenario: { name: "anruf" }, vu: { idInTest: 1, iterationInScenario: 0 } } };
globalThis.__ENV = { LAST_KONFIG: "k", LAST_ERGEBNIS: "e" };
globalThis.open = () => JSON.stringify(KONFIG);
register("./k6-module-attrappe.mjs", import.meta.url);
const ablaeufe = await import("../../scripts/last/ablaeufe.js");

function gewaehlteNummer({ nutzer, lauf }) {
  const anfragen = [];
  Object.assign(globalThis.__k6.exec.vu, { idInTest: nutzer, iterationInScenario: lauf });
  globalThis.__k6.antwort = (_methode, _url, koerper) => {
    anfragen.push(JSON.parse(koerper).params);
    return ANTWORT;
  };
  ablaeufe.anruf();
  return anfragen.find((anfrage) => anfrage.name === "place_call").arguments.to;
}

for (const nutzer of [1, 3, 10, 100]) {
  test(`Der Lasttest ruft als Nutzer ${nutzer} eine vollständige deutsche Mobilnummer an`, () => {
    assert.match(gewaehlteNummer({ nutzer, lauf: 0 }), DEUTSCHE_MOBILNUMMER);
  });
}

test("Der Lasttest ruft für jeden Nutzer und jeden Lauf eine andere Nummer an", () => {
  const nummern = [
    { nutzer: 1, lauf: 0 },
    { nutzer: 1, lauf: 1 },
    { nutzer: 1, lauf: 10 },
    { nutzer: 10, lauf: 0 },
    { nutzer: 10, lauf: 1 },
    { nutzer: 100, lauf: 0 },
    { nutzer: 100, lauf: 1 },
  ].map(gewaehlteNummer);
  assert.deepEqual([...new Set(nummern)], nummern);
});
