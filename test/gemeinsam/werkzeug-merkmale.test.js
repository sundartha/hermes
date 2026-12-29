import assert from "node:assert/strict";
import { test } from "node:test";

import { werkzeugMerkmale } from "../../src/mcp/werkzeug-zaehlung.ts";

const GELUNGEN = { content: [{ type: "text", text: "Anruf gestartet" }] };
const GESCHEITERT = { content: [{ type: "text", text: "Anruf abgelehnt" }], isError: true };
const NICHT_ANGENOMMEN = { content: [{ type: "text", text: "Die Frage ist nicht mehr offen" }], structuredContent: { accepted: false, merged_facts: 0 } };

for (const { fall, name, antwort, chatgpt, merkmale } of [
  {
    fall: "ein gelungener Aufruf zählt unter seinem Namen als ok",
    name: "place_call", antwort: GELUNGEN, chatgpt: false,
    merkmale: { werkzeug: "place_call", ergebnis: "ok", assistent: "andere" },
  },
  {
    fall: "eine Fehlerantwort an ChatGPT zählt als Fehler von ChatGPT",
    name: "place_call", antwort: GESCHEITERT, chatgpt: true,
    merkmale: { werkzeug: "place_call", ergebnis: "fehler", assistent: "chatgpt" },
  },
  {
    fall: "eine abgelehnte Antwort auf eine Rückfrage zählt als Fehler",
    name: "answer_consult", antwort: NICHT_ANGENOMMEN, chatgpt: false,
    merkmale: { werkzeug: "answer_consult", ergebnis: "fehler", assistent: "andere" },
  },
  {
    fall: "ein erfundener Name zählt als unbekannt",
    name: "gibt_es_nicht", antwort: GESCHEITERT, chatgpt: false,
    merkmale: { werkzeug: "unbekannt", ergebnis: "fehler", assistent: "andere" },
  },
  {
    fall: "ein Name, den jedes JavaScript-Objekt kennt, zählt als unbekannt",
    name: "toString", antwort: GESCHEITERT, chatgpt: false,
    merkmale: { werkzeug: "unbekannt", ergebnis: "fehler", assistent: "andere" },
  },
])
  test(`Merkmale eines Werkzeugaufrufs: ${fall}`, () => {
    assert.deepEqual(werkzeugMerkmale({ name, antwort, chatgpt }), merkmale);
  });
