import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { planProfileFor } from "../../src/begriffe/plans.ts";
import {
  mcpPost,
  readToolResult,
  seedState,
  startIdp,
  toolCall,
  EL_OUTBOUND_BOOT_ENV,
} from "../helpers.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const OHNE_PRIVATE_NUMMER = { id: "t_ob_ohne_private", sub: "sub-ob-ohne-private", absender: "+4915110000081" };
const MIT_PRIVATER_NUMMER = { id: "t_ob_mit_privater", sub: "sub-ob-mit-privater", absender: "+4915110000083" };
const NICHT_FREIGESCHALTET = { id: "t_ob_nicht_frei", sub: "sub-ob-nicht-frei", absender: "+4915110000082" };
const KUNDEN = [OHNE_PRIVATE_NUMMER, MIT_PRIVATER_NUMMER, NICHT_FREIGESCHALTET];

const kunde = ({ id, sub }, zusatz) => ({ id, idpSubject: sub, status: "active", ownerName: `${id} Kunde`, ...kontingentSaat(), ...zusatz });

const saat = () =>
  seedState({
    tenants: [
      kunde(OHNE_PRIVATE_NUMMER, { kycLevel: "card" }),
      kunde(MIT_PRIVATER_NUMMER, { kycLevel: "card", privateNumber: "+4915110000077" }),
      kunde(NICHT_FREIGESCHALTET, {}),
    ],
    profiles: Object.fromEntries(KUNDEN.map(({ id }) => [id, planProfileFor("business")])),
    numbers: KUNDEN.map(({ id, absender }) => ({
      id: `num_${id}`,
      e164: absender,
      tenantId: id,
      provider: "telnyx",
      status: "active",
      providerNumberId: null,
      providerAgentPhoneNumberId: `phnum_${id}`,
    })),
  });

describe("place_call startet den Anruf sofort, ohne dass der Kunde ihn noch einmal bestätigt", () => {
  let idp;
  let srv;

  before(async () => {
    idp = await startIdp();
    srv = await starteHermesAufTestdatenbank({
      env: {
        MCP_AUTH: "oauth",
        OAUTH_ISSUER_URL: idp.issuer,
        MULTI_TENANT: "true",
        ...EL_OUTBOUND_BOOT_ENV,
        ...vorspannMandantenUmgebung(KUNDEN.map(({ id }) => id)),
      },
      seed: saat(),
    });
  }, GRENZE);

  after(async () => {
    await srv?.stop();
    await idp?.close();
  }, GRENZE);

  async function rufeAn({ id, sub }, to) {
    const auftrag = { to, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren.", language: "de" };
    const antwort = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, await idp.sign({ sub }), toolCall("place_call", auftrag)));
    const anrufe = (await srv.leseSpeicher()).calls.filter(({ tenantId }) => tenantId === id);
    return { antwort, anrufe: anrufe.map((anruf) => ({ id: anruf.id, to: anruf.to })) };
  }

  for (const { name, auftraggeber, gewaehlt, to } of [
    { name: "an eine fremde Nummer", auftraggeber: OHNE_PRIVATE_NUMMER, gewaehlt: "+4915112340097", to: "+4915112340097" },
    { name: "an die eigene private Nummer in nationaler Schreibweise", auftraggeber: MIT_PRIVATER_NUMMER, gewaehlt: "015110000077", to: "+4915110000077" },
  ])
    it(`Genau ein Anruf startet ${name}`, GRENZE, async () => {
      const { antwort, anrufe } = await rufeAn(auftraggeber, gewaehlt);
      assert.notEqual(antwort.isError, true, JSON.stringify(antwort));
      assert.equal(antwort.structuredContent.status, "dialing");
      assert.deepEqual(anrufe, [{ id: antwort.structuredContent.call_id, to }]);
    });

  it("Ist der Kunde nicht freigeschaltet, startet kein Anruf, und die Antwort sagt, was fehlt", GRENZE, async () => {
    const { antwort, anrufe } = await rufeAn(NICHT_FREIGESCHALTET, "+4915112340097");
    assert.equal(antwort.isError, true);
    assert.match(antwort.content[0].text, /require a verified identity.*No call was placed/);
    assert.deepEqual(anrufe, []);
  });
});
