import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { seedState } from "../helpers.js";
import { PORTUGIESISCH, starteBegruessungsUebersetzer } from "../helpers/begruessung-uebersetzer.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";

const HTTP_OK = 200;
const GRUND_PT = "Estou a ligar para marcar uma consulta.";
const PT_BEGINN = `${PORTUGIESISCH.kopf} ${GRUND_PT.slice(0, -1)} – `;
const KI_HINWEIS_PT = /assistente de IA/;

const ZIELE = [
  { land: "Brasilien", to: "+5511912345678" },
  { land: "USA", to: "+15125550143" },
  { land: "Japan", to: "+819012345678" },
  { land: "Deutschland", to: "+4915123456789" },
];

describe("Übersetzte Begrüßung: Wer pt wählt, bekommt pt, egal in welches Land der Anruf geht", () => {
  const mandanten = vorspannMandanten({ kennung: "laender", anzahl: ZIELE.length, angaben: { ownerName: "Erika Beispiel" } });
  let modell;
  let srv;

  before(async () => {
    modell = await starteBegruessungsUebersetzer();
    srv = await starteHermesAufTestdatenbank({
      env: { ELEVENLABS_OUTBOUND_ENABLED: "true", ...mandanten.env, ANTHROPIC_BASE_URL: modell.url },
      seed: seedState(mandanten.saat),
    });
  });

  after(async () => {
    await srv?.stop();
    await modell?.close();
  });

  for (const { land, to } of ZIELE)
    it(`pt nach ${land}: Begrüßung, KI-Hinweis und Gespräch auf pt`, async (t) => {
      const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...mandanten.naechster().kopf },
        body: JSON.stringify({ to, objective: "Termin vereinbaren", opening_sentence: GRUND_PT, language: "pt" }),
      });
      const text = await antwort.text();
      assert.equal(antwort.status, HTTP_OK, text);
      const inhalt = await initInhaltAufTestdatenbank(srv, { callId: JSON.parse(text).callId, signal: t.signal });
      const gesagt = inhalt.dynamic_variables.eroeffnung_gesagt;
      assert.equal(inhalt.conversation_config_override.agent.language, "pt", "Sprache, die der Agent spricht");
      assert.ok(gesagt.startsWith(PT_BEGINN), `die Begrüßung kommt auf pt: ${gesagt}`);
      assert.match(gesagt, KI_HINWEIS_PT, "der KI-Hinweis kommt auf pt");
    });
});
