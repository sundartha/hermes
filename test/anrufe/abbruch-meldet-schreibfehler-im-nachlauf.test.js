import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { starteHermesImTestprozess } from "../abrechnung/server-mit-testdatenbank.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const HTTP_OK = 200;
const CONVERSATION_ID = "conv_nachlauf_schreibfehler_4739";
const KOSTENPROFIL_OUTBOUND_EL = "telnyx_outbound_el_convai";
const MANDANT = BOOTSTRAP_TENANT_ID;
const ZEITGRENZE_MS = 120_000;
const ERSTER_ABRUF_NACH_MS = 60_000;

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "postfach@kv2.invalid", eingang: true });
const store = await import("../../src/store/eingang.ts").then(oeffneSpeicherAn);
const { offeneArbeitAbwarten, starteGeplantenLauf } = await import("../../src/utils/eingang.ts");
const { steuereTestUhr } = await import("../../src/utils/zeitquelle.ts");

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

test("Lassen sich nach dem Abbruch die im Gespräch erhobenen Angaben nicht speichern, gelingt der Abbruch trotzdem, der Anruf ist beendet und Hermes läuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.method(console, "error", () => {});
  const hermes = laufendesHermes();
  const call = store.createCall({ direction: "outbound", from: "+10000000000", to: "+10000000001", tenantId: MANDANT });
  await store.persistCall(call.id);
  await store.recordCostProfile(call.id, KOSTENPROFIL_OUTBOUND_EL);
  await store.markAnswered(call.id);
  await store.recordElevenlabsConversationId(call.id, CONVERSATION_ID);
  const sichern = await stoereDatenbank(t, (text) => hermes.db.query(text), {
    tabelle: "call",
    bei: "UPDATE",
    wenn: "NEW.appointment_date IS DISTINCT FROM OLD.appointment_date",
  });

  const unbehandelt = [];
  const merkeUnbehandelt = (grund) => unbehandelt.push(String(grund));
  process.on("unhandledRejection", merkeUnbehandelt);
  t.after(() => process.off("unhandledRejection", merkeUnbehandelt));
  const echt = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, optionen) =>
    String(url).includes(`/v1/convai/conversations/${CONVERSATION_ID}`)
      ? new Response(JSON.stringify(CONVERSATION), { status: HTTP_OK, headers: { "content-type": "application/json" } })
      : echt(url, optionen),
  );

  const antwort = await hermes.anfrage(`/api/calls/${call.id}/cancel`, { method: "POST" });
  steuereTestUhr({ art: "vorstellen", ms: ERSTER_ABRUF_NACH_MS });
  await starteGeplantenLauf("fristen");
  await offeneArbeitAbwarten();
  await new Promise((weiter) => setImmediate(weiter));

  assert.ok((await sichern.treffer()) >= 1, "Vorbedingung: das Sichern der Angaben ist gescheitert");
  assert.equal(antwort.status, HTTP_OK);
  assert.equal((await store.leseCall(call.id)).status, "cancelled");
  assert.deepEqual(unbehandelt, []);
});
