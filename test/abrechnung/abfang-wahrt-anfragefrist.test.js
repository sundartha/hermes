import assert from "node:assert/strict";
import { test } from "node:test";

import { aussenweltAbfangen } from "./server-mit-testdatenbank.js";

const LOKALE_ADRESSE = "http://127.0.0.1:4711/x";
const FREMDE_ADRESSE = "https://fremd.invalid/x";

async function mitAbfang(aufruf) {
  const ausgangsFetch = globalThis.fetch;
  const empfangen = [];
  globalThis.fetch = async (url, optionen) => {
    empfangen.push({ url, optionen });
    return new Response("{}", { status: 200 });
  };
  try {
    aussenweltAbfangen([], []);
    await aufruf(globalThis.fetch);
    return empfangen;
  } finally {
    globalThis.fetch = ausgangsFetch;
  }
}

test("abfang-wahrt-anfragefrist: die Frist des Aufrufers wirkt weiter", async () => {
  const eigenes = new AbortController();
  const empfangen = await mitAbfang((abruf) => abruf(LOKALE_ADRESSE, { signal: eigenes.signal }));
  const weitergegeben = empfangen[0].optionen.signal;
  assert.equal(weitergegeben.aborted, false);
  eigenes.abort();
  assert.equal(weitergegeben.aborted, true);
});

test("abfang-wahrt-anfragefrist: fremde Adresse bleibt gesperrt", async () => {
  await mitAbfang(async (abruf) => {
    await assert.rejects(() => abruf(FREMDE_ADRESSE), /Zugriff nach außen gesperrt/);
  });
});
