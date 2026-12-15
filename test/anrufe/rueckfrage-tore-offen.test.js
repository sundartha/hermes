import assert from "node:assert/strict";
import { test } from "node:test";

import { ALLE_OFFEN, ANFANG, ANFANG_DE, BERECHTIGUNG, geschlossen, hinweis, placeCall } from "../helpers/rueckfrage-tore.js";

test("RF-H2-1 alle Tore offen: place_call meldet keine Tor-Sperre und behaelt den Berechtigungs-Hinweis", async () => {
  const { result, anrufe } = await placeCall({ env: ALLE_OFFEN });
  const text = result.content[0].text;
  assert.notEqual(result.isError, true, JSON.stringify(result));
  assert.deepEqual(geschlossen(text), []);
  assert.ok(text.includes(BERECHTIGUNG), `der Berechtigungs-Hinweis ist auch bei language=de englisch, war: ${text}`);
  assert.equal(text.includes(hinweis(["master"])), false);
  assert.equal(text.includes(ANFANG), false);
  assert.equal(text.includes(ANFANG_DE), false);
  assert.equal(anrufe, 1);
});

test("RF-H2-3 nur das In-Call-Tor zu: place_call nennt in_call neben dem Berechtigungs-Hinweis", async () => {
  const { result, anrufe } = await placeCall({
    env: { ...ALLE_OFFEN, IN_CALL_CONSULT_ENABLED: "false" },
  });
  const text = result.content[0].text;
  assert.deepEqual(geschlossen(text), ["in_call"]);
  assert.ok(text.includes(BERECHTIGUNG), `der Berechtigungs-Hinweis ist englisch, war: ${text}`);
  assert.ok(text.includes(hinweis(["in_call"])), `der Tor-Hinweis beginnt mit "Note:", war: ${text}`);
  assert.equal(anrufe, 1);
});
