import { test } from "node:test";
import assert from "node:assert/strict";
import { anrufkarte } from "../helpers/anrufkarte-ergebniszeile.js";
import { ausKarte } from "../helpers/anrufkarte-quelle.js";
import { schluesselbestandAus } from "../helpers/widget-schluesselbestand.js";
import { ausgelieferteWidgets } from "../gemeinsam/ausgelieferte-widgets.js";

test("[NIE3] scheitert ein Anruf, weil alle Leitungen belegt sind, zeigt die Anrufkarte als Grund At capacity", async () => {
  const karte = anrufkarte((await ausgelieferteWidgets()).call);
  karte.melde({
    structuredContent: {
      call_id: "anruf_karte",
      status: "failed",
      duration_s: 0,
      last_transcript_lines: [],
      failure_reason: "at-capacity:queue-timeout",
    },
  });
  assert.deepEqual(karte.fach(), ["Reason", "At capacity"]);
});

test("[NIE3] jeder Fehlergrund der Anrufkarte hat einen uebersetzbaren Text", async () => {
  const beschriftungen = await ausKarte("konstanten", "FAILURE_REASON_LABELS");
  const uebersetzbar = schluesselbestandAus((await ausgelieferteWidgets()).call);
  const ohneText = Object.entries(beschriftungen).filter(([, text]) => !uebersetzbar.includes(text));
  assert.deepEqual(ohneText, [], "Fehlergruende, deren Text im Schluesselbestand der Uebersetzungen fehlt");
});
