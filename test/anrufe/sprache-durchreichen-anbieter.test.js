import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { TELNYX_TEST_PEER_NUMBER, mcpPost, readToolResult, seedState, startIdp, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const AUFTRAG = "Termin vereinbaren";

const SPRACHEN = [
  { angefragt: "pt-br", beimAnbieter: "pt" },
  { angefragt: "it", beimAnbieter: "it" },
  { angefragt: "nl", beimAnbieter: "nl" },
  { angefragt: "de", beimAnbieter: "de" },
  { angefragt: "zh", beimAnbieter: "zh" },
  { angefragt: "es", beimAnbieter: "es" },
];

const auftragAuf = (language) => ({
  to: TELNYX_TEST_PEER_NUMBER,
  objective: AUFTRAG,
  opening_sentence: satzAusAuftrag(AUFTRAG, language),
  language,
});

describe("Die gewünschte Startsprache gilt für den Anruf", () => {
  const mandanten = vorspannMandanten({ kennung: "sprache_durchreichen", anzahl: SPRACHEN.length + 1, angaben: { ownerName: "Kunde" } });
  const subjectVon = ({ id }) => `sub-${id}`;
  let idp;
  let srv;

  before(async () => {
    idp = await startIdp();
    const { tenants, ...saat } = mandanten.saat;
    srv = await starteHermesAufTestdatenbank({
      env: {
        MCP_AUTH: "oauth",
        OAUTH_ISSUER_URL: idp.issuer,
        MULTI_TENANT: "true",
        WORLD_DEFAULT_LANGUAGE_ENABLED: "false",
        ...mandanten.env,
      },
      seed: seedState({ ...saat, tenants: tenants.map((mandant) => ({ ...mandant, idpSubject: subjectVon(mandant) })) }),
    });
  }, GRENZE);

  after(async () => {
    await srv?.stop();
    await idp?.close();
  }, GRENZE);

  for (const { angefragt, beimAnbieter } of SPRACHEN)
    it(`ein Anruf auf ${angefragt} erreicht den Sprachanbieter als ${beimAnbieter}`, GRENZE, async () => {
      const kunde = mandanten.naechster();
      const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...kunde.kopf },
        body: JSON.stringify(auftragAuf(angefragt)),
      });
      const koerper = await antwort.json();
      assert.equal(antwort.status, HTTP_OK, JSON.stringify(koerper));
      const inhalt = await initInhaltAufTestdatenbank(srv, { callId: koerper.callId });
      assert.equal(inhalt.conversation_config_override.agent.language, beimAnbieter);
    });

  it("place_call über MCP nimmt es an, und der Anruf trägt es", GRENZE, async () => {
    const kunde = mandanten.naechster();
    const token = await idp.sign({ sub: subjectVon(kunde) });
    const ergebnis = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("place_call", auftragAuf("es"))));
    assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
    assert.equal(ergebnis.structuredContent.status, "dialing");
    const anrufe = (await srv.leseSpeicher()).calls.filter(({ tenantId }) => tenantId === kunde.id);
    assert.deepEqual(anrufe.map(({ language }) => language), ["es"]);
  });
});
