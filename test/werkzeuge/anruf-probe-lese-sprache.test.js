import assert from "node:assert/strict";
import { test } from "node:test";

import { PROBE_STAGING_TEST_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { anruferBauen } from "../../scripts/anruf-probe/anrufer.mjs";

const BASIS = "https://hermes-staging-erpv.onrender.com";
const ZIEL = "+12722205602";
const JETZT = Date.parse("2026-11-17T10:00:00.000Z");
const START = new Date(JETZT).toISOString();
const SPRACHEN = ["de", "en"];
const LESE_WERKZEUGE = ["list_calls", "get_call_status", "get_call_result", "get_agent_number"];

function antwort(strukturiert) {
  const rpc = { jsonrpc: "2.0", id: 1, result: { isError: false, structuredContent: strukturiert } };
  return { ok: true, status: 200, text: async () => JSON.stringify(rpc) };
}

const ANTWORTEN = {
  get_agent_number: () => antwort({ number: ZIEL }),
  list_calls: () =>
    antwort({
      calls: [
        { id: "c1", direction: "outbound", counterparty: ZIEL, status: "in_progress" },
        { id: "g1", direction: "inbound", counterparty: ZIEL, status: "completed" },
      ],
    }),
  place_call: () => antwort({ call_id: "c1", status: "dialing" }),
  get_call_status: (argumente) =>
    antwort({
      call_id: argumente.call_id,
      status: "completed",
      duration_s: 31,
      started_at: START,
      answered_at: START,
      last_transcript_lines: [],
      failure_reason: null,
    }),
  get_call_result: () => antwort({ result_summary: "Termin am Dienstag vereinbart." }),
  cancel_call: () => antwort({}),
};

function probeMit(sprache) {
  const uhr = { zeit: JETZT, jetzt: () => uhr.zeit, warte: async (ms) => (uhr.zeit += ms) };
  const aufrufe = [];
  const abfrage = async (_url, optionen) => {
    const { name, arguments: argumente } = JSON.parse(optionen.body).params;
    aufrufe.push({ name, argumente });
    return ANTWORTEN[name](argumente);
  };
  const anrufer = anruferBauen({ basis: BASIS, token: PROBE_STAGING_TEST_TOKEN, ziel: ZIEL, sprache, auftraggeber: "Probe GmbH", vorname: "Anna", abfrage, uhr });
  return { anrufer, aufrufe };
}

async function ganzeProbe(anrufer) {
  await anrufer.eigeneNummer();
  await anrufer.tagesstand();
  await anrufer.offeneBeenden();
  await anrufer.anrufen({ ziel: ZIEL });
  await anrufer.ergebnisVorgetragen();
  await anrufer.klingelnSekunden();
}

for (const sprache of SPRACHEN) {
  test(`Anrufprobe mit Sprache ${sprache}: jeder Aufruf der vier Lese-Werkzeuge trägt language "${sprache}"`, async () => {
    const { anrufer, aufrufe } = probeMit(sprache);
    await ganzeProbe(anrufer);
    const gerufen = new Set(aufrufe.map((aufruf) => aufruf.name));
    for (const name of LESE_WERKZEUGE) assert.ok(gerufen.has(name), `die Probe ruft ${name} auf`);
    for (const aufruf of aufrufe.filter((eintrag) => LESE_WERKZEUGE.includes(eintrag.name))) {
      assert.equal(aufruf.argumente.language, sprache, `${aufruf.name} sendet language "${sprache}" aus sprache der Probe`);
    }
  });

  test(`Anrufprobe mit Sprache ${sprache}: get_call_status und get_call_result behalten call_id und bekommen nur language dazu`, async () => {
    const { anrufer, aufrufe } = probeMit(sprache);
    await ganzeProbe(anrufer);
    const mitAnruf = aufrufe.filter((eintrag) => eintrag.name === "get_call_status" || eintrag.name === "get_call_result");
    for (const aufruf of mitAnruf) {
      assert.deepEqual(aufruf.argumente, { call_id: aufruf.argumente.call_id, language: sprache }, `${aufruf.name} sendet call_id und language`);
    }
    const listen = aufrufe.filter((eintrag) => eintrag.name === "list_calls" || eintrag.name === "get_agent_number");
    for (const aufruf of listen) assert.deepEqual(aufruf.argumente, { language: sprache }, `${aufruf.name} sendet nur language`);
  });

  test(`Anrufprobe mit Sprache ${sprache}: cancel_call sendet weiter nur call_id, place_call bleibt Deutsch`, async () => {
    const { anrufer, aufrufe } = probeMit(sprache);
    await ganzeProbe(anrufer);
    const abbrueche = aufrufe.filter((eintrag) => eintrag.name === "cancel_call");
    assert.deepEqual(abbrueche.map((aufruf) => aufruf.argumente), [{ call_id: "c1" }]);
    const [platziert] = aufrufe.filter((eintrag) => eintrag.name === "place_call");
    assert.equal(platziert.argumente.language, "de");
  });
}
