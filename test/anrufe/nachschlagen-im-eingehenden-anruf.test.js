import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, test } from "node:test";

import { ELEVENLABS_INIT_PATH, INIT_TOKEN_HEADER } from "../../src/begriffe/anrufe.ts";
import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { planProfileFor } from "../../src/begriffe/plans.ts";
import { EL_CALL_BINDING_SIP_HEADER } from "../../src/elevenlabs/inbound-sip-uri.ts";
import { elInboundInitSpawnEnv, isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { EXA_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { EL_INBOUND_ACCESS_BOOT_ENV, begruessungszeile, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const ANGENOMMEN_VOR_S = 2;
const MAX_DAUER_S = 600;
const TOKEN_BREITE = 32;

const AGENT_ID = "agent_nachschlagen_eingehend";
const TOOL_TOKEN = "el-tool-token-nachschlagen-eingehend";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const LOOKUP_PATH = "/webhooks/elevenlabs/lookup";
const CONSULT_PATH = "/webhooks/elevenlabs/consult";

const HERMES_NUMMER = "+491700000000";
const ANRUFER = "+491701111111";
const ANGERUFENER = "+491737250000";
const ANLASS = "Termin vereinbaren";

const kunde = (name, nummer) => {
  const anruf = (richtung, platz) => ({
    id: `call_${name}_${richtung}`,
    konversation: `conv_${name}_${richtung}`,
    bindung: `${nummer}${platz}`.padStart(TOKEN_BREITE, "0"),
  });
  return { tenantId: `tenant_nachschlagen_${name}`, eingehend: anruf("eingehend", 1), ausgehend: anruf("ausgehend", 2) };
};
const SUCHT = kunde("sucht", 1);
const OHNE_NACHWEIS = kunde("ohne_nachweis", 2);
const FREMDER = kunde("fremder", 3);
const FRAGT_ZURUECK = kunde("fragt_zurueck", 4);
const NENNT_NUMMER = kunde("nennt_nummer", 5);
const KUNDEN = [SUCHT, OHNE_NACHWEIS, FREMDER, FRAGT_ZURUECK, NENNT_NUMMER];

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

function anrufeVon({ tenantId, eingehend, ausgehend }) {
  const angenommen = isoVor(ANGENOMMEN_VOR_S);
  return [
    seedCall({
      id: eingehend.id,
      tenantId,
      direction: "inbound",
      provider: "telnyx",
      from: ANRUFER,
      to: HERMES_NUMMER,
      twilioSid: `v3:${eingehend.id}`,
      answeredAt: angenommen,
      startedAt: angenommen,
      maxDurationS: MAX_DAUER_S,
      costProfile: KOSTENPROFIL.TELNYX_INBOUND_EL_CONVAI,
      streamToken: eingehend.bindung,
    }),
    seedCall({
      id: ausgehend.id,
      tenantId,
      direction: "outbound",
      from: HERMES_NUMMER,
      to: ANGERUFENER,
      goal: ANLASS,
      answeredAt: angenommen,
      maxDurationS: MAX_DAUER_S,
      costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI,
      streamToken: ausgehend.bindung,
      ...begruessungszeile(`Es geht um Folgendes: ${ANLASS}.`),
    }),
  ];
}

const saat = () =>
  seedState({
    settings: { allowSummaries: false },
    tenants: KUNDEN.map(({ tenantId }) => ({ id: tenantId, status: "active", ownerName: "Jonas Beispiel" })),
    profiles: Object.fromEntries(KUNDEN.map(({ tenantId }) => [tenantId, { ...planProfileFor("starter"), allowConsult: true }])),
    calls: KUNDEN.flatMap(anrufeVon),
  });

const postJson = (srv, { pfad, kopf, koerper }) =>
  abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...kopf },
    body: JSON.stringify(koerper),
  });

async function anrufstart(srv, anruf) {
  const res = await postJson(srv, {
    pfad: ELEVENLABS_INIT_PATH,
    kopf: { [INIT_TOKEN_HEADER]: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN },
    koerper: {
      agent_id: AGENT_ID,
      conversation_id: anruf.konversation,
      called_number: HERMES_NUMMER,
      sip_headers: { [EL_CALL_BINDING_SIP_HEADER]: anruf.bindung },
    },
  });
  const text = await res.text();
  assert.equal(res.status, HTTP_OK, `Anrufstart muss gelingen: ${text}`);
  return JSON.parse(text).dynamic_variables;
}

async function werkzeug(srv, pfad, koerper) {
  const res = await postJson(srv, { pfad, kopf: { [TOOL_TOKEN_HEADER]: TOOL_TOKEN }, koerper });
  return { status: res.status, body: await res.json() };
}

const suche = (srv, { konversation }, { query, nachweis }) =>
  werkzeug(srv, LOOKUP_PATH, { conversation_id: konversation, query, tenant_token: nachweis });

async function gebucht(srv, { tenantId }) {
  const { usage } = await srv.leseSpeicher();
  return usage?.[tenantId]?.costCents ?? 0;
}

const anrufAusSpeicher = async (srv, { id }) => (await srv.leseSpeicher()).calls.find((call) => call.id === id);

const ABGELEHNT = { status: 404, body: { error: "kein_laufender_anruf" } };

describe("Nachschlagen im eingehenden Anruf (#8549)", () => {
  let exa;
  let srv;

  before(async () => {
    exa = await starteExaAttrappe();
    srv = await starteHermesAufTestdatenbank({
      env: {
        ...elInboundInitSpawnEnv(AGENT_ID),
        ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
        ELEVENLABS_TENANT_TOKEN_REQUIRED: "true",
        CONSULT_ENABLED: "true",
        IN_CALL_CONSULT_ENABLED: "true",
        ASSISTANT_CONTEXT_ENABLED: "true",
        EXA_API_KEY: EXA_SCHLUESSEL_BEISPIEL,
        EXA_API_BASE: exa.url,
      },
      seed: saat(),
    });
  }, GRENZE);

  after(async () => {
    await srv?.stop();
    await exa?.schliessen();
  });

  async function sucheBeimDienst(lauf) {
    const vorher = exa.anfragen.length;
    await lauf();
    return exa.anfragen.slice(vorher).map(({ query }) => query);
  }

  test("K1+K2: der Agent erfährt beim Anrufstart, dass er nachschlagen kann, und eine Suche liefert Treffer für 1 Cent", GRENZE, async () => {
    const eingehend = await anrufstart(srv, SUCHT.eingehend);
    const ausgehend = await anrufstart(srv, SUCHT.ausgehend);
    assert.equal(eingehend.lookup_available, "available", "nachschlagen geht");
    assert.equal(eingehend.consult_available, "unavailable", "zurückfragen geht eingehend nicht");
    assert.notEqual(eingehend.tenant_token, "", "der Anruf bekommt den Nachweis des Kunden mit");
    assert.equal(eingehend.tenant_token, ausgehend.tenant_token, "derselbe Nachweis wie im ausgehenden Anruf des Kunden");

    const gesucht = await sucheBeimDienst(async () => {
      const { status, body } = await suche(srv, SUCHT.eingehend, { query: SACHFRAGE, nachweis: eingehend.tenant_token });
      assert.equal(status, HTTP_OK, JSON.stringify(body));
      assert.equal(body.status, "ok");
      assert.ok(body.answer.includes(TREFFER), `die Antwort trägt den Treffer: ${body.answer}`);
    });
    assert.deepEqual(gesucht, [SACHFRAGE], "genau eine Anfrage beim Suchdienst");
    assert.equal(await gebucht(srv, SUCHT), 1, "genau 1 Cent beim Kunden gebucht");
    assert.ok(!srv.stdout.includes(eingehend.tenant_token), "der Nachweis des Kunden steht nie im Protokoll");
  });

  test("K3: ohne eigenen Nachweis des Kunden wird nicht gesucht und nichts gebucht, mit ihm schon", GRENZE, async () => {
    const { tenant_token: eigener } = await anrufstart(srv, OHNE_NACHWEIS.eingehend);
    const { tenant_token: fremder } = await anrufstart(srv, FREMDER.ausgehend);
    assert.ok(fremder && fremder !== eigener, "Vorbedingung: der andere Kunde hat einen eigenen Nachweis");
    const gesucht = await sucheBeimDienst(async () => {
      for (const [lage, nachweis] of [["ohne Nachweis", undefined], ["leerer Nachweis", ""], ["Nachweis eines anderen Kunden", fremder]])
        assert.deepEqual(await suche(srv, OHNE_NACHWEIS.eingehend, { query: SACHFRAGE, nachweis }), ABGELEHNT, lage);
    });
    assert.deepEqual(gesucht, [], "beim Suchdienst kommt nichts an");
    assert.equal(await gebucht(srv, OHNE_NACHWEIS), 0, "es wird nichts gebucht");

    const gegenprobe = await suche(srv, OHNE_NACHWEIS.eingehend, { query: SACHFRAGE, nachweis: eigener });
    assert.equal(gegenprobe.status, HTTP_OK, `Gegenprobe: dasselbe Gespräch darf mit dem eigenen Nachweis suchen: ${JSON.stringify(gegenprobe.body)}`);
  });

  test("K4: eine Rückfrage beim Kunden bleibt im eingehenden Anruf auch mit gültigem Nachweis gesperrt", GRENZE, async () => {
    const { tenant_token: nachweis } = await anrufstart(srv, FRAGT_ZURUECK.eingehend);
    const rueckfrage = await werkzeug(srv, CONSULT_PATH, {
      conversation_id: FRAGT_ZURUECK.eingehend.konversation,
      question: "Darf ich den Termin zusagen?",
      tenant_token: nachweis,
    });
    assert.deepEqual(rueckfrage, ABGELEHNT);
    assert.deepEqual((await anrufAusSpeicher(srv, FRAGT_ZURUECK.eingehend)).consults ?? [], [], "am Anruf entsteht keine Rückfrage");

    const gegenprobe = await suche(srv, FRAGT_ZURUECK.eingehend, { query: SACHFRAGE, nachweis });
    assert.equal(gegenprobe.status, HTTP_OK, `Gegenprobe: dasselbe Gespräch darf mit demselben Nachweis suchen: ${JSON.stringify(gegenprobe.body)}`);
  });

  test("K5: eine Suche mit der Nummer der Gegenseite geht nicht hinaus, auch mit Wörtern oder Buchstaben zwischen den Ziffern", GRENZE, async () => {
    const { eingehend, ausgehend } = NENNT_NUMMER;
    const { tenant_token: nachweis } = await anrufstart(srv, eingehend);
    await anrufstart(srv, ausgehend);
    const gesucht = await sucheBeimDienst(async () => {
      for (const [lage, anruf, query] of [
        ["eingehend, Anrufer in Stücken", eingehend, NUMMER_DES_ANRUFERS_IN_STUECKEN],
        ["eingehend, Anrufer mit Buchstaben", eingehend, NUMMER_DES_ANRUFERS_MIT_BUCHSTABEN],
        ["ausgehend, Angerufener in Stücken", ausgehend, NUMMER_DES_ANGERUFENEN_IN_STUECKEN],
      ]) {
        const { status, body } = await suche(srv, anruf, { query, nachweis });
        assert.deepEqual({ status, ergebnis: body.status }, { status: HTTP_OK, ergebnis: "declined" }, lage);
      }
    });
    assert.deepEqual(gesucht, [], "keine dieser Suchen erreicht den Suchdienst");
    assert.equal(await gebucht(srv, NENNT_NUMMER), 0, "keine Gebühr für verworfene Suchen");
    assert.deepEqual((await anrufAusSpeicher(srv, eingehend)).lookupLog ?? [], [], "kein Eintrag im Suchprotokoll");
  });
});
