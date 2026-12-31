import assert from "node:assert/strict";
import { test } from "node:test";

import { uhrVorstellen } from "../helpers/test-uhr.js";
import { mitEndendemAnruf, rundenDerAbfrage, MCP_ANRUF, HALTEZEIT_MS } from "./zusammenfassung-bei-done-anruf.js";

const ZEITGRENZE_MS = 120_000;

test("zusammenfassung-bei-done: await_call_event antwortet nach der Haltezeit von 22 s auf der Test-Uhr mit none", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitEndendemAnruf(t, async ({ srv, abfrage }) => {
    const runden = await rundenDerAbfrage(srv, MCP_ANRUF);
    const ersteAbfrage = abfrage();
    await runden.abwarten(t, 1);
    await uhrVorstellen(srv, HALTEZEIT_MS);
    const erste = await ersteAbfrage;
    assert.equal(erste.data.event, "none");
  });
});
