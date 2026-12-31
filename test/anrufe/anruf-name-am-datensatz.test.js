import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

import { gegenstelleName } from "../../src/begriffe/anrufe.ts";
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
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandantenUmgebung, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const kunde = (name, nummer) => ({ id: `t_nd_${name}`, sub: `sub-nd-${name}`, nummer });
const PER_WERKZEUG = kunde("werkzeug", "+4915110000093");
const PER_ROUTE = kunde("route", "+4915110000094");
const PER_ROUTE_ZU_LANG = kunde("route_zu_lang", "+4915110000095");
const KUNDEN = [PER_WERKZEUG, PER_ROUTE, PER_ROUTE_ZU_LANG];
const AUFTRAG = "Ich möchte einen Haarschnitt für Donnerstagvormittag buchen.";
const GRENZE = { timeout: 120_000 };

const ACHTZIG_ZEICHEN = "a".repeat(80);

for (const { fall, eingabe, name } of [
  { fall: "ein Name mit Leerraum am Rand wird bereinigt", eingabe: "  Salon Mia ", name: "Salon Mia" },
  { fall: "80 Zeichen sind erlaubt", eingabe: ACHTZIG_ZEICHEN, name: ACHTZIG_ZEICHEN },
  { fall: "81 Zeichen sind zu lang", eingabe: "a".repeat(81), name: null },
  { fall: "ohne Angabe gibt es keinen Namen", eingabe: undefined, name: null },
  { fall: "null ist kein Name", eingabe: null, name: null },
  { fall: "ein leerer Text ist kein Name", eingabe: "", name: null },
  { fall: "nur Leerraum ist kein Name", eingabe: "   ", name: null },
  { fall: "eine Zahl ist kein Name", eingabe: 42, name: null },
])
  test(`Name der Gegenstelle: ${fall}`, () => {
    assert.equal(gegenstelleName(eingabe), name);
  });

const seed = () =>
  seedState({
    tenants: KUNDEN.map(({ id, sub }) => ({ id, idpSubject: sub, status: "active", ownerName: "Nd Kunde", kycLevel: "card", ...kontingentSaat() })),
    profiles: Object.fromEntries(KUNDEN.map(({ id }) => [id, { ...planProfileFor("business"), maxCallsPerHour: 100 }])),
    numbers: KUNDEN.map(({ id, nummer }) => vorspannSeedNummer({ tenantId: id, nummer })),
  });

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
      MCP_UI_ENABLED: "true",
    },
    seed: seed(),
  });
}, GRENZE);

after(async () => {
  await srv?.stop();
  await idp?.close();
});

const auftrag = (to, recipientName) => ({ to, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG), language: "de", recipient_name: recipientName });

async function gespeicherterName(callId) {
  const { calls } = await srv.leseSpeicher();
  return calls.find((call) => call.id === callId).recipientName;
}

async function perWerkzeug(to, recipientName) {
  const antwort = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, await idp.sign({ sub: PER_WERKZEUG.sub }), toolCall("place_call", auftrag(to, recipientName))));
  assert.notEqual(antwort.isError, true, JSON.stringify(antwort));
  return antwort.structuredContent.call_id;
}

async function perRoute({ id }, to, recipientName) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Internal-Tenant": id },
    body: JSON.stringify(auftrag(to, recipientName)),
  });
  const koerper = await antwort.json();
  assert.equal(antwort.status, 200, JSON.stringify(koerper));
  return koerper.callId;
}

test("Nennt der Assistent bei place_call einen Namen, steht er bereinigt am Anruf, auch nach einem Neustart", GRENZE, async () => {
  const callId = await perWerkzeug("+49 211 5550142", "  Salon Mia ");
  assert.equal(await gespeicherterName(callId), "Salon Mia");
  srv = await srv.neustart();
  assert.equal(await gespeicherterName(callId), "Salon Mia", "nach dem Neustart");
});

test("Kommt der Anruf über die Anruf-Route, steht ein Name mit 80 Zeichen am Anruf", GRENZE, async () => {
  assert.equal(await gespeicherterName(await perRoute(PER_ROUTE, "+49 211 5550145", ACHTZIG_ZEICHEN)), ACHTZIG_ZEICHEN);
});

test("Ist der Name über die Anruf-Route 81 Zeichen lang, startet der Anruf trotzdem, ohne Namen", GRENZE, async () => {
  assert.equal(await gespeicherterName(await perRoute(PER_ROUTE_ZU_LANG, "+49 211 5550146", "a".repeat(81))), null);
});
