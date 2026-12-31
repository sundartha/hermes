import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { INIT_WEBHOOK_TOKEN_MIN_LENGTH } from "../../src/begriffe/inbound-path-decision.ts";
import { makeFixedWindowCounter, RATE_SWEEP_INTERVAL_MS, RATE_WINDOW_MS } from "../../src/utils/middleware.ts";
import {
  ELEVENLABS_INIT_PATH,
  INIT_TOKEN_HEADER,
} from "../../src/begriffe/anrufe.ts";
import {
  INIT_ANTWORT,
  INIT_FEHLVERSUCHE_PRO_MIN,
  initTokenSchranke,
  istInitWebhookAnfrage,
  makeElevenLabsInitWebhookRoutes,
} from "../../src/anrufe/routen/webhooks-elevenlabs-init.ts";
import { MS_PER_SECOND } from "../../src/utils/eingang.ts";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { elInboundInitSpawnEnv, initBindungsKoerper, spawnSeedWartenderElCall } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const FEHLVERSUCHE_JE_MINUTE = 30;
const ZEITGRENZE_MS = 120_000;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_TOO_MANY_REQUESTS = 429;

const INIT_TOKEN = "i".repeat(INIT_WEBHOOK_TOKEN_MIN_LENGTH);
const FALSCHES_TOKEN = "f".repeat(INIT_WEBHOOK_TOKEN_MIN_LENGTH);
const IP_X = "203.0.113.7";
const IP_Y = "203.0.113.8";
const KAPUTTES_JSON = "{kaputt";
const LEERES_JSON = "{}";
const AGENT_ID = "agent_iex_a7";
const FREMDES_BINDUNGS_TOKEN = "00112233445566778899aabbccddeeff";
const CONV = "conv_iex_a7";
const SPAWN_CALL_ID = "call_iex_a7_init";
const SPAWN_BINDUNGS_TOKEN = "ffeeddccbbaa99887766554433221100";
const FRISCH_BEANTWORTET_S = 2;
const GLOBALES_TESTLIMIT = 3;
const GUELTIGE_ANFRAGEN_UEBER_LIMIT = 10;
const ABLEHNUNGEN_NACH_GUELTIGEM_TOKEN = 40;
const VERTRAUTE_PROXY_HOPS = 1;
const SEKUNDEN_JE_FENSTER = RATE_WINDOW_MS / MS_PER_SECOND;
const SPAWN_INIT_TOKEN = elInboundInitSpawnEnv(AGENT_ID).ELEVENLABS_INIT_WEBHOOK_TOKEN;

function schrankenConfig() {
  return { voice: { elevenLabsInbound: { initWebhookToken: INIT_TOKEN }, elevenLabsOutbound: { agentId: AGENT_ID } } };
}

const leererSpeicher = () => ({
  load: () => ({ calls: [] }),
  aktiveAnrufeMitSchluessel: async () => [],
  attachActiveCall: async () => null,
});

function neuerFehlversuchZaehler() {
  return makeFixedWindowCounter({ windowMs: RATE_WINDOW_MS, limit: INIT_FEHLVERSUCHE_PRO_MIN, sweepMs: RATE_SWEEP_INTERVAL_MS });
}

async function mitSchrankeVorParser(run) {
  const config = schrankenConfig();
  const schranke = initTokenSchranke({ config, zaehler: neuerFehlversuchZaehler() });
  const app = express();
  app.set("trust proxy", VERTRAUTE_PROXY_HOPS);
  app.set("env", "test");
  app.use((req, res, next) => (istInitWebhookAnfrage(req) ? schranke(req, res, next) : next()));
  app.use(express.json());
  app.use(makeElevenLabsInitWebhookRoutes({ store: leererSpeicher(), config, bridges: { clearDeadlines: () => {} } }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await run({ baseUrl: `http://127.0.0.1:${server.address().port}` });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function anfrageKopfzeilen({ token, ip }) {
  const headers = { "content-type": "application/json" };
  if (token) headers[INIT_TOKEN_HEADER] = token;
  if (ip) headers["x-forwarded-for"] = ip;
  return headers;
}

async function initPost(baseUrl, { pfad = ELEVENLABS_INIT_PATH, token, ip, rohKoerper = LEERES_JSON }) {
  const res = await abrufMitFrist(`${baseUrl}${pfad}`, { method: "POST", headers: anfrageKopfzeilen({ token, ip }), body: rohKoerper });
  return { status: res.status, text: await res.text(), retryAfter: res.headers.get("retry-after") };
}

async function wiederholtePosts(baseUrl, { anzahl, ...anfrage }) {
  const antworten = [];
  for (let nummer = 0; nummer < anzahl; nummer += 1) antworten.push(await initPost(baseUrl, anfrage));
  return antworten;
}

const statusFolge = (antworten) => antworten.map((antwort) => antwort.status);
const gleicheStatus = (anzahl, status) => Array.from({ length: anzahl }, () => status);
const bindungsKoerper = (bindung) => JSON.stringify(initBindungsKoerper({ bindung, agentId: AGENT_ID, conversationId: CONV }));

const fehlversucheBisZumLimit = (baseUrl, anfrage = {}) =>
  wiederholtePosts(baseUrl, { anzahl: FEHLVERSUCHE_JE_MINUTE, token: FALSCHES_TOKEN, ip: IP_X, ...anfrage });

test("IEX-A7-1: 30 Fehlversuche je IP -> 403, der 31. -> 429 mit konstantem Koerper und Retry-After", async () => {
  await mitSchrankeVorParser(async ({ baseUrl }) => {
    const erlaubt = await fehlversucheBisZumLimit(baseUrl);
    const gedrosselt = await initPost(baseUrl, { token: FALSCHES_TOKEN, ip: IP_X });

    assert.deepEqual(statusFolge(erlaubt), gleicheStatus(FEHLVERSUCHE_JE_MINUTE, HTTP_FORBIDDEN));
    for (const antwort of erlaubt) assert.equal(antwort.text, JSON.stringify(INIT_ANTWORT.VERWEIGERT));
    assert.equal(gedrosselt.status, HTTP_TOO_MANY_REQUESTS);
    assert.equal(gedrosselt.text, JSON.stringify(INIT_ANTWORT.GEDROSSELT));
    const sekunden = Number(gedrosselt.retryAfter);
    assert.ok(Number.isInteger(sekunden) && sekunden >= 1 && sekunden <= SEKUNDEN_JE_FENSTER, `Retry-After=${gedrosselt.retryAfter}`);
  });
});

test("IEX-A7-2: Ablehnungen nach gueltigem Token zaehlen nie - 40x404, danach 30 Fehlversuche derselben IP -> alle 403", async () => {
  await mitSchrankeVorParser(async ({ baseUrl }) => {
    const gueltige = await wiederholtePosts(baseUrl, {
      anzahl: ABLEHNUNGEN_NACH_GUELTIGEM_TOKEN,
      token: INIT_TOKEN,
      ip: IP_X,
      rohKoerper: bindungsKoerper(FREMDES_BINDUNGS_TOKEN),
    });
    assert.deepEqual(statusFolge(gueltige), gleicheStatus(ABLEHNUNGEN_NACH_GUELTIGEM_TOKEN, HTTP_NOT_FOUND));
    for (const antwort of gueltige) assert.equal(antwort.text, JSON.stringify(INIT_ANTWORT.KEIN_ANRUF));

    const fehlversuche = await fehlversucheBisZumLimit(baseUrl);
    assert.deepEqual(statusFolge(fehlversuche), gleicheStatus(FEHLVERSUCHE_JE_MINUTE, HTTP_FORBIDDEN));
  });
});

test("IEX-A7-3: ungueltiges Token wird nie geparst - kaputtes JSON -> 403 bzw. 429, gueltiges Token + kaputtes JSON -> 400", async () => {
  await mitSchrankeVorParser(async ({ baseUrl }) => {
    const erlaubt = await fehlversucheBisZumLimit(baseUrl, { rohKoerper: KAPUTTES_JSON });
    const gedrosselt = await initPost(baseUrl, { token: FALSCHES_TOKEN, ip: IP_X, rohKoerper: KAPUTTES_JSON });
    const gueltig = await initPost(baseUrl, { token: INIT_TOKEN, ip: IP_X, rohKoerper: KAPUTTES_JSON });

    assert.deepEqual(statusFolge(erlaubt), gleicheStatus(FEHLVERSUCHE_JE_MINUTE, HTTP_FORBIDDEN));
    assert.equal(gedrosselt.status, HTTP_TOO_MANY_REQUESTS);
    assert.equal(gueltig.status, HTTP_BAD_REQUEST);
  });
});

test("IEX-A7-5: die Drosselung von IP X laesst IP Y unberuehrt", async () => {
  await mitSchrankeVorParser(async ({ baseUrl }) => {
    await fehlversucheBisZumLimit(baseUrl);
    const gedrosseltX = await initPost(baseUrl, { token: FALSCHES_TOKEN, ip: IP_X });
    const ersterVersuchY = await initPost(baseUrl, { token: FALSCHES_TOKEN, ip: IP_Y });

    assert.equal(gedrosseltX.status, HTTP_TOO_MANY_REQUESTS);
    assert.equal(ersterVersuchY.status, HTTP_FORBIDDEN);
  });
});

for (const pfad of [`${ELEVENLABS_INIT_PATH}/`, ELEVENLABS_INIT_PATH.toUpperCase(), "/Webhooks/ElevenLabs/Init"])
  test(`IEX-A7-8: nur die genaue Adresse erreicht den Init-Webhook, unter ${pfad} gibt es ihn nicht`, async () => {
    await mitSchrankeVorParser(async ({ baseUrl }) => {
      const kaputt = await initPost(baseUrl, { pfad, token: FALSCHES_TOKEN, ip: IP_X, rohKoerper: KAPUTTES_JSON });
      assert.equal(kaputt.status, HTTP_BAD_REQUEST, "unter der falschen Adresse prueft niemand das Token, der Koerper wird gelesen");

      const anfrage = { token: INIT_TOKEN, ip: IP_X, rohKoerper: bindungsKoerper(FREMDES_BINDUNGS_TOKEN) };
      const variante = await initPost(baseUrl, { ...anfrage, pfad });
      assert.equal(variante.status, HTTP_NOT_FOUND);
      assert.ok(!variante.text.includes("kein_laufender_anruf"), `die Antwort kommt nicht vom Init-Webhook: ${variante.text}`);

      const genau = await initPost(baseUrl, anfrage);
      assert.deepEqual([genau.status, genau.text], [HTTP_NOT_FOUND, '{"error":"kein_laufender_anruf"}']);
    });
  });

for (const { methode, gilt } of [
  { methode: "POST", gilt: true },
  { methode: "GET", gilt: false },
  { methode: "PUT", gilt: false },
])
  test(`Die Schranke des Init-Webhooks gilt nur fuer POST, andere Methoden bleiben unter dem allgemeinen Limit: ${methode}`, () => {
    assert.equal(istInitWebhookAnfrage({ method: methode, path: ELEVENLABS_INIT_PATH }), gilt);
  });

async function mitSpawnServer(env, run) {
  const srv = await starteHermesAufTestdatenbank({
    env: { ...elInboundInitSpawnEnv(AGENT_ID), ...env },
    seed: spawnSeedWartenderElCall({ callId: SPAWN_CALL_ID, bindungsToken: SPAWN_BINDUNGS_TOKEN, answeredVorS: FRISCH_BEANTWORTET_S }),
  });
  try {
    await run({ srv, baseUrl: srv.localUrl });
  } finally {
    await srv.stop();
  }
}

const spawnCall = (zustand) => zustand.calls.find((eintrag) => eintrag.id === SPAWN_CALL_ID);
const istGebunden = (zustand) => spawnCall(zustand)?.elevenlabsConversationId === CONV;
const gebundenerStand = (srv, t) =>
  srv.warteBis(t, async () => {
    const zustand = await srv.leseSpeicher();
    return istGebunden(zustand) && zustand;
  });

async function healthzVonIp(baseUrl, ip) {
  const res = await abrufMitFrist(`${baseUrl}/healthz`, { headers: { "x-forwarded-for": ip } });
  await res.text();
  return res.status;
}

test("IEX-A7-9: am echten Server (app.js) - Schranke vor den Parsern und ausserhalb des globalen Limiters, die gedrosselte IP bindet trotzdem, und weder IP noch Token stehen im Protokoll", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitSpawnServer({ RATE_LIMIT_PER_MIN: String(GLOBALES_TESTLIMIT) }, async ({ srv, baseUrl }) => {
    const gueltige = await wiederholtePosts(baseUrl, { anzahl: GUELTIGE_ANFRAGEN_UEBER_LIMIT, token: SPAWN_INIT_TOKEN, ip: IP_X });
    assert.deepEqual(statusFolge(gueltige), gleicheStatus(GUELTIGE_ANFRAGEN_UEBER_LIMIT, HTTP_NOT_FOUND));

    const fehlversuche = await fehlversucheBisZumLimit(baseUrl, { rohKoerper: KAPUTTES_JSON });
    assert.deepEqual(statusFolge(fehlversuche), gleicheStatus(FEHLVERSUCHE_JE_MINUTE, HTTP_FORBIDDEN));
    const gedrosselt = await initPost(baseUrl, { token: FALSCHES_TOKEN, ip: IP_X });
    assert.equal(gedrosselt.status, HTTP_TOO_MANY_REQUESTS);

    const bindung = await initPost(baseUrl, { token: SPAWN_INIT_TOKEN, ip: IP_X, rohKoerper: bindungsKoerper(SPAWN_BINDUNGS_TOKEN) });
    assert.equal(bindung.status, HTTP_OK, bindung.text);
    assert.ok(istGebunden(await gebundenerStand(srv, t)));

    const healthzStatus = [];
    for (let nummer = 0; nummer <= GLOBALES_TESTLIMIT; nummer += 1) healthzStatus.push(await healthzVonIp(baseUrl, IP_X));
    assert.ok(healthzStatus.slice(0, GLOBALES_TESTLIMIT).every((status) => status !== HTTP_TOO_MANY_REQUESTS), healthzStatus.join(","));
    assert.equal(healthzStatus.at(-1), HTTP_TOO_MANY_REQUESTS, "Positiv-Kontrolle: der globale Limiter zaehlt Aufrufe von /healthz");

    for (const verboten of [IP_X, SPAWN_INIT_TOKEN, FALSCHES_TOKEN, SPAWN_BINDUNGS_TOKEN])
      assert.ok(!srv.stdout.includes(verboten), `das Protokoll des Servers enthaelt ${verboten}`);
  });
});

test("IEX-A7-10: am echten Server erreicht die Pfadvariante den Handler nicht, die exakte Form bindet", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitSpawnServer({}, async ({ srv, baseUrl }) => {
    const variante = await initPost(baseUrl, {
      pfad: `${ELEVENLABS_INIT_PATH}/`,
      token: SPAWN_INIT_TOKEN,
      rohKoerper: bindungsKoerper(SPAWN_BINDUNGS_TOKEN),
    });
    assert.notEqual(variante.status, HTTP_OK, variante.text);
    assert.equal(istGebunden(await srv.leseSpeicher()), false);

    const exakt = await initPost(baseUrl, { token: SPAWN_INIT_TOKEN, rohKoerper: bindungsKoerper(SPAWN_BINDUNGS_TOKEN) });
    assert.equal(exakt.status, HTTP_OK, exakt.text);
    assert.ok(istGebunden(await gebundenerStand(srv, t)));
  });
});
