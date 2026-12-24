import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { mcpPost, readRpcMessage, seedCall, seedState, toolCall } from "../helpers.js";
import { MCP_WIRE_PATHS_PGLITE } from "../mcp-draht-pfade.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const HTTP_OK = 200;
const ZEITGRENZE_MS = 180_000;
const EIGENE_NUMMER = "+491713920012";
const TAG_S = 86_400;
const DIAGNOSE_FRIST = { DIAGNOSTIC_RETENTION_DAYS: "7" };
const DIAGNOSE_TEXTE = /diagnostic retention|raw transcript of a call to the user's OWN|customer area for the retention period/i;
const ANRUFE_SQL = "SELECT id FROM call WHERE tenant_id = $1";

const mitEigenerNummer = () =>
  seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", firstName: "Jonas", ownerName: "Jonas Beispiel", privateNumber: EIGENE_NUMMER }],
  });

const starteMitEigenerNummer = () =>
  starteHermesAufPglite({
    env: { ALLOWED_COUNTRY_CODES: "+49", ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]), ...DIAGNOSE_FRIST },
    seed: mitEigenerNummer(),
  });

for (const { label, snapshot } of MCP_WIRE_PATHS_PGLITE) {
  test(`#8555 K6.1 place_call (${label}) bietet kein Feld diagnostic an und kein Werkzeugtext verspricht eine Diagnose-Aufbewahrung`, { timeout: ZEITGRENZE_MS }, async () => {
    const { tools } = await snapshot();
    const placeCall = tools.find((tool) => tool.name === "place_call");
    assert.ok(placeCall, "place_call fehlt in tools/list");
    assert.equal("diagnostic" in placeCall.inputSchema.properties, false, "place_call hat kein Eingabefeld diagnostic");
    assert.doesNotMatch(JSON.stringify(tools), DIAGNOSE_TEXTE, "kein Werkzeugtext spricht von einer Diagnose-Aufbewahrung");
  });
}

test("#8555 K6.1 place_call über /mcp an die eigene Nummer mit diagnostic=true startet den Anruf normal, und keine Antwort nennt diagnostic", { timeout: ZEITGRENZE_MS }, async () => {
  const srv = await starteMitEigenerNummer();
  try {
    const auftrag = {
      to: EIGENE_NUMMER,
      objective: "Termin vereinbaren",
      opening_sentence: "Ich rufe an, um einen Termin zu vereinbaren.",
      language: "de",
      diagnostic: true,
    };
    const antwort = await readRpcMessage(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", auftrag)));
    const ergebnis = antwort.result;
    assert.ok(ergebnis, `place_call antwortet ohne Ergebnis: ${JSON.stringify(antwort)}`);
    assert.notEqual(ergebnis.isError, true, `place_call meldet einen Fehler: ${JSON.stringify(ergebnis.content)}`);
    const callId = ergebnis.structuredContent.call_id;
    assert.equal(typeof callId, "string", "place_call nennt die Anruf-ID");
    assert.doesNotMatch(JSON.stringify(ergebnis), /diagnostic/, "die Antwort von place_call nennt kein diagnostic");

    const { rows } = await srv.sql(ANRUFE_SQL, [BOOTSTRAP_TENANT_ID]);
    assert.deepEqual(rows.map((zeile) => zeile.id), [callId], "genau dieser Anruf steht in der Datenbank");

    const gelesen = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}`);
    assert.equal(gelesen.status, HTTP_OK);
    assert.equal("diagnostic" in (await gelesen.json()), false, "GET /api/calls/:id nennt kein diagnostic");
  } finally {
    await srv.stop();
  }
});

test("#8555 K6.1 POST /api/calls an die eigene Nummer mit diagnostic=true startet den Anruf normal, und weder Antwort noch GET /api/calls/:id nennen diagnostic", { timeout: ZEITGRENZE_MS }, async () => {
  const srv = await starteMitEigenerNummer();
  try {
    const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: EIGENE_NUMMER, objective: "Test", opening_sentence: "Es geht um Folgendes: Test.", diagnostic: true }),
    });
    assert.equal(antwort.status, HTTP_OK);
    const json = await antwort.json();
    assert.equal(typeof json.callId, "string", "der Anruf ist gestartet");
    assert.equal("diagnostic" in json, false, "die Antwort von POST /api/calls nennt kein diagnostic");

    const gelesen = await abrufMitFrist(`${srv.localUrl}/api/calls/${json.callId}`);
    assert.equal(gelesen.status, HTTP_OK);
    assert.equal("diagnostic" in (await gelesen.json()), false, "GET /api/calls/:id nennt kein diagnostic");
  } finally {
    await srv.stop();
  }
});

test("#8555 K6.3 die Logzeile [retention] des laufenden Dienstes nennt keine Diagnose-Transkripte, auch mit gesetzter DIAGNOSTIC_RETENTION_DAYS", { timeout: ZEITGRENZE_MS }, async (t) => {
  const vor40Tagen = isoVor(40 * TAG_S);
  const srv = await starteHermesAufPglite({
    env: { RETENTION_DAYS: "30", ...DIAGNOSE_FRIST },
    seed: seedState({ calls: [seedCall({ id: "call_8555_alt", status: "completed", startedAt: vor40Tagen, endedAt: vor40Tagen })] }),
  });
  try {
    await srv.warteBis(t, () => srv.stdout.includes("[retention] geloescht"));
    const zeile = srv.stdout.split("\n").find((eintrag) => eintrag.includes("[retention] geloescht"));
    assert.match(zeile, /1 Calls/, "der Lauf hat den alten Anruf gelöscht");
    assert.doesNotMatch(zeile, /Diagnose/, "die Logzeile nennt keine Diagnose-Transkripte");
  } finally {
    await srv.stop();
  }
});
