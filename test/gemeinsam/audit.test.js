import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mcpPost, readToolResult } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAbbrechendeAttrappe } from "./vorspann-fahrzeug.js";

const GRENZE = Object.freeze({ timeout: 120_000 });

let srv;
let abbrechend;
before(async () => {
  abbrechend = await starteAbbrechendeAttrappe("audit", [BOOTSTRAP_TENANT_ID]);
  srv = await starteHermesAufTestdatenbank({ env: { ...abbrechend.env, MCP_AUTH_TOKEN: "geheimes-mcp-token" } });
}, GRENZE);
after(async () => {
  await srv?.stop();
  await abbrechend?.close();
});

async function protokollWaehrend(t, { bis }, lauf) {
  const beginn = srv.stdout.length;
  const neues = () => srv.stdout.slice(beginn);
  await lauf();
  await srv.warteBis(t, () => bis.test(neues()));
  return neues();
}

test("Startet ein Kunde einen Anruf, steht die gewählte Nummer nicht im Protokoll", GRENZE, async (t) => {
  const protokoll = await protokollWaehrend(t, { bis: /\[audit\] place_call ip=/ }, async () => {
    const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: "+4915112345678", objective: "Termin", opening_sentence: "Es geht um Folgendes: Termin." }),
    });
    assert.equal(antwort.status, 500, "der Anbieter bricht den Anrufstart ab");
  });
  assert.equal(protokoll.includes("4915112345678"), false, `die Nummer steht im Klartext im Protokoll: ${protokoll}`);
});

test("Meldet sich ein Assistent mit richtigem oder falschem MCP-Token an, steht keines der beiden im Protokoll", GRENZE, async (t) => {
  const werkzeugliste = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  const protokoll = await protokollWaehrend(t, { bis: /\[audit\] auth_failed ip=\S+ path=\/mcp/ }, async () => {
    const angenommen = await mcpPost(`${srv.localUrl}/mcp`, "geheimes-mcp-token", werkzeugliste);
    assert.equal(angenommen.status, 200);
    await readToolResult(angenommen);
    const abgelehnt = await mcpPost(`${srv.localUrl}/mcp`, "falsches-token", werkzeugliste);
    assert.equal(abgelehnt.status, 401);
  });
  assert.equal(protokoll.includes("geheimes-mcp-token"), false, "das richtige Token steht im Klartext im Protokoll");
  assert.equal(protokoll.includes("falsches-token"), false, "das falsche Token steht im Klartext im Protokoll");
});
