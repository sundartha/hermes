import { test } from "node:test";
import assert from "node:assert/strict";
import { seedState, mcpPost, toolCall, readToolResult } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { HTTP_FORBIDDEN, BASIS_ENV, ZIEL, aufbau, mitServer, rufe, anrufeVon } from "../helpers/ausgehende-sperren.js";

const KOPIE_SETZEN_SQL = "UPDATE tenant SET abo_zustand = $2 WHERE id = $1";
const ANDERES_ZIEL = "+4915112345679";
const ABLEHNUNG = "Outbound calls are not enabled for your Hermes account. No call was placed. Please check your account status in the Hermes dashboard.";

const kopieSetzen = (srv, tenantId, zustand) => srv.sql(KOPIE_SETZEN_SQL, [tenantId, zustand]);

function abgelehntWegenAbo(antwort, fall) {
  assert.equal(antwort.status, HTTP_FORBIDDEN, `${fall}: ${JSON.stringify(antwort.body)}`);
  assert.equal(antwort.body.reason, "abo", `${fall}: Grund abo`);
}

test("Kriterium 8: Kopie zahlung_offen oder beendet lehnt den Anruf mit Grund abo ab, auch mit Profil unrestricted oder eingetragener Nummer", async () => {
  const faelle = [
    { name: "offen", zustand: "zahlung_offen" },
    { name: "beendet", zustand: "beendet" },
    { name: "offenfrei", zustand: "zahlung_offen" },
    { name: "beendetfrei", zustand: "beendet" },
    { name: "offennummer", zustand: "zahlung_offen" },
  ];
  const profile = {
    offenfrei: { unrestricted: true },
    beendetfrei: { unrestricted: true },
    offennummer: { allowedNumbers: [ZIEL] },
  };
  await mitServer({ seed: aufbau(faelle.map(({ name }) => ({ name })), { profile }) }, async (srv) => {
    for (const { name, zustand } of faelle) {
      await kopieSetzen(srv, `t-${name}`, zustand);
      abgelehntWegenAbo(await rufe(srv, name), `${name} mit Kopie ${zustand}`);
      assert.deepEqual(await anrufeVon(srv, name), [], `${name}: kein Anruf entsteht`);
    }
  });
});

async function placeCall(srv, to) {
  const auftrag = { to, objective: "Termin", opening_sentence: "Es geht um Folgendes: Termin.", language: "de" };
  return readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", auftrag)));
}

test("Kriterium 8: Mit aktivem Abo ruft place_call über MCP an; ist danach die Zahlung offen, liest der Kunde, dass sein Konto nicht anrufen darf, und kein weiterer Anruf entsteht", async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    env: { ...BASIS_ENV, ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]), MULTI_TENANT: "false" },
    seed: seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" }] }),
  });
  t.after(() => srv.stop());
  const angerufene = async () => (await srv.leseSpeicher()).calls.map(({ to }) => to);
  await kopieSetzen(srv, BOOTSTRAP_TENANT_ID, "aktiv");
  const mitAktivemAbo = await placeCall(srv, ZIEL);
  assert.notEqual(mitAktivemAbo.isError, true, JSON.stringify(mitAktivemAbo));
  assert.deepEqual(await angerufene(), [ZIEL], "mit aktivem Abo");

  await kopieSetzen(srv, BOOTSTRAP_TENANT_ID, "zahlung_offen");
  const beiOffenerZahlung = await placeCall(srv, ANDERES_ZIEL);

  assert.deepEqual({ abgelehnt: beiOffenerZahlung.isError, text: beiOffenerZahlung.content[0].text }, { abgelehnt: true, text: ABLEHNUNG });
  assert.deepEqual(await angerufene(), [ZIEL], "bei offener Zahlung kommt kein Anruf dazu");
});
