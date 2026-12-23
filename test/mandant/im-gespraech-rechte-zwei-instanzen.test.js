import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { planProfileFor } from "../../src/begriffe/plans.ts";
import { nowSeconds, seedCall, seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import {
  BOOTSTRAP_TENANT_ID,
  makePgStore,
  pgliteAlsRolleOhneSuperuser,
  starteHermesAufPglite,
} from "../pg-helpers.js";


const TENANT = "t_im_gespraech";
const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const MS_JE_S = 1000;
const KUNDE_LESEN = /FROM tenant t\s/;
const KUNDE_LESEN_LOG = "[pg] kunde lesen fehlgeschlagen";

const CONSULT_PATH = "/webhooks/elevenlabs/consult";
const LOOKUP_PATH = "/webhooks/elevenlabs/lookup";
const TOOL_TOKEN_HEADER = "x-hermes-tool-token";
const TOOL_TOKEN = "im-gespraech-werkzeug-geheimnis";
const CALL_ID = "call_im_gespraech";
const GESPRAECH = "conv_im_gespraech";
const FRAGE = "Darf ich den Termin am Donnerstag zusagen?";
const SUCHE = "Oeffnungszeiten Werkstatt Musterstrasse";
const KEIN_ANRUF = { error: "kein_laufender_anruf" };

const RECHTE_ENV = Object.freeze({
  MULTI_TENANT: "true",
  CONSULT_ENABLED: "true",
  ASSISTANT_CONTEXT_ENABLED: "true",
  IN_CALL_CONSULT_ENABLED: "true",
  LOOKUP_ENABLED: "true",
  EXA_API_KEY: "exa-im-gespraech-schluessel",
  ELEVENLABS_TOOL_TOKEN: TOOL_TOKEN,
  CONSULT_WAIT_MS: "200",
  CONSULT_OPEN_MS: "1500",
  EL_CONSULT_DELIVERY_MS: "400",
  EL_CONSULT_ACK_MS: "400",
  EL_CONSULT_ANSWER_MS: "1500",
});

function seed(rechte) {
  return seedState({
    tenants: [{ id: TENANT, status: "active", ownerName: "Kunde Beispiel", kycLevel: "card", ...kontingentSaat() }],
    profiles: { [TENANT]: { ...planProfileFor("business"), ...rechte } },
    calls: [
      seedCall({
        id: CALL_ID,
        tenantId: TENANT,
        status: "active",
        direction: "outbound",
        maxDurationS: 600,
        answeredAt: new Date(nowSeconds() * MS_JE_S).toISOString(),
        elevenlabsConversationId: GESPRAECH,
      }),
    ],
  });
}

async function starteSuchdienst() {
  const anfragen = [];
  const server = http.createServer((req, res) => {
    let roh = "";
    req.on("data", (stueck) => (roh += stueck));
    req.on("end", () => {
      anfragen.push(roh);
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end(JSON.stringify({ results: [{ title: "Werkstatt", url: "https://x.invalid", highlights: ["Mo bis Fr 8 bis 18 Uhr"] }] }));
    });
  });
  await new Promise((weiter) => server.listen(0, "127.0.0.1", weiter));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    anfragen,
    close: () => new Promise((weiter) => server.close(weiter)),
  };
}

async function mitInstanzB(rechte, lauf) {
  const suchdienst = await starteSuchdienst();
  let srv = null;
  try {
    srv = await starteHermesAufPglite({ env: { ...RECHTE_ENV, EXA_API_BASE: suchdienst.url }, seed: seed(rechte) });
    await srv.leseSpeicher();
    return await lauf({ srv, suchdienst });
  } finally {
    await srv?.stop();
    await suchdienst.close();
  }
}

const rechteAufA = (srv, rechte) =>
  srv.sql("UPDATE profile SET data = data || $2::jsonb WHERE tenant_id = $1", [TENANT, JSON.stringify(rechte)]);

const werkzeug = (srv, pfad, koerper) =>
  abrufMitFrist(`${srv.localUrl}${pfad}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", [TOOL_TOKEN_HEADER]: TOOL_TOKEN },
    body: JSON.stringify({ conversation_id: GESPRAECH, ...koerper }),
  });

const rueckfrage = (srv) => werkzeug(srv, CONSULT_PATH, { question: FRAGE });
const recherche = (srv) => werkzeug(srv, LOOKUP_PATH, { query: SUCHE });

const rueckfragenAmAnruf = async (srv) => {
  const anruf = (await srv.leseSpeicher()).calls.find((call) => call.id === CALL_ID);
  return Array.isArray(anruf?.consults) ? anruf.consults.length : 0;
};

async function abgelehnt(antwort, was) {
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_NOT_FOUND, `${was} muss abgelehnt werden, war ${antwort.status}: ${text}`);
  assert.deepEqual(JSON.parse(text), KEIN_ANRUF);
}

async function angenommen(antwort, was) {
  assert.ok(antwort.ok, `${was} muss angenommen werden, war ${antwort.status}: ${await antwort.clone().text()}`);
}

test("schaltet A die Rueckfrage ab, lehnt B die Rueckfrage im laufenden Gespraech ab, und beim Kunden kommt keine Frage an", { timeout: ZEITGRENZE_MS }, async () => {
  await mitInstanzB({ allowConsult: true }, async ({ srv }) => {
    await rechteAufA(srv, { allowConsult: false });

    await abgelehnt(await rueckfrage(srv), "die Rueckfrage nach dem Abschalten auf A");
    assert.equal(await rueckfragenAmAnruf(srv), 0, "B hat die Frage trotz abgeschaltetem Recht an den Kunden weitergereicht");
  });
});

test("schaltet A die Rueckfrage ein, nimmt B die Rueckfrage im laufenden Gespraech an", { timeout: ZEITGRENZE_MS }, async () => {
  await mitInstanzB({ allowConsult: false }, async ({ srv }) => {
    await rechteAufA(srv, { allowConsult: true });

    await angenommen(await rueckfrage(srv), "die Rueckfrage nach dem Einschalten auf A");
    assert.equal(await rueckfragenAmAnruf(srv), 1);
  });
});

test("schaltet A die Recherche ab, lehnt B die Suche im laufenden Gespraech ab, und der Suchdienst wird nicht gefragt", { timeout: ZEITGRENZE_MS }, async () => {
  await mitInstanzB({ allowLookup: true }, async ({ srv, suchdienst }) => {
    await rechteAufA(srv, { allowLookup: false });

    await abgelehnt(await recherche(srv), "die Suche nach dem Abschalten auf A");
    assert.equal(suchdienst.anfragen.length, 0, "B hat die Suche trotz abgeschaltetem Recht an den Suchdienst geschickt");
  });
});

test("schaltet A die Recherche ein, sucht B im laufenden Gespraech", { timeout: ZEITGRENZE_MS }, async () => {
  await mitInstanzB({ allowLookup: false }, async ({ srv, suchdienst }) => {
    await rechteAufA(srv, { allowLookup: true });

    const antwort = await recherche(srv);
    assert.equal(antwort.status, HTTP_OK, `die Suche nach dem Einschalten auf A muss laufen: ${await antwort.clone().text()}`);
    assert.equal(suchdienst.anfragen.length, 1);
  });
});

test("ist der Kunde nicht lesbar, lehnt B Rueckfrage und Suche im laufenden Gespraech ab, obwohl seine Kopie sie erlaubt, und meldet den Lesefehler", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitInstanzB({ allowConsult: true, allowLookup: true }, async ({ srv, suchdienst }) => {
    await srv.stoeren.mitFehler(KUNDE_LESEN);

    await abgelehnt(await rueckfrage(srv), "die Rueckfrage bei nicht lesbarem Kunden");
    await abgelehnt(await recherche(srv), "die Suche bei nicht lesbarem Kunden");
    assert.equal(suchdienst.anfragen.length, 0, "der Suchdienst darf bei nicht lesbarem Kunden nicht gefragt werden");
    await srv.warteBis(t, () => srv.stdout.includes(KUNDE_LESEN_LOG));

    await srv.stoeren.aufheben();
    assert.equal(await rueckfragenAmAnruf(srv), 0, "bei nicht lesbarem Kunden darf keine Frage beim Kunden ankommen");
  });
});


const BOOT_NUMMER = "+15005550006";
const GEGENUEBER = "+4915112345678";

function runnerFuer(db, vorQuery = () => {}) {
  const client = {
    query: async (text, params) => {
      await vorQuery(text);
      return db.query(text, params);
    },
    exec: (sql) => db.exec(sql),
  };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner) {
  const speicher = makePgStore(runner);
  await speicher.init();
  return speicher;
}

async function gedaechtnisAufbauen({ erlaubt, vorQuery }) {
  const db = await pgliteAlsRolleOhneSuperuser();
  const a = await instanz(runnerFuer(db));
  await a.updateSettings(BOOTSTRAP_TENANT_ID, { allowCallMemory: erlaubt });
  await a.drainFlushes();
  const b = await instanz(runnerFuer(db, vorQuery));
  const frueher = b.createCall({ direction: "outbound", from: BOOT_NUMMER, to: GEGENUEBER, tenantId: BOOTSTRAP_TENANT_ID });
  await b.persistCall(frueher.id);
  await b.recordCallAssessment(frueher.id, { objectiveAchieved: null, result: { outcome: "Termin vereinbart", facts: [] } });
  await b.save();
  return { a, b };
}

const gedaechtnis = (speicher) => speicher.counterpartyMemoryGelesen(BOOTSTRAP_TENANT_ID, GEGENUEBER);

test("schaltet A das Gespraechsgedaechtnis ab, erinnert sich B beim naechsten Gespraech nicht mehr, ohne nachzuladen", async () => {
  const { a, b } = await gedaechtnisAufbauen({ erlaubt: true });
  assert.equal((await gedaechtnis(b)).length, 1, "Ausgangslage: B erinnert sich an das fruehere Gespraech");

  await a.updateSettings(BOOTSTRAP_TENANT_ID, { allowCallMemory: false });
  await a.drainFlushes();

  assert.deepEqual(await gedaechtnis(b), [], "B gibt das Gedaechtnis trotz abgeschaltetem Recht in das Gespraech");
});

test("schaltet A das Gespraechsgedaechtnis ein, erinnert sich B beim naechsten Gespraech, ohne nachzuladen", async () => {
  const { a, b } = await gedaechtnisAufbauen({ erlaubt: false });
  assert.deepEqual(await gedaechtnis(b), [], "Ausgangslage: ohne Recht kein Gedaechtnis");

  await a.updateSettings(BOOTSTRAP_TENANT_ID, { allowCallMemory: true });
  await a.drainFlushes();

  const eintraege = await gedaechtnis(b);
  assert.equal(eintraege.length, 1, "B folgt dem eingeschalteten Recht von A nicht");
  assert.equal(eintraege[0].outcome, "Termin vereinbart");
});

test("ist der Kunde nicht lesbar, gibt B kein Gespraechsgedaechtnis heraus, obwohl seine Kopie es erlaubt, und meldet den Lesefehler", async (t) => {
  const zustand = { kaputt: false };
  const { b } = await gedaechtnisAufbauen({
    erlaubt: true,
    vorQuery: (text) => {
      if (zustand.kaputt && KUNDE_LESEN.test(text)) throw new Error("Datenbank weg");
    },
  });
  const fehlerausgabe = t.mock.method(console, "error", () => {});

  zustand.kaputt = true;
  const eintraege = await gedaechtnis(b);
  zustand.kaputt = false;

  assert.deepEqual(eintraege, [], "bei nicht lesbarem Kunden gilt das Gedaechtnis als abgeschaltet");
  assert.ok(
    fehlerausgabe.mock.calls.some((aufruf) => String(aufruf.arguments[0]).startsWith(KUNDE_LESEN_LOG)),
    "der Lesefehler muss im Log stehen",
  );
});
