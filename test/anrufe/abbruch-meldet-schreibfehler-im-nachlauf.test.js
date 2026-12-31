import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { starteHermesImTestprozess } from "../abrechnung/server-mit-testdatenbank.js";

const HTTP_OK = 200;
const CONVERSATION_ID = "conv_nachlauf_schreibfehler_4739";
const KOSTENPROFIL_OUTBOUND_EL = "telnyx_outbound_el_convai";
const MANDANT = BOOTSTRAP_TENANT_ID;
const ZEITGRENZE_MS = 120_000;
const PLATTE_VOLL = "53100";
const ERSTER_ABRUF_NACH_MS = 60_000;

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "postfach@kv2.invalid", eingang: true });
const store = await import("../../src/store/eingang.js");
const { starteGeplantenLauf } = await import("../../src/utils/eingang.ts");
const { steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");
const { warteBis } = await import("../pg-helpers.js");

const CONVERSATION = {
  conversation_id: CONVERSATION_ID,
  status: "done",
  transcript: [{ role: "agent", message: "Understood, see you then. Goodbye." }],
  analysis: {
    call_successful: "success",
    transcript_summary: "Agreed on the paperwork to bring.",
    data_collection_results: { appointment_date: { data_collection_id: "appointment_date", value: "March 3" } },
  },
  metadata: { call_duration_secs: 42, termination_reason: "Client disconnected: 1000", error: null },
};

test("Schreibfehler beim Sichern der erhobenen Angaben im ElevenLabs-Nachlauf wird nach dem Abbruch mit Anrufkennung und Datenbankcode gemeldet statt als unbehandelte Ablehnung verloren", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = laufendesHermes();
  const call = store.createCall({ direction: "outbound", from: "+10000000000", to: "+10000000001", tenantId: MANDANT });
  await store.persistCall(call.id);
  await store.recordCostProfile(call.id, KOSTENPROFIL_OUTBOUND_EL);
  await store.markAnswered(call.id);
  await store.recordElevenlabsConversationId(call.id, CONVERSATION_ID);
  await hermes.db.query(`CREATE FUNCTION schreibfehler_4739() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'db weg 4739' USING ERRCODE = '${PLATTE_VOLL}'; END $$ LANGUAGE plpgsql`);
  await hermes.db.query("CREATE TRIGGER schreibfehler_4739 BEFORE UPDATE OF appointment_date ON call FOR EACH ROW EXECUTE FUNCTION schreibfehler_4739()");

  const zeilen = [];
  const nenntSchreibfehler = (zeile) => /(gescheitert|fehlgeschlagen)/.test(zeile) && zeile.includes(`call=${call.id}`) && zeile.includes(PLATTE_VOLL);
  const fehlerzeilen = new EventEmitter();
  const unbehandelt = [];
  const zaehler = (grund) => unbehandelt.push(String(grund));
  const fehlerOrig = console.error;
  const fetchOrig = globalThis.fetch;
  console.error = (...a) => {
    zeilen.push(a.map(String).join(" "));
    fehlerzeilen.emit("aenderung");
  };
  process.on("unhandledRejection", zaehler);
  globalThis.fetch = async (url, optionen) => {
    if (String(url).includes(`/v1/convai/conversations/${CONVERSATION_ID}`)) {
      return new Response(JSON.stringify(CONVERSATION), { status: HTTP_OK, headers: { "content-type": "application/json" } });
    }
    return fetchOrig(url, optionen);
  };
  let antwort;
  try {
    antwort = await hermes.anfrage(`/api/calls/${call.id}/cancel`, { method: "POST" });
    steuereTestUhr({ art: "vorstellen", ms: ERSTER_ABRUF_NACH_MS });
    await starteGeplantenLauf("fristen");
    await warteBis(t, { quellen: [fehlerzeilen] }, () => zeilen.some(nenntSchreibfehler));
  } finally {
    globalThis.fetch = fetchOrig;
    console.error = fehlerOrig;
    process.off("unhandledRejection", zaehler);
  }

  assert.equal(antwort.status, HTTP_OK);
  assert.ok(!zeilen.some((zeile) => zeile.includes("[cancel]")), `der Abbruch selbst gelingt: ${zeilen.join("\n")}`);
  assert.deepEqual(unbehandelt, []);
});
