import assert from "node:assert/strict";
import { before, test } from "node:test";

import { planProfileFor } from "../../src/begriffe/plans.ts";
import {
  mcpPost,
  readToolResult,
  seedState,
  startIdp,
  toolCall,
  EL_OUTBOUND_BOOT_ENV,
} from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { registerTools } from "../../src/mcp/mcp-tools.ts";
import { starteJsonAttrappe } from "./attrappen-server.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const TENANT = "t_na_eins";
const FREMD = "t_na_zwei";
const SUB = "sub-na-eins";
const SUB_FREMD = "sub-na-zwei";
const ABSENDER = { [TENANT]: "+4915110000091", [FREMD]: "+4915110000092" };
const ZIEL_EINGABE = "+49 211 5550142";
const ZIEL_NORMALISIERT = "+492115550142";
const ZEITGRENZE = { timeout: 120_000 };
const PLAETZE_FRUEHERER_ANRUFE_FREI_SQL = "DELETE FROM leitungsplatz";
const AUFTRAG = "Ich möchte einen Haarschnitt für Donnerstagvormittag buchen.";

const kunde = (id, idpSubject) => ({ id, idpSubject, status: "active", ownerName: `${id} Kunde`, kycLevel: "card", ...kontingentSaat() });

function seed() {
  return seedState({
    tenants: [kunde(TENANT, SUB), kunde(FREMD, SUB_FREMD)],
    profiles: { [TENANT]: planProfileFor("business"), [FREMD]: planProfileFor("business") },
    numbers: Object.entries(ABSENDER).map(([tenantId, e164]) => ({
      id: `num_${tenantId}`,
      e164,
      tenantId,
      provider: "telnyx",
      status: "active",
      providerNumberId: null,
      providerAgentPhoneNumberId: "phnum_h2t1_1",
    })),
  });
}

let srv;
let idp;

before(async (t) => {
  idp = await startIdp();
  t.after(() => idp.close());
  srv = await starteHermesAufTestdatenbank({
    env: {
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: idp.issuer,
      MULTI_TENANT: "true",
      ...EL_OUTBOUND_BOOT_ENV,
      ...vorspannMandantenUmgebung(Object.keys(ABSENDER)),
      MCP_UI_ENABLED: "true",
    },
    seed: seed(),
  });
  t.after(() => srv.stop());
}, ZEITGRENZE);

const werkzeug = async (sub, name, args) =>
  readToolResult(await mcpPost(`${srv.localUrl}/mcp`, await idp.sign({ sub }), toolCall(name, args)));

async function rufeAn(to) {
  const gestartet = await werkzeug(SUB, "place_call", { to, objective: AUFTRAG, opening_sentence: AUFTRAG, language: "de" });
  assert.notEqual(gestartet.isError, true, JSON.stringify(gestartet));
  return gestartet.structuredContent;
}

test("anruf-nummer-auftrag K1: place_call, get_call_status und get_call_result nennen Nummer und Auftrag des Anrufs", ZEITGRENZE, async () => {
  await srv.sql(PLAETZE_FRUEHERER_ANRUFE_FREI_SQL);
  const gestartet = await rufeAn("+49 211 5550142");
  assert.equal(gestartet.to, "+492115550142");
  assert.equal(gestartet.objective, AUFTRAG);
  const callId = gestartet.call_id;

  const status = await werkzeug(SUB, "get_call_status", { call_id: callId, language: "de" });
  assert.equal(status.structuredContent.to, ZIEL_NORMALISIERT);
  assert.equal(status.structuredContent.objective, AUFTRAG);

  const abgebrochen = await werkzeug(SUB, "cancel_call", { call_id: callId });
  assert.notEqual(abgebrochen.isError, true, JSON.stringify(abgebrochen));
  const ergebnis = await werkzeug(SUB, "get_call_result", { call_id: callId, language: "de" });
  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  assert.equal(ergebnis.structuredContent.to, ZIEL_NORMALISIERT);
  assert.equal(ergebnis.structuredContent.objective, AUFTRAG);
});

test("anruf-nummer-auftrag K1: ein fremder Mandant bekommt weder Nummer noch Auftrag eines fremden Anrufs", ZEITGRENZE, async () => {
  await srv.sql(PLAETZE_FRUEHERER_ANRUFE_FREI_SQL);
  const { call_id: callId } = await rufeAn("+49 211 5550143");
  const fremd = await werkzeug(SUB_FREMD, "get_call_status", { call_id: callId, language: "de" });
  assert.equal(fremd.isError, true);
  assert.doesNotMatch(JSON.stringify(fremd), /5550143|Haarschnitt/);
});

function werkzeugeOhneServer() {
  const handlers = new Map();
  registerTools({ registerTool: (name, config, handler) => handlers.set(name, handler), registerResource() {} }, mitTexterzeugung({ identity: null }));
  return handlers;
}

async function mitGateway(antwort, aktion) {
  const attrappe = await starteJsonAttrappe(antwort);
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = attrappe.url;
  try {
    return await aktion(werkzeugeOhneServer());
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    await attrappe.close();
  }
}

test("anruf-nummer-auftrag K1: ein Anruf ohne Nummer und Auftrag liefert null statt undefined", async () => {
  const status = await mitGateway({ status: "active", transcript: [] }, (tools) => tools.get("get_call_status")({ call_id: "call_1", language: "en" }));
  assert.equal(status.structuredContent.to, null);
  assert.equal(status.structuredContent.objective, null);
  const gestartet = await mitGateway({ callId: "call_2", startedAt: "2026-11-18T08:00:00.000Z" }, (tools) =>
    tools.get("place_call")({ to: ZIEL_EINGABE, objective: AUFTRAG, opening_sentence: AUFTRAG, language: "de" }),
  );
  assert.equal(gestartet.structuredContent.to, null);
  assert.equal(gestartet.structuredContent.objective, null);
});

test("anruf-nummer-auftrag K1: eingeschränkte Daten im Auftrag werden beim Lesen maskiert", async () => {
  const goal = "Zahle mit 4111 1111 1111 1111 und buche";
  const status = await mitGateway({ status: "active", transcript: [], to: ZIEL_NORMALISIERT, goal }, (tools) =>
    tools.get("get_call_status")({ call_id: "call_1", language: "en" }),
  );
  assert.equal(status.structuredContent.to, ZIEL_NORMALISIERT);
  assert.doesNotMatch(status.structuredContent.objective, /4111/);
  assert.match(status.structuredContent.objective, /^Zahle mit .+ und buche$/);
});

test("anruf-nummer-auftrag K1: ein erneuter place_call an dieselbe Nummer liefert dieselben Felder als deduplizierter Anruf", ZEITGRENZE, async () => {
  await srv.sql(PLAETZE_FRUEHERER_ANRUFE_FREI_SQL);
  const erster = await rufeAn("+49 211 5550144");
  const zweiter = await rufeAn("+49 211 5550144");
  assert.equal(zweiter.call_id, erster.call_id);
  assert.equal(zweiter.deduplicated, true);
  assert.equal(zweiter.to, "+492115550144");
  assert.equal(zweiter.objective, AUFTRAG);
});
