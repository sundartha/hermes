import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";

const BASIS = {
  ziele: ["http://z"],
  tokens: ["t"],
  webhooks: { gueltig: [{ kopf: {}, koerper: "gueltig" }], ungueltig: [{ kopf: {}, koerper: "ungueltig" }] },
  appSub: "s",
  appEmail: "e",
};

globalThis.__k6 = { antwort: null, zaehler: [], exec: { scenario: { name: "anruf" }, vu: { idInTest: 1, iterationInScenario: 0 } } };
globalThis.__ENV = { LAST_KONFIG: "k", LAST_ERGEBNIS: "e" };
globalThis.open = () => JSON.stringify(BASIS);
register("./k6-module-attrappe.mjs", import.meta.url);
const ablaeufe = await import("../../scripts/last/ablaeufe.js");

const k6 = globalThis.__k6;
const rpc = (strukturiert) => ({
  status: 200,
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, result: { isError: false, structuredContent: strukturiert } }),
  timings: { duration: 1 },
  cookies: {},
});
const ANTWORTEN = {
  place_call: () => rpc({ call_id: "c1", status: "dialing" }),
  get_call_status: () => rpc({ call_id: "c1", status: "completed" }),
  get_call_result: () => rpc({ call_id: "c1", result_summary: "erledigt" }),
};

function anrufAblauf() {
  const anfragen = [];
  k6.zaehler = [];
  k6.antwort = (_methode, _url, koerper) => {
    const nachricht = JSON.parse(koerper);
    anfragen.push(nachricht);
    return ANTWORTEN[nachricht.params.name]();
  };
  ablaeufe.anruf();
  return anfragen;
}

test("Lastlauf anruf: get_call_status und get_call_result tragen language de wie place_call", () => {
  const anfragen = anrufAblauf();
  const namen = anfragen.map((nachricht) => nachricht.params.name);
  assert.deepEqual(namen, ["place_call", "get_call_status", "get_call_result"]);
  const [platziert] = anfragen;
  assert.equal(platziert.params.arguments.language, "de");
  for (const nachricht of anfragen.slice(1)) {
    assert.equal(nachricht.method, "tools/call");
    assert.deepEqual(
      nachricht.params.arguments,
      { call_id: "c1", language: "de" },
      `${nachricht.params.name} sendet call_id und language "de"`,
    );
  }
});
