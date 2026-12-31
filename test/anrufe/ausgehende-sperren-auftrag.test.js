import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { mcpPost, readToolResult, seedState, toolCall } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { ANBIETER_WIRD_GEWAEHLT, BASIS_ENV, HTTP_BAD_REQUEST, ZIEL, neueAnrufe, rufe, wahlenBeimAnbieter } from "../helpers/ausgehende-sperren.js";

const BETREIBER = null;
const PREMIUM_NUMMER = "+4990090012345";
const ANDERES_ZIEL = "+4915112345679";

let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({
    env: { ...BASIS_ENV, ...vorspannMandantenUmgebung([BOOTSTRAP_TENANT_ID]), ...ANBIETER_WIRD_GEWAEHLT, MULTI_TENANT: "false" },
    seed: seedState({ tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ownerName: "Jonas Beispiel" }] }),
  });
});

after(() => srv?.stop());

const anrufeZu = async (nummer) => (await neueAnrufe(srv)).filter(({ to }) => to === nummer);

async function placeCall(to) {
  const auftrag = { to, objective: "Termin", opening_sentence: "Es geht um Folgendes: Termin.", language: "de" };
  return readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", auftrag)));
}

for (const [feld, max] of [
  ["objective", 500],
  ["briefing", 5000],
  ["constraints", 2000],
]) {
  test(`Ist ${feld} länger als ${max} Zeichen, nennt Hermes Feld und Grenze und ruft nicht an`, async () => {
    const vorher = wahlenBeimAnbieter(srv);
    const antwort = await rufe(srv, BETREIBER, { to: ANDERES_ZIEL, [feld]: "x".repeat(max + 1) });
    assert.equal(antwort.status, HTTP_BAD_REQUEST, JSON.stringify(antwort.body));
    assert.deepEqual(antwort.body, { error: "too_long", field: feld, max });
    assert.deepEqual(await anrufeZu(ANDERES_ZIEL), []);
    assert.equal(wahlenBeimAnbieter(srv), vorher, "beim Anbieter wird nicht gewählt");
  });
}

test("Eine Premiumnummer ruft place_call nicht an und nennt den Grund auch bei deutschem Auftrag auf Englisch", async () => {
  const vorher = wahlenBeimAnbieter(srv);
  const ergebnis = await placeCall(PREMIUM_NUMMER);
  assert.equal(ergebnis.isError, true);
  assert.equal(ergebnis.content[0].text, "This number cannot be called (emergency, premium-rate or service number). No call was placed.");
  assert.deepEqual(await anrufeZu(PREMIUM_NUMMER), []);
  assert.equal(wahlenBeimAnbieter(srv), vorher, "beim Anbieter wird nicht gewählt");
});

test("Eine erlaubte Nummer wählt place_call beim Anbieter genau einmal", async () => {
  const vorher = wahlenBeimAnbieter(srv);
  const ergebnis = await placeCall(ZIEL);
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  assert.match(ergebnis.structuredContent.call_id, /^call_/);
  assert.equal(wahlenBeimAnbieter(srv), vorher + 1);
});
