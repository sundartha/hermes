import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { planProfileFor } from "../../src/begriffe/plans.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { elInboundInitSpawnEnv, isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { EXA_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { EL_INBOUND_ACCESS_BOOT_ENV, begruessungszeile, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const GEBUEHR_JE_SUCHE_CENTS = 1;
const ANGENOMMEN_VOR_S = 2;
const MAX_DAUER_S = 600;
const TOKEN_BREITE = 32;

const AGENT_ID = "agent_nachschlagen_eingehend";
const TOOL_TOKEN = "el-tool-token-nachschlagen-eingehend";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const LOOKUP_PATH = "/webhooks/elevenlabs/lookup";
const CONSULT_PATH = "/webhooks/elevenlabs/consult";

const MANDANT = "tenant_nachschlagen_eingehend";
const HERMES_NUMMER = "+491700000000";
const ANRUFER = "+491701111111";
const ANGERUFENER = "+491737250000";
const ANLASS = "Termin vereinbaren";

const EINGEHEND = Object.freeze({ id: "call_eingehend_nachschlagen", konversation: "conv_eingehend_nachschlagen", bindung: "e".repeat(TOKEN_BREITE) });
const AUSGEHEND = Object.freeze({ id: "call_ausgehend_nachschlagen", konversation: "conv_ausgehend_nachschlagen", bindung: "a".repeat(TOKEN_BREITE) });
const FREMD_AUSGEHEND = Object.freeze({ id: "call_fremd_ausgehend", konversation: "conv_fremd_ausgehend", bindung: "f".repeat(TOKEN_BREITE) });

const SACHFRAGE = "opening hours Grove Street Auto Repair Portland";
const TREFFER = "Open Monday to Friday, 8am to 6pm";
const NUMMER_DES_ANRUFERS_IN_STUECKEN = "Rueckruf an plus 49 dann 1701 dann 1111 dann 11";
const NUMMER_DES_ANRUFERS_MIT_BUCHSTABEN = "Inhaber von 49a1701b1111c11 suchen";
const NUMMER_DES_ANGERUFENEN_IN_STUECKEN = "Inhaber von plus 49 dann 1737 dann 2500 dann 00";

async function starteExaAttrappe() {
  const anfragen = [];
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (stueck) => (roh += stueck));
    req.on("end", () => {
      anfragen.push(JSON.parse(roh || "{}"));
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify({ results: [{ title: "Grove Street Auto Repair", url: "https://x.invalid", highlights: [TREFFER] }] }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    anfragen,
    schliessen: () => new Promise((resolve) => server.close(resolve)),
  };
}

const ausgehenderAnruf = ({ anruf, tenantId, angenommen }) =>
  seedCall({
    id: anruf.id,
    tenantId,
    direction: "outbound",
    from: HERMES_NUMMER,
    to: ANGERUFENER,
    goal: ANLASS,
    answeredAt: angenommen,
    maxDurationS: MAX_DAUER_S,
    costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
    streamToken: anruf.bindung,
    ...begruessungszeile(`Es geht um Folgendes: ${ANLASS}.`),
  });

function saat(tarif) {
  const angenommen = isoVor(ANGENOMMEN_VOR_S);
  return seedState({
    settings: { allowSummaries: false },
    tenants: [{ id: MANDANT, status: "active", ownerName: "Jonas Beispiel" }],
    profiles: { [MANDANT]: { ...planProfileFor(tarif), allowConsult: true } },
    calls: [
      seedCall({
        id: EINGEHEND.id,
        tenantId: MANDANT,
        direction: "inbound",
        provider: "telnyx",
        from: ANRUFER,
        to: HERMES_NUMMER,
        twilioSid: "v3:eingehend-nachschlagen",
        answeredAt: angenommen,
        startedAt: angenommen,
        maxDurationS: MAX_DAUER_S,
        costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI,
        streamToken: EINGEHEND.bindung,
      }),
      ausgehenderAnruf({ anruf: AUSGEHEND, tenantId: MANDANT, angenommen }),
      ausgehenderAnruf({ anruf: FREMD_AUSGEHEND, tenantId: BOOTSTRAP_TENANT_ID, angenommen }),
    ],
  });
}

async function mitServer({ tarif = "starter", exaSchluessel = EXA_SCHLUESSEL_BEISPIEL } = {}, lauf) {
  const exa = await starteExaAttrappe();
  try {
    const srv = await starteHermesAufTestdatenbank({
      env: {
        ...elInboundInitSpawnEnv(AGENT_ID),
        ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
        ELEVENLABS_TENANT_TOKEN_REQUIRED: "true",
        CONSULT_ENABLED: "true",
        IN_CALL_CONSULT_ENABLED: "true",
        ASSISTANT_CONTEXT_ENABLED: "true",
        EXA_API_KEY: exaSchluessel,
        EXA_API_BASE: exa.url,
      },
      seed: saat(tarif),
    });
    try {
      return await lauf({ srv, exa });
    } finally {
      await srv.stop();
    }
  } finally {
    await exa.schliessen();
  }
}

const postJson = (srv, { pfad, kopf, koerper }) =>
  abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...kopf },
    body: JSON.stringify(koerper),
  });

async function anrufstart(srv, { anruf, angerufeneNummer }) {
  const res = await postJson(srv, {
    pfad: ELEVENLABS_INIT_PATH,
    kopf: { [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    koerper: {
      agent_id: AGENT_ID,
      conversation_id: anruf.konversation,
      called_number: angerufeneNummer,
      sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: anruf.bindung },
    },
  });
  const text = await res.text();
  assert.equal(res.status, HTTP_OK, `Anrufstart muss gelingen: ${text}`);
  return JSON.parse(text).dynamic_variables;
}

const eingehenderStart = (srv) => anrufstart(srv, { anruf: EINGEHEND, angerufeneNummer: HERMES_NUMMER });
const ausgehenderStart = (srv, anruf = AUSGEHEND) => anrufstart(srv, { anruf, angerufeneNummer: HERMES_NUMMER });

const suche = (srv, { konversation, query, tenantToken }) =>
  postJson(srv, {
    pfad: LOOKUP_PATH,
    kopf: { [TOOL_TOKEN_HEADER]: TOOL_TOKEN },
    koerper: { conversation_id: konversation, query, tenant_token: tenantToken },
  });

async function gebuchtBeimMandanten(srv) {
  const { usage } = await srv.leseSpeicher();
  return usage?.[MANDANT]?.costCents ?? 0;
}

async function anrufAusSpeicher(srv, id) {
  return (await srv.leseSpeicher()).calls.find((call) => call.id === id);
}

for (const tarif of ["starter", "business"]) {
  test(`Nachschlagen eingehend (#8549) K1+K2, Tarif ${tarif}: der Anrufstart meldet „available“ mit dem Mandanten-Token des Kontos, und die Suche mit diesem Token liefert bei scharfem Schalter Treffer fuer 1 Cent`, { timeout: ZEITGRENZE_MS }, async () => {
    await mitServer({ tarif }, async ({ srv, exa }) => {
      const eingehend = await eingehenderStart(srv);
      const ausgehend = await ausgehenderStart(srv);
      assert.equal(eingehend.lookup_available, "available", "der Agent erfaehrt im eingehenden Anruf, dass er nachschlagen kann");
      assert.notEqual(eingehend.tenant_token, "", "der eingehende Anruf bekommt einen Mandanten-Nachweis mit");
      assert.equal(eingehend.tenant_token, ausgehend.tenant_token, "derselbe Nachweis wie im ausgehenden Anruf desselben Kontos");
      assert.equal(eingehend.consult_available, "unavailable", "die Rueckfrage bleibt eingehend gesperrt");

      const res = await suche(srv, { konversation: EINGEHEND.konversation, query: SACHFRAGE, tenantToken: eingehend.tenant_token });
      const text = await res.text();
      assert.equal(res.status, HTTP_OK, `die Suche im eingehenden Anruf muss Treffer liefern: ${text}`);
      const antwort = JSON.parse(text);
      assert.equal(antwort.status, "ok");
      assert.ok(antwort.answer.includes(TREFFER), `die Antwort traegt den Treffer: ${antwort.answer}`);
      assert.deepEqual(exa.anfragen.map((anfrage) => anfrage.query), [SACHFRAGE], "genau eine Anfrage beim Suchdienst");
      assert.equal(await gebuchtBeimMandanten(srv), GEBUEHR_JE_SUCHE_CENTS, "genau 1 Cent beim Mandanten gebucht");
      assert.ok(!srv.stdout.includes(eingehend.tenant_token), "der Mandanten-Nachweis steht nie im Protokoll");
    });
  });
}

test("Nachschlagen eingehend (#8549) K3: bei scharfem Schalter wird eine Suche ohne oder mit fremdem Mandanten-Nachweis abgelehnt, beim Suchdienst kommt nichts an", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer({}, async ({ srv, exa }) => {
    const eingehend = await eingehenderStart(srv);
    assert.equal(eingehend.lookup_available, "available", "Vorbedingung: eingehend ist das Nachschlagen freigegeben");
    const fremd = (await ausgehenderStart(srv, FREMD_AUSGEHEND)).tenant_token;
    assert.ok(fremd && fremd !== eingehend.tenant_token, "Vorbedingung: der andere Mandant hat einen eigenen Nachweis");
    for (const [lage, tenantToken, grund] of [
      ["ohne Nachweis", undefined, "mandant_fehlt"],
      ["leerer Nachweis", "", "mandant_fehlt"],
      ["Nachweis eines anderen Mandanten", fremd, "mandant_fremd"],
    ]) {
      const res = await suche(srv, { konversation: EINGEHEND.konversation, query: SACHFRAGE, tenantToken });
      assert.equal(res.status, HTTP_NOT_FOUND, lage);
      assert.deepEqual(await res.json(), { error: "kein_laufender_anruf" }, lage);
      await srv.warteBis(t, () => srv.stdout.includes(`[el-lookup] abgelehnt grund=${grund} call=${EINGEHEND.id}`));
    }
    assert.equal(exa.anfragen.length, 0, "beim Suchdienst kommt nichts an");
    assert.equal(await gebuchtBeimMandanten(srv), 0, "es wird nichts gebucht");
  });
});

test("Nachschlagen eingehend (#8549) K4: get_consult bleibt im eingehenden Anruf auch mit gueltigem Mandanten-Nachweis gesperrt, es entsteht keine Rueckfrage", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitServer({}, async ({ srv }) => {
    const eingehend = await eingehenderStart(srv);
    assert.notEqual(eingehend.tenant_token, "", "Vorbedingung: der eingehende Anruf traegt einen Mandanten-Nachweis");
    const res = await postJson(srv, {
      pfad: CONSULT_PATH,
      kopf: { [TOOL_TOKEN_HEADER]: TOOL_TOKEN },
      koerper: { conversation_id: EINGEHEND.konversation, question: "Darf ich den Termin zusagen?", tenant_token: eingehend.tenant_token },
    });
    assert.equal(res.status, HTTP_NOT_FOUND);
    await srv.warteBis(t, () => srv.stdout.includes(`[el-consult] abgelehnt grund=kanal_nicht_freigegeben call=${EINGEHEND.id}`));
    assert.deepEqual((await anrufAusSpeicher(srv, EINGEHEND.id)).consults ?? [], [], "keine Rueckfrage am Anruf");
  });
});

test("Nachschlagen eingehend (#8549) K5: enthaelt die Suche die Nummer des Anrufers, auch mit Woertern oder Buchstaben zwischen den Ziffern, geht sie nicht hinaus; ausgehend gilt das weiter fuer die Nummer des Angerufenen", { timeout: ZEITGRENZE_MS }, async () => {
  await mitServer({}, async ({ srv, exa }) => {
    const eingehend = await eingehenderStart(srv);
    const ausgehend = await ausgehenderStart(srv);
    for (const [lage, konversation, tenantToken, query] of [
      ["eingehend, Anrufer in Stuecken", EINGEHEND.konversation, eingehend.tenant_token, NUMMER_DES_ANRUFERS_IN_STUECKEN],
      ["eingehend, Anrufer mit Buchstaben", EINGEHEND.konversation, eingehend.tenant_token, NUMMER_DES_ANRUFERS_MIT_BUCHSTABEN],
      ["ausgehend, Angerufener in Stuecken", AUSGEHEND.konversation, ausgehend.tenant_token, NUMMER_DES_ANGERUFENEN_IN_STUECKEN],
    ]) {
      const res = await suche(srv, { konversation, query, tenantToken });
      const text = await res.text();
      assert.equal(res.status, HTTP_OK, `${lage}: ${text}`);
      assert.equal(JSON.parse(text).status, "declined", lage);
    }
    assert.equal(exa.anfragen.length, 0, "keine dieser Suchen erreicht den Suchdienst");
    assert.equal(await gebuchtBeimMandanten(srv), 0, "keine Gebuehr fuer verworfene Suchen");
    assert.deepEqual((await anrufAusSpeicher(srv, EINGEHEND.id)).lookupLog ?? [], [], "kein Eintrag im Suchprotokoll");
  });
});

test("Nachschlagen eingehend (#8549) K6: ohne Exa-Schluessel meldet auch der eingehende Anrufstart „unavailable“, und die Suche geht nicht hinaus", { timeout: ZEITGRENZE_MS }, async () => {
  await mitServer({ exaSchluessel: "" }, async ({ srv, exa }) => {
    const eingehend = await eingehenderStart(srv);
    assert.equal(eingehend.lookup_available, "unavailable");
    const res = await suche(srv, { konversation: EINGEHEND.konversation, query: SACHFRAGE, tenantToken: eingehend.tenant_token });
    assert.equal(res.status, HTTP_NOT_FOUND);
    assert.deepEqual(await res.json(), { error: "kein_laufender_anruf" });
    assert.equal(exa.anfragen.length, 0, "beim Suchdienst kommt nichts an");
    assert.equal(await gebuchtBeimMandanten(srv), 0, "es wird nichts gebucht");
  });
});
