import assert from "node:assert/strict";

import { planProfileFor } from "../../src/plans.ts";
import { readToolResult, seedCall, seedState, startIdp, toolCall } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { beinLegtAuf, vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { platzhalterIn, starteUebersetzungsmodell } from "./uebersetzungsmodell-attrappe.js";

export const MANDANT = Object.freeze({ id: "t_beschriftung", sub: "sub-beschriftung" });
export const MANDANT_OHNE_FREIGABE = Object.freeze({ id: "t_beschriftung_ohne_freigabe", sub: "sub-beschriftung-ohne-freigabe" });
export const GEGENSTELLE = "+4915112340095";
export const BESCHRIFTUNGEN = "hermes/labels";
export const DEPLOY_TOKEN = "beschriftung-deploy-token-mindestens-32-zeichen";

const SENDER = "+4915110000095";
const LAUFENDE_ANRUFE = new Set(["queued", "dialing", "ringing", "active"]);
const FRIST_BIS_ANRUF_BEENDET_MS = 20000;
const WARTEZEIT_UEBER_DIE_FRIST_DER_ERZEUGUNG_MS = 15000;
const ANRUFE_JE_STUNDE = 100;
const VORSPANN_ENV = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_RESULT_POLL_MS: "150",
});

const STICHPROBE_DES_ENGLISCHEN_BESTANDS = Object.freeze([
  "Hermes · Call",
  "Hermes · Recent Calls",
  "Recent calls",
  "{n} calls",
  "{n} call",
  "Hermes is calling {name}.",
  "The call to {name} is done.",
]);

export function angefragterBestand(modell) {
  const schluessel = modell.schluessel();
  assert.ok(
    modell.anfragen() > 0 && schluessel.length > 0,
    "das Uebersetzungsmodell wird mit dem englischen Schluesselbestand (als JSON-Liste oder -Objekt) gefragt",
  );
  for (const eintrag of STICHPROBE_DES_ENGLISCHEN_BESTANDS) {
    assert.ok(schluessel.includes(eintrag), `der angefragte Bestand enthaelt den englischen Schluessel "${eintrag}"`);
  }
  return schluessel;
}

export const beendeterAnruf = ({ id, tenantId = MANDANT.id, language }) =>
  seedCall({
    id,
    tenantId,
    to: GEGENSTELLE,
    language,
    status: "completed",
    startedAt: "2026-12-09T09:00:00.000Z",
    answeredAt: "2026-12-09T09:00:00.000Z",
    endedAt: "2026-12-09T09:01:00.000Z",
    summary: null,
  });

function bestand(calls) {
  const gesaet = seedState({
    calls,
    tenants: [
      { id: MANDANT.id, idpSubject: MANDANT.sub, status: "active", ownerName: "Kunde", kycLevel: "card" },
      { id: MANDANT_OHNE_FREIGABE.id, idpSubject: MANDANT_OHNE_FREIGABE.sub, status: "active", ownerName: "Ohne Freigabe" },
    ],
    profiles: { [MANDANT.id]: { ...planProfileFor("business"), maxCallsPerHour: ANRUFE_JE_STUNDE } },
    numbers: [
      {
        id: `num_${MANDANT.id}`,
        e164: SENDER,
        tenantId: MANDANT.id,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
        providerAgentPhoneNumberId: "phnum_beschriftung_1",
      },
    ],
  });
  return { ...gesaet, settings: { [MANDANT.id]: {}, [MANDANT_OHNE_FREIGABE.id]: {} } };
}

export async function mitBeschriftungsServer(calls, lauf) {
  const idp = await startIdp();
  const modell = await starteUebersetzungsmodell();
  const lage = { srv: null };
  try {
    lage.srv = await starteHermesAufPglite({
      env: {
        MCP_AUTH: "oauth",
        OAUTH_ISSUER_URL: idp.issuer,
        MULTI_TENANT: "true",
        MCP_UI_ENABLED: "true",
        ANTHROPIC_BASE_URL: modell.url,
        HERMES_DEPLOY_TOKEN: DEPLOY_TOKEN,
        ...VORSPANN_ENV,
        ...vorspannMandantenUmgebung([MANDANT.id]),
      },
      seed: bestand(calls),
    });
    const werkzeugFuer = (sub) => async (name, args) => {
      const anfrage = {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${await idp.sign({ sub })}`,
        },
        body: JSON.stringify(toolCall(name, args)),
      };
      return readToolResult(await abrufMitFrist(`${lage.srv.localUrl}/mcp`, anfrage, { wartezeitMs: WARTEZEIT_UEBER_DIE_FRIST_DER_ERZEUGUNG_MS }));
    };
    const neustart = async () => {
      lage.srv = await lage.srv.neustart();
      return lage.srv;
    };
    return await lauf({ lage, modell, werkzeug: werkzeugFuer(MANDANT.sub), werkzeugFuer, neustart });
  } finally {
    await lage.srv?.stop();
    await modell.close();
    await idp.close();
  }
}

export function pruefeBeschriftungen(ergebnis, modell, wo) {
  const schluessel = angefragterBestand(modell);
  assert.notEqual(ergebnis.isError, true, `${wo}: ${JSON.stringify(ergebnis)}`);
  const beschriftungen = ergebnis._meta?.[BESCHRIFTUNGEN];
  assert.ok(
    beschriftungen !== null && typeof beschriftungen === "object",
    `${wo}: das _meta traegt unter ${BESCHRIFTUNGEN} die Beschriftungen der Anrufsprache: ${JSON.stringify(ergebnis._meta)}`,
  );
  for (const eintrag of schluessel) {
    const wert = beschriftungen[eintrag];
    assert.ok(typeof wert === "string" && wert.trim() !== "", `${wo}: Beschriftung fuer "${eintrag}" fehlt`);
    assert.deepEqual(platzhalterIn(wert), platzhalterIn(eintrag), `${wo}: "${wert}" behaelt die Platzhalter von "${eintrag}"`);
  }
  return beschriftungen;
}

export const ohneBeschriftungen = (ergebnis) => ergebnis._meta?.[BESCHRIFTUNGEN] === undefined;

export async function anrufBeenden(srv, callId) {
  await beinLegtAuf(srv, callId);
  const signal = AbortSignal.timeout(FRIST_BIS_ANRUF_BEENDET_MS);
  for (;;) {
    const { calls } = await srv.leseSpeicher();
    const status = calls.find((call) => call.id === callId)?.status;
    if (!LAUFENDE_ANRUFE.has(status)) return;
    assert.ok(!signal.aborted, `Anruf ${callId} ist nach dem Auflegen noch ${String(status)}`);
    await new Promise(setImmediate);
  }
}
