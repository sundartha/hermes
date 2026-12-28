import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAttrappe } from "./el-bein-attrappe.js";

const HTTP_OK = 200;
const GRENZE = { timeout: 30_000 };

test("Hält die Telnyx-Attrappe die Antwort auf die Wahl zu ElevenLabs fest, meldet sie danach eine Änderung, damit ein wartender Test die offene Wahl sofort sieht", GRENZE, async (t) => {
  const festgehalten = Promise.withResolvers();
  const antwortFrei = Promise.withResolvers();
  let wahlIstOffen = false;
  const attrappe = await starteAttrappe(() => {
    wahlIstOffen = true;
    festgehalten.resolve();
    return antwortFrei.promise;
  });
  t.after(() => attrappe.close());
  const wahlOffenBeiMeldung = [];
  attrappe.ereignisse.on("aenderung", () => wahlOffenBeiMeldung.push(wahlIstOffen));

  const wahl = abrufMitFrist(`${attrappe.url}/v2/calls`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ command_id: "vorspann-x-el" }),
  });
  await festgehalten.promise;
  const letzteMeldung = wahlOffenBeiMeldung.at(-1);
  antwortFrei.resolve();

  assert.equal((await wahl).status, HTTP_OK, "nach der Freigabe beantwortet die Attrappe die Wahl");
  assert.equal(letzteMeldung, true, "bei der letzten Meldung der Attrappe ist die Wahl schon als offen vermerkt");
});
