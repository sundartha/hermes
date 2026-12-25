import assert from "node:assert/strict";
import { test } from "node:test";

import { uhrVorstellen } from "../helpers/test-uhr.js";
import { mitEndendemAnruf, rundenDerAbfrage, MCP_ANRUF, MCP_SUMMARY, HALTEZEIT_MS } from "./zusammenfassung-bei-done-anruf.js";

const ZEITGRENZE_MS = 120_000;

test("zusammenfassung-bei-done: await_call_event antwortet nach der Haltezeit von 22 s auf der Test-Uhr mit none und meldet beim naechsten Abruf done mit Zusammenfassung", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitEndendemAnruf(t, {}, async ({ srv, abfrage, beendeAnruf, gibUrteilFrei }) => {
    const runden = await rundenDerAbfrage(srv, MCP_ANRUF);
    const ersteAbfrage = abfrage();
    await runden.abwarten(t, 1);
    await uhrVorstellen(srv, HALTEZEIT_MS);
    const erste = await ersteAbfrage;
    assert.equal(erste.data.event, "none");
    await beendeAnruf();
    const offen = abfrage();
    await gibUrteilFrei();
    const zweite = await offen;
    assert.equal(zweite.data.event, "done");
    assert.equal(zweite.data.result_summary, MCP_SUMMARY);
  });
});
