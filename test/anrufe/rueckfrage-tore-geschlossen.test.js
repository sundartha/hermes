import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { TELNYX_TEST_PEER_NUMBER, mcpPost, readToolResult, seedState, startIdp, toolCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const AUFTRAG = "Termin vereinbaren";
const ALLE_SPRACHEN = ["de", "en", "fr"];

const LAGEN = [
  {
    lage: "Rückfragen sind serverweit aus",
    kennung: "tore_master",
    env: { CONSULT_ENABLED: "false", ASSISTANT_CONTEXT_ENABLED: "true", IN_CALL_CONSULT_ENABLED: "true" },
    faelle: [
      { allowConsult: true, geschlossen: ["master"], anzahlHinweise: 1 },
      { allowConsult: false, geschlossen: ["master", "mandant"], anzahlHinweise: 1 },
    ],
  },
  {
    lage: "nur Rückfragen im Gespräch sind serverweit aus",
    kennung: "tore_in_call",
    env: { CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true", IN_CALL_CONSULT_ENABLED: "false" },
    faelle: [
      { allowConsult: true, geschlossen: ["in_call"], anzahlHinweise: 2 },
      { allowConsult: false, geschlossen: ["mandant", "in_call"], anzahlHinweise: 1 },
    ],
  },
];

const genannteTore = (text) => [...text.matchAll(/\[(\w+)\]/g)].map(([, tor]) => tor);

function hinweiseNachStartzeile(text) {
  const ende = text.indexOf("}") + 1;
  return text.slice(ende).split("\n").filter(Boolean);
}

for (const { lage, kennung, env, faelle } of LAGEN)
  describe(`place_call, ${lage}: der Anruf startet und die Antwort nennt genau die geschlossenen Tore`, () => {
    const mandanten = vorspannMandanten({ kennung, anzahl: faelle.length * ALLE_SPRACHEN.length, angaben: { ownerName: "Tore Kunde" } });
    const vorbereitet = faelle.map((fall) => ({ ...fall, anrufe: ALLE_SPRACHEN.map((language) => ({ language, kunde: mandanten.naechster() })) }));
    const subjectVon = ({ id }) => `sub-${id}`;
    let idp;
    let srv;

    before(async () => {
      idp = await startIdp();
      const { tenants, profiles, numbers } = mandanten.saat;
      srv = await starteHermesAufTestdatenbank({
        env: { MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, MULTI_TENANT: "true", ...mandanten.env, ...env },
        seed: seedState({
          numbers,
          tenants: tenants.map((mandant) => ({ ...mandant, idpSubject: subjectVon(mandant) })),
          profiles: Object.fromEntries(
            vorbereitet.flatMap(({ anrufe, allowConsult }) =>
              anrufe.map(({ kunde }) => [kunde.id, { ...profiles[kunde.id], allowConsult }]),
            ),
          ),
        }),
      });
    }, GRENZE);

    after(async () => {
      await srv?.stop();
      await idp?.close();
    }, GRENZE);

    async function rufeAn({ language, kunde }) {
      const auftrag = { to: TELNYX_TEST_PEER_NUMBER, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG, language), language };
      const token = await idp.sign({ sub: subjectVon(kunde) });
      const ergebnis = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, token, toolCall("place_call", auftrag)));
      assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
      assert.equal(ergebnis.structuredContent.status, "dialing");
      const gespeichert = (await srv.leseSpeicher()).calls.filter(({ tenantId }) => tenantId === kunde.id);
      assert.deepEqual(gespeichert.map(({ id }) => id), [ergebnis.structuredContent.call_id]);
      return hinweiseNachStartzeile(ergebnis.content[0].text);
    }

    for (const { allowConsult, geschlossen, anzahlHinweise, anrufe } of vorbereitet)
      it(`Mandant ${allowConsult ? "erlaubt" : "erlaubt keine"} Rückfragen: geschlossen ${geschlossen.join(", ")}, in jeder Anrufsprache derselbe Hinweis`, GRENZE, async () => {
        const jeSprache = [];
        for (const anruf of anrufe) jeSprache.push(await rufeAn(anruf));

        const [erste] = jeSprache;
        assert.deepEqual(genannteTore(erste.join("\n")), geschlossen);
        assert.equal(erste.length, anzahlHinweise, `Tor-Hinweis, bei erlaubter Rückfrage auch der Hinweis auf die Werkzeug-Freigabe: ${erste.join("\n")}`);
        for (const hinweise of jeSprache) assert.deepEqual(hinweise, erste);
      });
  });
