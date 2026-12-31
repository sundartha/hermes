import assert from "node:assert/strict";
import { test } from "node:test";

import { makeAnrufstartAuftrag } from "../../src/elevenlabs/anrufstart-auftrag.ts";
import { seedState } from "../helpers.js";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";
import { saeeBestand } from "../gemeinsam/testdatenbank-bestand.js";

const ANGELEGT_MS = Date.parse("2026-11-18T10:00:00.000Z");
const CALL_ID = "call_marker_1";
const MANDANT = "t_marker";

const { speicher, db } = await oeffneFassadeAufTestdatenbank();

const call = {
  id: CALL_ID,
  tenantId: MANDANT,
  to: "+4915112340077",
  status: "active",
  startedAt: new Date(ANGELEGT_MS).toISOString(),
};

await saeeBestand(db, seedState({ tenants: [{ id: MANDANT, status: "active" }], calls: [{ ...call, direction: "outbound" }] }));

function aufbau({ markerFehler }) {
  const spur = [];
  const marker = speicher.anrufstartMarker;
  const auftrag = makeAnrufstartAuftrag({
    store: {
      leseCall: async () => call,
      load: () => ({ calls: [call] }),
      anderesAnrufMitKonversation: async () => false,
      anrufstartMarker: {
        setze: async () => {
          throw markerFehler;
        },
        lies: marker.lies,
      },
    },
    starte: async () => spur.push("starte"),
    anbieterGespraeche: { liste: async () => ({ conversations: [], has_more: false }), hole: async () => null },
    haltAnrufStartFest: () => spur.push("festgehalten"),
    beendeStartUnklar: async () => spur.push("unklar"),
    sperren: { eingefroren: () => false, pausiert: () => false, abgebrochen: () => false },
    beendeOhneWahl: async (callId, grund) => spur.push(`ohne-wahl:${callId}:${grund}`),
    armeTimer: () => spur.push("timer"),
    mandantenToken: () => "token",
    jetztMs: () => ANGELEGT_MS,
  });
  return { spur, auftrag };
}

test("Marker-Fehler: scheitert das Setzen des Markers, endet der Anruf ohne Wahl und der Fehler bleibt sichtbar", async () => {
  const bau = aufbau({ markerFehler: new Error("Datenbank antwortet nicht") });
  await assert.rejects(bau.auftrag({ payload: { callId: CALL_ID } }), /Datenbank antwortet nicht/);
  assert.deepEqual(bau.spur, [`ohne-wahl:${CALL_ID}:${"marker-nicht-gesetzt"}`]);
});
