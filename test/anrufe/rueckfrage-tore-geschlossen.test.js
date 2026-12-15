import assert from "node:assert/strict";
import { test } from "node:test";

import { ALLE_OFFEN, ANFANG_DE, BERECHTIGUNG, geschlossen, hinweis, placeCall } from "../helpers/rueckfrage-tore.js";

const FAELLE = [
  { name: "nur master zu", env: { CONSULT_ENABLED: "false" }, allowConsult: true, erwartet: ["master"] },
  { name: "nur kontext zu", env: { ASSISTANT_CONTEXT_ENABLED: "false" }, allowConsult: true, erwartet: ["kontext"] },
  { name: "nur mandant zu", env: {}, allowConsult: false, erwartet: ["mandant"] },
  {
    name: "alle drei zu",
    env: { CONSULT_ENABLED: "false", ASSISTANT_CONTEXT_ENABLED: "false" },
    allowConsult: false,
    erwartet: ["master", "kontext", "mandant"],
  },
  {
    name: "alle vier zu",
    env: { CONSULT_ENABLED: "false", ASSISTANT_CONTEXT_ENABLED: "false", IN_CALL_CONSULT_ENABLED: "false" },
    allowConsult: false,
    erwartet: ["master", "kontext", "mandant", "in_call"],
  },
];

for (const fall of FAELLE) {
  test(`RF-H2-2 ${fall.name}: place_call nennt vor dem Anruf genau die geschlossenen Tore und startet den Anruf`, async () => {
    const { result, anrufe } = await placeCall({
      env: { ...ALLE_OFFEN, ...fall.env },
      allowConsult: fall.allowConsult,
    });
    const text = result.content[0].text;
    assert.notEqual(result.isError, true, JSON.stringify(result));
    assert.deepEqual(geschlossen(text), fall.erwartet);
    assert.ok(text.includes(hinweis(fall.erwartet)), `der Tor-Hinweis ist bei language=de englisch und beginnt mit "Note:", war: ${text}`);
    assert.equal(text.includes(ANFANG_DE), false);
    assert.equal(text.includes(BERECHTIGUNG), false);
    assert.equal(result.structuredContent.status, "dialing");
    assert.equal(anrufe, 1);
  });
}
