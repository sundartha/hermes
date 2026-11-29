import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { LIVE_MIT_DATENSCHUTZ, TEST_SCHLUESSEL, laufeMitRouter, schreibendeAufrufe } from "../helpers/elevenlabs-push-attrappe.mjs";

const DEPLOY_AGENT = "agent_dieses_deploys";
const HTTP_OK = 200;
const VERDREHT = "verdrehter-wert";

process.env.ELEVENLABS_API_KEY = TEST_SCHLUESSEL;
process.env.ELEVENLABS_AGENT_ID = DEPLOY_AGENT;
const { runCli } = await import("../../scripts/push-elevenlabs.mjs");

function mische(ziel, patch) {
  for (const [schluessel, wert] of Object.entries(patch)) {
    const istDict = wert && typeof wert === "object" && !Array.isArray(wert);
    ziel[schluessel] = istDict ? mische(ziel[schluessel] ?? {}, wert) : wert;
  }
  return ziel;
}

function anbieter({ nachSchreiben = (stand) => stand } = {}) {
  const stand = structuredClone(LIVE_MIT_DATENSCHUTZ);
  return (aufruf) => {
    if (aufruf.methode === "PATCH") mische(stand, JSON.parse(aufruf.koerper));
    const sichtbar = aufruf.methode === "GET" ? nachSchreiben(structuredClone(stand)) : stand;
    return { status: HTTP_OK, koerper: sichtbar };
  };
}

function deploy(antworte) {
  return laufeMitRouter({ runCli, argumente: ["--ausfuehren"], antworte });
}

describe("Deploy-Push ohne Argument: nur ELEVENLABS_AGENT_ID und ELEVENLABS_API_KEY", () => {
  it("schreibt auf den Agenten der Umgebung und endet mit Exit 0 bei grüner Rücklese", async () => {
    const lauf = await deploy(anbieter());
    assert.equal(lauf.code, 0, lauf.ausgabe);
    assert.ok(schreibendeAufrufe(lauf.aufrufe).length > 0);
    assert.match(lauf.ausgabe, /OK - \d+ Felder geschrieben und zurueckgelesen/);
  });

  it("jeder Aufruf an ElevenLabs trägt genau diese eine Agent-ID", async () => {
    const lauf = await deploy(anbieter());
    const agenten = new Set(lauf.aufrufe.map((aufruf) => aufruf.adresse.split("/v1/convai/agents/")[1]));
    assert.deepEqual([...agenten], [DEPLOY_AGENT]);
  });

  it("endet mit Exit 1 und nennt das Feld, wenn die Rücklese abweicht", async () => {
    let schreibt = false;
    const basis = anbieter({
      nachSchreiben: (stand) => {
        if (schreibt) stand.conversation_config.tts = { ...stand.conversation_config.tts, model_id: VERDREHT };
        return stand;
      },
    });
    const lauf = await deploy((aufruf) => {
      if (aufruf.methode === "PATCH") schreibt = true;
      return basis(aufruf);
    });
    assert.equal(lauf.code, 1);
    assert.match(lauf.ausgabe, /ROT nach dem Schreiben - unerwartet abweichend: .*tts_model_id/);
  });
});
