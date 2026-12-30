import assert from "node:assert/strict";
import { test } from "node:test";

import { gespraechskosten } from "../../src/billing/eingang.ts";
import { CONVERSATION_DONE_MIT_KOSTEN } from "../fixtures/elevenlabs-conversations.js";

const loeschen = (wert) => ({ deletion_settings: { delete_transcript_and_pii: wert } });

const FAELLE = [
  { fall: "0,12 USD mit Löschwunsch", metadata: { cost_fiat: 0.12, call_duration_secs: 61, ...loeschen(true) }, erwartet: { mikroUsd: 120_000, loeschen: true } },
  { fall: "0,123456 USD ohne Angabe zum Löschen", metadata: { cost_fiat: 0.123456, call_duration_secs: 61 }, erwartet: { mikroUsd: 123_456, loeschen: false } },
  { fall: "in einer echten Antwort 0,10420301650668388 USD", metadata: CONVERSATION_DONE_MIT_KOSTEN.metadata, erwartet: { mikroUsd: 104_203, loeschen: false } },
  { fall: "12 USD", metadata: { cost_fiat: 12, call_duration_secs: 61 }, erwartet: { mikroUsd: 12_000_000, loeschen: false } },
  { fall: "Löschwunsch false", metadata: { cost_fiat: 0.12, call_duration_secs: 61, ...loeschen(false) }, erwartet: { mikroUsd: 120_000, loeschen: false } },
  { fall: "Löschwunsch als Text statt true", metadata: { cost_fiat: 0.12, call_duration_secs: 61, ...loeschen("true") }, erwartet: { mikroUsd: 120_000, loeschen: false } },
  { fall: "Löschwunsch als Zahl 1 statt true", metadata: { cost_fiat: 0.12, call_duration_secs: 61, ...loeschen(1) }, erwartet: { mikroUsd: 120_000, loeschen: false } },
  { fall: "Angabe zum Löschen ist null", metadata: { cost_fiat: 0.12, call_duration_secs: 61, deletion_settings: null }, erwartet: { mikroUsd: 120_000, loeschen: false } },
  { fall: "0 USD bei 0 Sekunden", metadata: { cost_fiat: 0, call_duration_secs: 0 }, erwartet: { mikroUsd: 0, loeschen: false } },
  { fall: "0 USD bei 12 Sekunden", metadata: { cost_fiat: 0, call_duration_secs: 12 }, erwartet: { ablehnung: "cost_fiat_null_bei_dauer_groesser_null" } },
  { fall: "0 USD ohne Dauer", metadata: { cost_fiat: 0 }, erwartet: { ablehnung: "cost_fiat_null_bei_unbrauchbarer_dauer" } },
  { fall: "0 USD bei negativer Dauer", metadata: { cost_fiat: 0, call_duration_secs: -1 }, erwartet: { ablehnung: "cost_fiat_null_bei_unbrauchbarer_dauer" } },
  { fall: "0 USD bei 1,5 Sekunden", metadata: { cost_fiat: 0, call_duration_secs: 1.5 }, erwartet: { ablehnung: "cost_fiat_null_bei_unbrauchbarer_dauer" } },
  { fall: "0 USD mit der Dauer als Text", metadata: { cost_fiat: 0, call_duration_secs: "5" }, erwartet: { ablehnung: "cost_fiat_null_bei_unbrauchbarer_dauer" } },
  { fall: "Betrag null", metadata: { cost_fiat: null, call_duration_secs: 61 }, erwartet: { ablehnung: "cost_fiat_fehlt" } },
  { fall: "ohne Betrag, trotz Löschwunsch", metadata: { call_duration_secs: 61, ...loeschen(true) }, erwartet: { ablehnung: "cost_fiat_fehlt" } },
  { fall: "ohne Metadaten", metadata: undefined, erwartet: { ablehnung: "cost_fiat_fehlt" } },
  { fall: "Text statt Metadaten", metadata: "text", erwartet: { ablehnung: "cost_fiat_fehlt" } },
  { fall: "Betrag als Text", metadata: { cost_fiat: "0.12", call_duration_secs: 61 }, erwartet: { ablehnung: "cost_fiat_kein_float" } },
  { fall: "negativer Betrag", metadata: { cost_fiat: -1, call_duration_secs: 61 }, erwartet: { ablehnung: "cost_fiat_negativ" } },
  { fall: "10 Milliarden USD, mehr als Hermes als Betrag führen kann", metadata: { cost_fiat: 10_000_000_000, call_duration_secs: 61 }, erwartet: { ablehnung: "cost_fiat_nicht_in_mikro_cents_ueberfuehrbar" } },
];

for (const { fall, metadata, erwartet } of FAELLE)
  test(`Meldet ElevenLabs ${fall}, ergibt das ${JSON.stringify(erwartet)}`, () => {
    assert.deepEqual(gespraechskosten(metadata), erwartet);
  });
