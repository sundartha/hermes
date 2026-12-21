import assert from "node:assert/strict";
import test from "node:test";

import { starteErsatz } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 60_000;
const HTTP_OK = 200;
const SUCHE_PFAD = "/search";
const TREFFER_JE_SUCHE = 5;

const SUCHANFRAGE = Object.freeze({
  query: "Öffnungszeiten Bürgeramt Mitte",
  type: "auto",
  numResults: TREFFER_JE_SUCHE,
  contents: { highlights: true },
});

test("ERSATZ-EXA-1: POST /search antwortet 200 mit results, mindestens ein Eintrag hat title und highlights[0]", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const antwort = await ersatz.hole(SUCHE_PFAD, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json", "x-api-key": "exa-schluessel-beliebig" },
    body: JSON.stringify(SUCHANFRAGE),
  });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `POST ${SUCHE_PFAD} soll 200 antworten, war ${antwort.status}: ${text.slice(0, 200)}`);
  const { results } = JSON.parse(text);
  assert.ok(Array.isArray(results), "die Antwort enthält die Liste results");
  const lesbar = results.filter((eintrag) => typeof eintrag?.title === "string" && eintrag.title.length > 0 && typeof eintrag.highlights?.[0] === "string" && eintrag.highlights[0].length > 0);
  assert.ok(lesbar.length >= 1, `mindestens ein Eintrag hat title und highlights[0], war ${JSON.stringify(results)}`);
  const status = await ersatz.status();
  assert.deepEqual(status.unbekanntePfade, [], "POST /search zählt nicht als unbekannter Pfad");
});
