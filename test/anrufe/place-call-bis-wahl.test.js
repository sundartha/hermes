import { after, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { schalteNebenkanaeleAb } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannDiAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";

const MANDANT = "T";
const HTTP_OK = 200;
const HTTP_CONFLICT = 409;
const HTTP_SERVER_ERROR = 500;
const NUMMERN_AB = 70_280_000;

const DAUER = Object.freeze({
  tore: 7,
  briefing: 1000,
  eroeffnung: 300,
  sperre: 50,
  kontingent: 5,
  platz: 60,
  wartePlatz: 45,
  speichern: 70,
  tts: 400,
  pruefe: 20,
  waehle: 30,
  einreihen: 15,
});
const BIS_ANGELEGT = DAUER.tore + DAUER.briefing + DAUER.sperre + DAUER.kontingent + DAUER.platz + DAUER.speichern;
const SPERRE_GESAMT = DAUER.sperre + DAUER.kontingent;

let jetzt = 0;
const vor = (ms) => {
  jetzt += ms;
};
const nachDauer =
  (ms, lauf) =>
  (...argumente) => {
    vor(ms);
    return lauf(...argumente);
  };

const WERKZEUG_ANTWORT = Object.freeze({
  hintergrund: { dauer: DAUER.briefing, input: { summary: "Termin verschieben" } },
  eroeffnungszeile: { dauer: DAUER.eroeffnung, input: { reason: "Ich rufe an, um einen Termin zu vereinbaren." } },
});
let gleichzeitig = 2;
const offen = [];

const llm = http.createServer((req, res) => {
  let roh = "";
  req.on("data", (teil) => (roh += teil));
  req.on("end", () => {
    const { name } = JSON.parse(roh).tools[0];
    const { dauer, input } = WERKZEUG_ANTWORT[name];
    const antworte = () => {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          id: "msg_7028",
          type: "message",
          role: "assistant",
          model: "claude-sonnet-5",
          content: [{ type: "tool_use", id: "tu_7028", name, input }],
          stop_reason: "tool_use",
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
      );
    };
    offen.push({ dauer, antworte });
    if (offen.length < gleichzeitig) return;
    vor(Math.max(...offen.map((anfrage) => anfrage.dauer)));
    offen.splice(0).forEach((anfrage) => anfrage.antworte());
  });
});
await new Promise((resolve) => llm.listen(0, "127.0.0.1", resolve));
schalteNebenkanaeleAb();
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${llm.address().port}`;
process.env.ANTHROPIC_API_KEY = "test-7028-key";
process.env.PRECALL_BRIEFING_ENABLED = "true";
process.env.ASSISTANT_CONTEXT_ENABLED = "true";
const { oeffneFassadeAufPglite } = await import("../pg-helpers.js");
const { speicher, db } = await oeffneFassadeAufPglite();
await db.query(`INSERT INTO tenant (id, status, owner_name) VALUES ($1, 'active', $2)`, [MANDANT, "Jonas Beispiel"]);
const { withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { makeCallRoutes } = await import("../../src/routes/api-calls.ts");

after(() => {
  llm.closeAllConnections();
  return new Promise((resolve) => llm.close(resolve));
});

const config = () =>
  withConfigNamespaces({
    outboundFrozen: false,
    assistantContextEnabled: true,
    diagnosticRetentionDays: 0,
    ownerSelfCallEnabled: false,
    ownerSelfCallTenantIds: [],
    publicUrl: "http://127.0.0.1:1",
    telnyxCallControlAppId: "cc_app_7028",
    elevenLabsInbound: {
      scope: "allowlist",
      tenantIds: [MANDANT],
      sipUser: "sip-user-7028",
      sipPassword: "p".repeat(40),
      initWebhookToken: "t".repeat(40),
    },
  });

const tor = (zusatz) => ({
  name: "freie-fahrt",
  run: (ctx) => {
    vor(DAUER.tore);
    Object.assign(ctx, {
      tenantId: MANDANT,
      outboundProvider: "telnyx",
      fromNumber: "+491700000000",
      requestedBy: "test",
      maxDur: 60,
      reserveCents: 60,
      ...zusatz,
    });
    return null;
  },
});

const gemesseneSpeicher = () => ({
  ...speicher,
  numberRecordByE164: () => ({ providerAgentPhoneNumberId: "phnum_7028" }),
  persistCall: nachDauer(DAUER.speichern, (callId) => speicher.persistCall(callId)),
});

function gemesseneLeitungsplaetze(zusatz) {
  const echt = speicher.makeLeitungsplaetze();
  return {
    ...echt,
    belegenAusgehend: nachDauer(DAUER.platz, (anfrage) => echt.belegenAusgehend(anfrage)),
    belegenWartend: nachDauer(DAUER.wartePlatz, (anfrage) => echt.belegenWartend(anfrage)),
    ...zusatz,
  };
}

function gemessenerVorspann({ vorspann = {}, waehleFehler } = {}) {
  const attrappe = vorspannDiAttrappe();
  return {
    erzeugeVorspann: nachDauer(DAUER.tts, async () => ({ ...(await attrappe.erzeugeVorspann()), ...vorspann })),
    vorspannAblauf: {
      ...attrappe.vorspannAblauf,
      pruefe: nachDauer(DAUER.pruefe, attrappe.vorspannAblauf.pruefe),
      waehle: nachDauer(DAUER.waehle, async (anfrage) => {
        if (waehleFehler) throw waehleFehler;
        return attrappe.vorspannAblauf.waehle(anfrage);
      }),
    },
  };
}

let nummer = NUMMERN_AB;
const naechsteNummer = () => `+4915${String((nummer += 1))}`;

async function mitRoute({ ctx, plaetze, vorspann } = {}, run) {
  gleichzeitig = ctx?.context ? 1 : 2;
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...gemessenerVorspann(vorspann),
      store: gemesseneSpeicher(),
      leitungsplaetze: gemesseneLeitungsplaetze(plaetze),
      mitAnrufSperre: nachDauer(DAUER.sperre, (_mandant, arbeit) => arbeit()),
      callQuotaDenial: nachDauer(DAUER.kontingent, async () => null),
      config: config(),
      audit: () => {},
      outboundGates: [tor(ctx)],
      voiceControl: () => ({}),
      terminateAndBillCall: async () => {},
      hangUpAction: () => null,
      billThunk: () => () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      anrufstart: {
        uhr: { jetztMs: () => jetzt, warte: async () => {} },
        einreihen: nachDauer(DAUER.einreihen, async () => true),
      },
      tenant: { requestTenant: () => MANDANT, requireTenant: () => MANDANT, tenantOwnsCall: () => true },
      consultDelivery: { waitForEvent: async () => ({}) },
      internalIdentity: () => null,
      OWNER_ID: "owner",
    }),
  );
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  const zeilen = [];
  const { log, error } = console;
  console.log = (...teile) => zeilen.push(teile.join(" "));
  console.error = () => {};
  const anlegen = async (to = naechsteNummer()) => {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to, objective: "Termin vereinbaren" }),
    });
    return { status: antwort.status, body: await antwort.json() };
  };
  const messzeilen = () => zeilen.filter((zeile) => zeile.includes("place_call_bis_wahl"));
  try {
    return await run({ anlegen, messzeilen, zeilen });
  } finally {
    Object.assign(console, { log, error });
    await new Promise((resolve) => server.close(resolve));
  }
}

const erwarteteZeile = ({
  ms,
  briefing = DAUER.briefing,
  eroeffnung = DAUER.briefing,
  platz = DAUER.platz,
  tts = DAUER.tts,
  callId,
}) =>
  `[el-vorspann] place_call_bis_wahl ms=${ms} ms_briefing=${briefing} ms_eroeffnung=${eroeffnung}` +
  ` ms_sperre=${SPERRE_GESAMT} ms_platz=${platz} ms_speichern=${DAUER.speichern} ms_tts=${tts} call=${callId}`;

const GEWAEHLT_MS = BIS_ANGELEGT + DAUER.tts + DAUER.pruefe + DAUER.waehle;

test("7028-A1: ein angelegter Anruf schreibt genau eine Zeile ab Eingang mit allen Teilzeiten", async () => {
  await mitRoute({}, async ({ anlegen, messzeilen, zeilen }) => {
    const { status, body } = await anlegen();
    assert.equal(status, HTTP_OK);
    assert.deepEqual(messzeilen(), [erwarteteZeile({ ms: GEWAEHLT_MS, callId: body.callId })]);
    const [auftrag] = zeilen.filter((zeile) => zeile.includes("auftrag_bis_wahl"));
    assert.ok(
      auftrag.endsWith(` ms_tts=${DAUER.tts} ms_pruefe=${DAUER.pruefe} ms_waehle=${DAUER.waehle} call=${body.callId}`),
      auftrag,
    );
  });
});

test("7028-A1: bringt der Auftrag den Kontext mit, steht ms_briefing=0 in der Zeile", async () => {
  await mitRoute({ ctx: { context: {} } }, async ({ anlegen, messzeilen }) => {
    const { body } = await anlegen();
    assert.deepEqual(messzeilen(), [
      erwarteteZeile({
        ms: GEWAEHLT_MS - DAUER.briefing + DAUER.eroeffnung,
        briefing: 0,
        eroeffnung: DAUER.eroeffnung,
        callId: body.callId,
      }),
    ]);
  });
});

test("7028-A1: faellt der Vorspann zurueck und wird nicht gewaehlt, steht trotzdem genau eine Zeile da", async () => {
  await mitRoute({ vorspann: { vorspann: { rueckfall: "test_grund" } } }, async ({ anlegen, messzeilen }) => {
    const { status, body } = await anlegen();
    assert.equal(status, HTTP_CONFLICT);
    assert.deepEqual(messzeilen(), [erwarteteZeile({ ms: GEWAEHLT_MS - DAUER.waehle, callId: body.callId })]);
  });
});

test("7028-A1: scheitert das Waehlen, steht trotzdem genau eine Zeile da", async () => {
  await mitRoute({ vorspann: { waehleFehler: new Error("anbieter-weg") } }, async ({ anlegen, messzeilen }) => {
    const { status } = await anlegen();
    assert.equal(status, HTTP_SERVER_ERROR);
    assert.deepEqual(
      messzeilen().map((zeile) => zeile.replace(/ call=call_\S+$/, " call=x")),
      [erwarteteZeile({ ms: GEWAEHLT_MS, callId: "x" })],
    );
  });
});

test("7028-A1: ein wartender Anruf schreibt die Zeile mit der Zeit bis zum Einreihen und ms_tts=0", async () => {
  const plaetze = { pruefenAusgehend: async () => "anbieter_voll" };
  await mitRoute({ plaetze }, async ({ anlegen, messzeilen }) => {
    const { status, body } = await anlegen();
    assert.equal(status, HTTP_OK);
    const ms = BIS_ANGELEGT - DAUER.platz + DAUER.wartePlatz + DAUER.einreihen;
    assert.deepEqual(messzeilen(), [erwarteteZeile({ ms, platz: DAUER.wartePlatz, tts: 0, callId: body.callId })]);
  });
});

test("7028-A1: ein doppelter Auftrag legt keinen Anruf an und schreibt keine weitere Zeile", async () => {
  await mitRoute({}, async ({ anlegen, messzeilen }) => {
    const ziel = naechsteNummer();
    const erst = await anlegen(ziel);
    const zweit = await anlegen(ziel);
    assert.equal(zweit.body.deduplicated, true);
    assert.deepEqual(messzeilen(), [erwarteteZeile({ ms: GEWAEHLT_MS, callId: erst.body.callId })]);
  });
});
