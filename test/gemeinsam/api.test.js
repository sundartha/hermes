import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { makePgTestStore, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ZU_GROSS = "x".repeat(200 * 1024);
const JSON_KOPF = { "Content-Type": "application/json" };

let hermes;
before(async () => {
  hermes = await starteHermesAufTestdatenbank();
}, { timeout: 120_000 });
after(() => hermes?.stop());

async function statusFuer(pfad, anfrage) {
  const antwort = await abrufMitFrist(`${hermes.localUrl}${pfad}`, { method: "POST", ...anfrage });
  return antwort.status;
}

test("Ein JSON-Körper über 100 kB wird mit 413 abgelehnt", async () => {
  assert.equal(await statusFuer("/api/calls", { headers: JSON_KOPF, body: JSON.stringify({ objective: ZU_GROSS }) }), 413);
});

test("Ein Formular über 100 kB wird mit 413 abgelehnt", async () => {
  assert.equal(await statusFuer("/voice/status?callId=missing", { body: new URLSearchParams({ SpeechResult: ZU_GROSS }) }), 413);
});

test("Ein kleiner Körper kommt durch", async () => {
  assert.equal(await statusFuer("/voice/status?callId=missing", { headers: JSON_KOPF, body: JSON.stringify({ SpeechResult: "" }) }), 200);
});

test("Eine unbekannte Einstellung und ein Wert mit falschem Typ ändern nichts, ein passender Wert gilt", async () => {
  const { store } = await makePgTestStore();
  const einstellungen = async () => (await store.kunde(BOOTSTRAP_TENANT_ID)).settings;

  await store.updateSettings(BOOTSTRAP_TENANT_ID, { evil: "x", allowBooking: "nein" });
  const unveraendert = await einstellungen();
  assert.equal("evil" in unveraendert, false);
  assert.equal(unveraendert.allowBooking, true, "der Text 'nein' überschreibt die Einstellung nicht");

  await store.updateSettings(BOOTSTRAP_TENANT_ID, { allowBooking: false });
  assert.equal((await einstellungen()).allowBooking, false);
});
