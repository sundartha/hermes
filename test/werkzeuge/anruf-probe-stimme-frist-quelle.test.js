import assert from "node:assert/strict";
import { test } from "node:test";

import { PROBE_STAGING_TEST_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { anruferBauen } from "../../scripts/anruf-probe/anrufer.mjs";

const JETZT = Date.parse("2026-11-17T10:00:00.000Z");
const ZIEL = "+12722205602";
const SCHLUESSEL = "hermes/stimmen_anzahl";

function antwort(strukturiert, meta) {
  const ergebnis = {
    isError: false,
    structuredContent: strukturiert,
    ...(meta === undefined ? {} : { _meta: meta }),
  };
  const koerper = JSON.stringify({ jsonrpc: "2.0", id: 1, result: ergebnis });
  return { ok: true, status: 200, text: async () => koerper };
}

async function gelesen(zahlAbAbruf) {
  const wartezeiten = [];
  let gegenAbrufe = 0;
  const abfrage = async (url, optionen) => {
    const { name, arguments: argumente } = JSON.parse(optionen.body).params;
    if (name === "place_call") return antwort({ call_id: "c1", status: "dialing" });
    if (name === "list_calls") {
      return antwort({
        calls: [
          { id: "c1", direction: "outbound", counterparty: ZIEL },
          { id: "g1", direction: "inbound", counterparty: "+12544670400" },
        ],
      });
    }
    const gegen = argumente.call_id === "g1";
    if (gegen) gegenAbrufe += 1;
    const meta = gegen && gegenAbrufe >= zahlAbAbruf ? { [SCHLUESSEL]: 1 } : undefined;
    return antwort(
      {
        call_id: argumente.call_id,
        status: "completed",
        duration_s: 30,
        started_at: new Date(JETZT + (gegen ? 2000 : 0)).toISOString(),
        answered_at: new Date(JETZT + 4000).toISOString(),
        last_transcript_lines: [],
      },
      meta,
    );
  };
  let zeit = JETZT;
  const uhr = {
    jetzt: () => zeit,
    warte: async (ms) => {
      zeit += ms;
      wartezeiten.push(ms);
    },
  };
  const anrufer = anruferBauen({
    basis: "https://hermes-staging-erpv.onrender.com",
    token: PROBE_STAGING_TEST_TOKEN,
    ziel: ZIEL,
    auftraggeber: "Probe GmbH",
    vorname: "Anna",
    abfrage,
    uhr,
  });
  await anrufer.anrufen({ ziel: ZIEL });
  wartezeiten.length = 0;
  return { wert: await anrufer.stimmenAnzahl(), wartezeiten };
}

const summe = (liste) => liste.reduce((a, b) => a + b, 0);

const ABRUFE = [
  { zahlAbAbruf: 1, wert: 1, gewartetMs: 0 },
  { zahlAbAbruf: 2, wert: 1, gewartetMs: 2000 },
  { zahlAbAbruf: 11, wert: 1, gewartetMs: 20_000 },
  { zahlAbAbruf: 25, wert: 1, gewartetMs: 48_000 },
  { zahlAbAbruf: 27, wert: undefined, gewartetMs: 50_000 },
  { zahlAbAbruf: Number.POSITIVE_INFINITY, wert: undefined, gewartetMs: 50_000 },
];

for (const { zahlAbAbruf, wert, gewartetMs } of ABRUFE) {
  test(`Stimmenzahl ab Abruf ${zahlAbAbruf}: ${wert === undefined ? "keine Zahl" : "gelesen"} nach ${gewartetMs} ms`, async () => {
    const ergebnis = await gelesen(zahlAbAbruf);
    assert.equal(ergebnis.wert, wert);
    assert.equal(summe(ergebnis.wartezeiten), gewartetMs);
  });
}
