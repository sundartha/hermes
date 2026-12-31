import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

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
const ACHTZIG_ZEICHEN = "a".repeat(80);
const UEBER_DIE_ROUTE = [
  { fall: "Ein Name mit 80 Zeichen steht am Anruf", eingabe: ACHTZIG_ZEICHEN, name: ACHTZIG_ZEICHEN, kunde: kunde("achtzig", "+4915110000094"), to: "+49 211 5550145" },
  { fall: "Ist der Name 81 Zeichen lang, startet der Anruf ohne Namen", eingabe: "a".repeat(81), name: null, kunde: kunde("zu_lang", "+4915110000095"), to: "+49 211 5550146" },
  { fall: "Besteht der Name nur aus Leerraum, startet der Anruf ohne Namen", eingabe: "   ", name: null, kunde: kunde("leerraum", "+4915110000096"), to: "+49 211 5550144" },
  { fall: "Ist der Name kein Text, startet der Anruf ohne Namen", eingabe: 42, name: null, kunde: kunde("kein_text", "+4915110000097"), to: "+49 211 5550147" },
];
const KUNDEN = [PER_WERKZEUG, ...UEBER_DIE_ROUTE.map((zeile) => zeile.kunde)];
const AUFTRAG = "Ich möchte einen Haarschnitt für Donnerstagvormittag buchen.";
const GRENZE = { timeout: 120_000 };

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

for (const { fall, eingabe, name, kunde: anrufender, to } of UEBER_DIE_ROUTE)
  test(`Anruf über die Anruf-Route: ${fall}`, GRENZE, async () => {
    assert.equal(await gespeicherterName(await perRoute(anrufender, to, eingabe)), name);
  });
