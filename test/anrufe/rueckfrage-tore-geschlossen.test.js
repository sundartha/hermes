import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { TELNYX_TEST_PEER_NUMBER, mcpPost, readToolResult, seedState, startIdp, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const AUFTRAG = "Termin vereinbaren";
const genannteTore = (text) => [...text.matchAll(/\[(\w+)\]/g)].map(([, tor]) => tor);

function hinweiseNachStartzeile(text) {
  const ende = text.indexOf("}") + 1;
  return text.slice(ende).split("\n").filter(Boolean);
}

const FAELLE = [
  { name: "Erlaubt der Kunde Rückfragen, nennt die Antwort nur dieses Tor und dazu die Werkzeug-Freigabe", allowConsult: true, sprache: "de", geschlossen: ["in_call"], anzahlHinweise: 2 },
  { name: "Erlaubt der Kunde keine Rückfragen, nennt die Antwort beide Tore", allowConsult: false, sprache: "fr", geschlossen: ["mandant", "in_call"], anzahlHinweise: 1 },
];

describe("place_call, während Rückfragen im Gespräch serverweit aus sind: Der Anruf startet, und die Antwort sagt, warum Rückfragen nicht gehen", () => {
  const mandanten = vorspannMandanten({ kennung: "tore_in_call", anzahl: FAELLE.length, angaben: { ownerName: "Tore Kunde" } });
  const vorbereitet = FAELLE.map((fall) => ({ ...fall, kunde: mandanten.naechster() }));
  const subjectVon = ({ id }) => `sub-${id}`;
  let idp;
  let srv;

  before(async () => {
    idp = await startIdp();
    const { tenants, profiles, numbers } = mandanten.saat;
    srv = await starteHermesAufTestdatenbank({
      env: {
        MCP_AUTH: "oauth",
        OAUTH_ISSUER_URL: idp.issuer,
        MULTI_TENANT: "true",
        ...mandanten.env,
        CONSULT_ENABLED: "true",
        ASSISTANT_CONTEXT_ENABLED: "true",
        IN_CALL_CONSULT_ENABLED: "false",
      },
      seed: seedState({
        numbers,
        tenants: tenants.map((mandant) => ({ ...mandant, idpSubject: subjectVon(mandant) })),
        profiles: Object.fromEntries(vorbereitet.map(({ kunde, allowConsult }) => [kunde.id, { ...profiles[kunde.id], allowConsult }])),
      }),
    });
  }, GRENZE);

  after(async () => {
    await srv?.stop();
    await idp?.close();
  }, GRENZE);

  for (const { name, kunde, sprache, geschlossen, anzahlHinweise } of vorbereitet)
    it(name, GRENZE, async () => {
      const auftrag = { to: TELNYX_TEST_PEER_NUMBER, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG, sprache), language: sprache };
      const token = await idp.sign({ sub: subjectVon(kunde) });
      const ergebnis = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("place_call", auftrag)));
      assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
      assert.equal(ergebnis.structuredContent.status, "dialing");
      const hinweise = hinweiseNachStartzeile(ergebnis.content[0].text);
      assert.deepEqual(genannteTore(hinweise.join("\n")), geschlossen);
      assert.equal(hinweise.length, anzahlHinweise, hinweise.join("\n"));
    });
});
