import assert from "node:assert/strict";
import { test } from "node:test";

import { ALLE_OFFEN, ANFANG_DE, hinweis, placeCall } from "../helpers/rueckfrage-tore.js";

for (const sprache of ["en", "fr"]) {
  test(`RF-H2-5 place_call spricht englisch, auch wenn der Anruf ${sprache} als Startsprache hat`, async () => {
    const { result } = await placeCall({
      env: { ...ALLE_OFFEN, CONSULT_ENABLED: "false" },
      language: sprache,
    });
    const text = result.content[0].text;
    assert.ok(text.includes(hinweis(["master"])), `${sprache}: der Tor-Hinweis ist englisch, war: ${text}`);
    assert.equal(text.includes(ANFANG_DE), false);
  });
}

async function mehrereToreInSprache(sprache) {
  const { result } = await placeCall({
    env: { ...ALLE_OFFEN, CONSULT_ENABLED: "false" },
    allowConsult: false,
    language: sprache,
  });
  const text = result.content[0].text;
  assert.notEqual(result.isError, true, JSON.stringify(result));
  assert.ok(text.includes(hinweis(["master", "mandant"])), `${sprache}: der Tor-Hinweis ist englisch, war: ${text}`);
  assert.equal(text.includes(ANFANG_DE), false);
}

test("RF-H2-6 place_call auf Englisch trennt mehrere geschlossene Tore mit Komma", async () => {
  await mehrereToreInSprache("en");
});

test("RF-H2-7 place_call auf Franzoesisch trennt mehrere geschlossene Tore mit Komma", async () => {
  await mehrereToreInSprache("fr");
});
