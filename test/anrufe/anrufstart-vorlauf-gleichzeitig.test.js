import { after, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { schalteNebenkanaeleAb } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannDiAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";

const MANDANT = "T";
const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_ERROR = 500;
const FRIST_MS = 3000;
const EROEFFNUNG_DAUER_MS = 1000;
const BRIEFING_DAUER_MS = 2500;
const WARTE_GRENZE_MS = 2000;
const ANTWORT_WARTEZEIT_MS = 20_000;
const DRAIN_MS = 60_000;
const RUHE_RUNDEN = 50;
const LANGES_BRIEFING_MS = 60_000;
const HOP_BEI_LANGEM_BRIEFING_MS = 78_000;
const HOP_STANDARD_MS = 60_000;
const AUFTRAG = "Termin vereinbaren";
const LANGER_AUFTRAG = `${"sehr ".repeat(60)}langer Auftrag`;
const BRIEFING_TIMEOUT_ZEILE = "[precall-briefing] uebersprungen: timeout";
const ERZEUGT = "Ich rufe an, um einen Termin zu vereinbaren.";

const MANDAT = Object.freeze({ decide_freely: "Jeder Vormittag" });
const INPUT = Object.freeze({
  hintergrund: { summary: "Termin verschieben", mandate: MANDAT },
  eroeffnungszeile: { reason: ERZEUGT },
});

let jetzt = 0;
let anfragen = [];

function antworte({ name, res }, status = HTTP_OK) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      id: "msg_7028",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5",
      content: [{ type: "tool_use", id: "tu_7028", name, input: INPUT[name] }],
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    }),
  );
}

const llm = http.createServer((req, res) => {
  let roh = "";
  req.on("data", (teil) => (roh += teil));
  req.on("end", () => {
    const koerper = JSON.parse(roh);
    anfragen.push({ name: koerper.tools[0].name, koerper, res, um: jetzt });
  });
});
await new Promise((resolve) => llm.listen(0, "127.0.0.1", resolve));
schalteNebenkanaeleAb();
delete process.env.PRECALL_BRIEFING_TIMEOUT_MS;
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${llm.address().port}`;
process.env.ANTHROPIC_API_KEY = "test-7028-key";
process.env.PRECALL_BRIEFING_ENABLED = "true";
process.env.ASSISTANT_CONTEXT_ENABLED = "true";
const { oeffneFassadeAufPglite } = await import("../pg-helpers.js");
const { speicher, db } = await oeffneFassadeAufPglite();
await db.query(`INSERT INTO tenant (id, status, owner_name) VALUES ($1, 'active', $2)`, [MANDANT, "Jonas Beispiel"]);
const { withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { makeCallRoutes } = await import("../../src/routes/api-calls.ts");
const { placeCallHopFristMs } = await import("../../src/telephony/anruf-fristen.ts");

after(() => {
  llm.closeAllConnections();
  return new Promise((resolve) => llm.close(resolve));
});

const naechsteRunde = () => new Promise((resolve) => setImmediate(resolve));

async function bis(bedingung) {
  const grenze = AbortSignal.timeout(WARTE_GRENZE_MS);
  while (!bedingung() && !grenze.aborted) await naechsteRunde();
  return bedingung();
}

async function ruhe() {
  for (let runde = 0; runde < RUHE_RUNDEN; runde += 1) await naechsteRunde();
}

const freieFahrt = {
  name: "freie-fahrt",
  run: (ctx) => {
    Object.assign(ctx, {
      tenantId: MANDANT,
      outboundProvider: "telnyx",
      fromNumber: "+491700000000",
      requestedBy: "test",
      maxDur: 60,
      reserveCents: 60,
    });
    return null;
  },
};
const gesperrt = {
  name: "gesperrt",
  run: () => ({ status: HTTP_FORBIDDEN, body: { error: "gesperrt" }, audit: { event: "gesperrt", grund: "test", detail: "t" } }),
};

let nummer = 70_281_000;

async function mitRoute(run, { tor = freieFahrt } = {}) {
  anfragen = [];
  jetzt = 0;
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...vorspannDiAttrappe(),
      store: { ...speicher, numberRecordByE164: () => ({ providerAgentPhoneNumberId: "phnum_7028" }) },
      leitungsplaetze: speicher.makeLeitungsplaetze(),
      mitAnrufSperre: (_mandant, arbeit) => arbeit(),
      callQuotaDenial: async () => null,
      config: withConfigNamespaces({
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
      }),
      audit: () => {},
      outboundGates: [tor],
      voiceControl: () => ({}),
      terminateAndBillCall: async () => {},
      hangUpAction: () => null,
      billThunk: () => () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      anrufstart: { uhr: { jetztMs: () => jetzt, warte: async () => {} }, einreihen: async () => true },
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
  const { log, warn, error } = console;
  console.log = console.warn = console.error = (...teile) => zeilen.push(teile.join(" "));
  const anlegen = async (objective = AUFTRAG, zusatz = {}) => {
    nummer += 1;
    const antwort = await abrufMitFrist(
      `http://127.0.0.1:${server.address().port}/api/calls`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ to: `+4915${nummer}`, objective, ...zusatz }),
      },
      { wartezeitMs: ANTWORT_WARTEZEIT_MS },
    );
    return { status: antwort.status, body: await antwort.json() };
  };
  try {
    return await run({ anlegen, zeilen, ziel: () => `+4915${nummer}`, hat: (anfang) => zeilen.some((zeile) => zeile.startsWith(anfang)) });
  } finally {
    Object.assign(console, { log, warn, error });
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const offene = () => anfragen.map((anfrage) => anfrage.name).sort();
const BEIDE = ["eroeffnungszeile", "hintergrund"];
const anfrageFuer = (name) => anfragen.find((anfrage) => anfrage.name === name);

test("7028-A2: Briefing und Eroeffnungszeile starten im selben Moment, die Dauer ist das Maximum", async () => {
  await mitRoute(async ({ anlegen, zeilen, hat, ziel }) => {
    const antwort = anlegen(AUFTRAG, { briefing: "Stammkunde", constraints: "nur vormittags" });
    const beideOffen = await bis(() => anfragen.length === BEIDE.length);
    if (!beideOffen) {
      anfragen.forEach((anfrage) => antworte(anfrage));
      await bis(() => anfragen.length === BEIDE.length);
      anfragen.slice(1).forEach((anfrage) => antworte(anfrage));
      await antwort;
    }
    assert.equal(beideOffen, true, "beide Anfragen sind offen, ohne dass eine beantwortet ist");
    assert.deepEqual(offene(), BEIDE);
    assert.deepEqual(anfragen.map((anfrage) => anfrage.um), [0, 0]);
    const [briefingNachricht] = anfrageFuer("hintergrund").koerper.messages;
    assert.equal(
      briefingNachricht.content,
      `AUFTRAG DES NUTZERS: ${AUFTRAG}\nZUSATZANGABEN DES NUTZERS: Stammkunde\n` +
        `ANGERUFENER: ${ziel()}\nHARTE GRENZEN DES NUTZERS: nur vormittags`,
    );
    const eroeffnung = anfrageFuer("eroeffnungszeile").koerper;
    const [eroeffnungsNachricht] = eroeffnung.messages;
    assert.equal(eroeffnungsNachricht.content, `AUFTRAG: ${AUFTRAG}`);
    assert.match(JSON.stringify(eroeffnung.system), /in the language \\"de\\"/);
    jetzt = EROEFFNUNG_DAUER_MS;
    antworte(anfrageFuer("eroeffnungszeile"));
    assert.equal(await bis(() => hat("[opening-line] erzeugt")), true);
    await ruhe();
    jetzt = BRIEFING_DAUER_MS;
    antworte(anfrageFuer("hintergrund"));
    const { status, body } = await antwort;
    assert.equal(status, HTTP_OK);
    const [messzeile] = zeilen.filter((zeile) => zeile.includes("place_call_bis_wahl"));
    assert.equal(
      messzeile,
      `[el-vorspann] place_call_bis_wahl ms=${BRIEFING_DAUER_MS} ms_briefing=${BRIEFING_DAUER_MS}` +
        ` ms_eroeffnung=${EROEFFNUNG_DAUER_MS} ms_sperre=0 ms_platz=0 ms_speichern=0 ms_tts=0 call=${body.callId}`,
    );
    const call = await speicher.leseCall(body.callId);
    assert.equal(call.openingLine, ERZEUGT);
    const { summary } = call.context;
    assert.equal(summary, INPUT.hintergrund.summary);
    assert.deepEqual(call.mandate, MANDAT);
  });
});

async function pruefeFrist(t, { auftrag, quelle }) {
  await mitRoute(async ({ anlegen, zeilen, hat }) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    try {
      let fertig = false;
      const antwort = anlegen(auftrag).finally(() => (fertig = true));
      const beideOffen = await bis(() => anfragen.length === BEIDE.length);
      t.mock.timers.tick(FRIST_MS - 1);
      await ruhe();
      const vorFrist = zeilen.filter((zeile) => zeile.includes("uebersprungen") || zeile.includes("quelle="));
      t.mock.timers.tick(1);
      const inFrist = await bis(() => hat("[opening-line] quelle="));
      if (!inFrist) {
        await bis(() => {
          t.mock.timers.tick(DRAIN_MS);
          return fertig;
        });
      }
      assert.equal(beideOffen, true, "beide Anfragen laufen gleichzeitig");
      assert.deepEqual(vorFrist, [], "einen Takt vor der Frist wartet der Anruf noch");
      assert.equal(inFrist, true, "nach 3000 ms geht es weiter");
      const { status, body } = await antwort;
      assert.equal(status, HTTP_OK);
      assert.ok(zeilen.includes(BRIEFING_TIMEOUT_ZEILE), zeilen.join("\n"));
      assert.ok(hat(`[opening-line] quelle=${quelle} `), zeilen.join("\n"));
      const call = await speicher.leseCall(body.callId);
      assert.equal(Boolean(call.context), false);
      return call;
    } finally {
      t.mock.timers.reset();
    }
  });
}

test("7028-A3/A4: nach 3000 ms laeuft der Anruf ohne Briefing und mit der Vorlage aus dem Auftrag", async (t) => {
  await pruefeFrist(t, { auftrag: AUFTRAG, quelle: "auftrag" });
});

test("7028-A4: taugt der Auftrag nicht als Vorlage, nimmt der Anruf nach 3000 ms die feste Zeile", async (t) => {
  await pruefeFrist(t, { auftrag: LANGER_AUFTRAG, quelle: "fest" });
});

test("7028-A3: ein anderer Fehler des Briefings nennt weiter seine eigene Ursache", async () => {
  await mitRoute(async ({ anlegen, zeilen }) => {
    const antwort = anlegen();
    await bis(() => anfragen.length > 0);
    antworte(anfragen[0], HTTP_ERROR);
    await bis(() => anfragen.length === BEIDE.length);
    antworte(anfragen[1], HTTP_ERROR);
    assert.equal((await antwort).status, HTTP_OK);
    assert.ok(
      zeilen.includes("[precall-briefing] uebersprungen: LLM nicht verfuegbar: retries-exhausted"),
      zeilen.join("\n"),
    );
  });
});

test("7028: ein abgelehnter Anruf loest weder Briefing noch Eroeffnungszeile aus", async () => {
  await mitRoute(
    async ({ anlegen }) => {
      assert.equal((await anlegen()).status, HTTP_FORBIDDEN);
      await ruhe();
      assert.deepEqual(offene(), []);
    },
    { tor: gesperrt },
  );
});

test("7028: die Frist des MCP-Aufrufs rechnet mit einer Briefingfrist statt zwei", () => {
  assert.equal(placeCallHopFristMs(LANGES_BRIEFING_MS), HOP_BEI_LANGEM_BRIEFING_MS);
  assert.equal(placeCallHopFristMs(FRIST_MS), HOP_STANDARD_MS);
});
