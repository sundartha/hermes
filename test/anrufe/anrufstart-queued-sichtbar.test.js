import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import express from "express";

import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import * as speicher from "../../src/store/eingang.js";
import { registerTools } from "../../src/mcp/mcp-tools.js";
import { seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitAboGelesen } from "../helpers/abo-gelesen-attrappe.js";
import { vorspannMandantenUmgebung } from "../gemeinsam/vorspann-fahrzeug.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { makePgTestStore, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { makeTelnyxSigner, starteAttrappe, vorspannUmgebung } from "./el-bein-attrappe.js";
import { beendeAnrufOhneLeitung, legeLaufendenAnrufAn } from "./laufender-anruf.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const HTTP_OK = 200;
const HTTP_SERVER_FEHLER = 500;
const ZEITGRENZE_MS = 120_000;
const KUNDEN = 4;
const PLAETZE = 4;
const WAHL_PFAD = "/v2/calls";
const BUDGET_UMGEBUNG = { MAX_BUDGET_EUR: "10", VOICE_TARIFF_DOMESTIC_CENTS: "20", VOICE_TARIFF_DEFAULT_CENTS: "20", ALLOWED_COUNTRY_CODES: "*" };
const kundeVon = (index) => `t_queued_${index}`;
const absenderVon = (index) => `+1202555${String(3100 + index).padStart(4, "0")}`;
const zielVon = (nummer) => `+1202555${String(6100 + nummer).padStart(4, "0")}`;

function seedKunden() {
  const indizes = Array.from({ length: KUNDEN }, (_, index) => index);
  return seedState({
    tenants: indizes.map((index) => ({
      id: kundeVon(index),
      status: "active",
      kycLevel: "card",
      ownerName: "Eve Example",
      country: "US",
      ...kontingentSaat(),
    })),
    numbers: indizes.map((index) => ({
      id: `num_queued_${index}`,
      e164: absenderVon(index),
      tenantId: kundeVon(index),
      provider: "telnyx",
      status: "active",
      providerNumberId: null,
      providerAgentPhoneNumberId: `phnum_queued_${index}`,
    })),
    profiles: Object.fromEntries(indizes.map((index) => [kundeVon(index), { maxCallsPerHour: 100 }])),
  });
}

const kopf = (index) => ({ "Content-Type": "application/json", "X-Internal-Tenant": kundeVon(index) });

async function rufeAn(srv, index, ziel) {
  const res = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: kopf(index),
    body: JSON.stringify({ to: ziel, objective: "Tisch fuer zwei reservieren (queued sichtbar)", opening_sentence: "Es geht um Folgendes: Tisch fuer zwei reservieren (queued sichtbar)." }),
  });
  assert.equal(res.status, HTTP_OK);
  return res.json();
}

const lies = async ({ srv, index, pfad, methode = "GET" }) => {
  const res = await abrufMitFrist(`${srv.localUrl}${pfad}`, { headers: kopf(index), method: methode });
  assert.equal(res.status, HTTP_OK);
  return res.json();
};

async function mitVollerPlattform(t, lauf) {
  const attrappe = await starteAttrappe();
  const kunden = Array.from({ length: KUNDEN }, (_, index) => kundeVon(index));
  const env = {
    ...vorspannUmgebung({ attrappe, signer: makeTelnyxSigner(), publicUrl: "https://agent.test", kennung: "queued" }),
    ...vorspannMandantenUmgebung(kunden),
    ...BUDGET_UMGEBUNG,
  };
  let srv = null;
  try {
    srv = await starteHermesAufTestdatenbank({ env, seed: seedKunden() });
    const laufende = [];
    for (let nummer = 0; nummer < PLAETZE; nummer += 1) laufende.push((await rufeAn(srv, nummer, zielVon(nummer))).callId);
    const wartend = (await rufeAn(srv, KUNDEN - 1, zielVon(900))).callId;
    await srv.warteBis(t, async () => (await srv.leseSpeicher()).calls.length >= PLAETZE + 1);
    const gewaehlt = () => attrappe.pfade.filter((pfad) => pfad === WAHL_PFAD).length;
    await lauf({ srv, laufende, wartend, gewaehlt });
  } finally {
    await srv?.stop();
    await attrappe.close();
  }
}

test("queued: ein wartender Anruf steht in der Anrufabfrage und in der Anrufliste als queued, ein laufender nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitVollerPlattform(t, async ({ srv, laufende, wartend }) => {
    const einzeln = await lies({ srv, index: KUNDEN - 1, pfad: `/api/calls/${wartend}` });
    assert.equal(einzeln.status, "active");
    assert.equal(einzeln.queued, true);
    const laufend = await lies({ srv, index: 0, pfad: `/api/calls/${laufende[0]}` });
    assert.equal(laufend.queued, undefined);
    const liste = (await lies({ srv, index: KUNDEN - 1, pfad: "/api/state" })).calls;
    assert.equal(liste.find((eintrag) => eintrag.id === wartend).queued, true);
    assert.equal(liste.find((eintrag) => eintrag.id === laufende[KUNDEN - 1]).queued, undefined);
  });
});

test("queued: cancel_call eines wartenden Anrufs beendet ihn als cancelled, ohne Wahl, und er steht danach nicht mehr als queued da", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitVollerPlattform(t, async ({ srv, wartend, gewaehlt }) => {
    assert.equal(gewaehlt(), PLAETZE);
    const antwort = await lies({ srv, index: KUNDEN - 1, pfad: `/api/calls/${wartend}/cancel`, methode: "POST" });
    assert.equal(antwort.status, "cancelled");
    const danach = await lies({ srv, index: KUNDEN - 1, pfad: `/api/calls/${wartend}` });
    assert.equal(danach.status, "cancelled");
    assert.equal(danach.queued, undefined);
    assert.equal(danach.callControlId ?? null, null);
    assert.equal(gewaehlt(), PLAETZE);
  });
});

async function mitGateway(antworten, lauf) {
  const optionen = mitTexterzeugung({ identity: null, scopedTenant: "tenant_queued", consultAllowed: true, language: "de" });
  const server = http.createServer((req, res) => {
    res.writeHead(HTTP_OK, { "content-type": "application/json" });
    res.end(JSON.stringify(antworten[req.url]));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = `http://127.0.0.1:${server.address().port}`;
  const handlers = new Map();
  registerTools(
    { registerTool: (name, _c, handler) => handlers.set(name, handler), registerResource() {} },
    optionen,
  );
  try {
    return await lauf(handlers);
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    await new Promise((resolve) => server.close(resolve));
  }
}

const EINTRAG = { id: "call_q", direction: "outbound", to: "+12025550123", startedAt: "2026-11-18T10:00:00.000Z", transcript: [] };

const FAELLE = [
  { name: "wartend", zusatz: { status: "active", queued: true }, erwartet: "queued" },
  { name: "waehlend", zusatz: { status: "active" }, erwartet: "dialing" },
  { name: "angenommen", zusatz: { status: "active", answeredAt: "2026-11-18T10:00:05.000Z" }, erwartet: "in_progress" },
  { name: "angenommen und noch wartend markiert", zusatz: { status: "active", queued: true, answeredAt: "2026-11-18T10:00:05.000Z" }, erwartet: "in_progress" },
  { name: "beendet", zusatz: { status: "completed", queued: true }, erwartet: "completed" },
];

for (const { name, zusatz, erwartet } of FAELLE) {
  test(`queued: get_call_status und list_calls melden einen ${name}en Anruf als ${erwartet}`, async () => {
    const antworten = { "/api/calls/call_q": { ...EINTRAG, ...zusatz }, "/api/state?result_language=de": { calls: [{ ...EINTRAG, ...zusatz }] } };
    await mitGateway(antworten, async (handlers) => {
      const status = await handlers.get("get_call_status")({ call_id: "call_q", language: "de" });
      assert.equal(status.structuredContent.status, erwartet);
      const [eintrag] = (await handlers.get("list_calls")({ language: "de" })).structuredContent.calls;
      assert.equal(eintrag.status, erwartet);
    });
  });
}

const MANDANT = "t_queued_leitung";
const WARTENDER_ANRUF = {
  id: "call_wartet",
  tenantId: MANDANT,
  direction: "outbound",
  status: "active",
  answeredAt: null,
  callControlId: null,
};

async function liesEinzeln({ anruf, leitungsplaetze }) {
  const tenant = { requestTenant: () => MANDANT, requireTenant: () => MANDANT, tenantOwnsCall: () => true };
  const store = mitAboGelesen({ anrufFuerAnsicht: async () => anruf, leitungsplaetze });
  const app = express();
  app.use(makeReadRoutes({ store, config: {}, audit: () => {}, tenant }));
  const server = await new Promise((listening) => {
    const http = app.listen(0, "127.0.0.1", () => listening(http));
  });
  try {
    const res = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls/${anruf.id}`);
    const text = await res.text();
    return { status: res.status, text, body: res.status === HTTP_OK ? JSON.parse(text) : null };
  } finally {
    await new Promise((fertig) => server.close(fertig));
  }
}

const mitPlaetzen = (belegt) => ({ belegteAnrufe: async () => new Set(belegt) });

const ABFRAGE_FAELLE = [
  { name: "ohne Platz", leitungsplaetze: mitPlaetzen([]), erwartet: true },
  { name: "mit Platz", leitungsplaetze: mitPlaetzen([WARTENDER_ANRUF.id]), erwartet: undefined },
  { name: "eingehend", anruf: { direction: "inbound" }, leitungsplaetze: mitPlaetzen([]), erwartet: undefined },
  { name: "beendet", anruf: { status: "completed" }, leitungsplaetze: mitPlaetzen([]), erwartet: undefined },
  { name: "angenommen", anruf: { answeredAt: "2026-11-18T10:00:05.000Z" }, leitungsplaetze: mitPlaetzen([]), erwartet: undefined },
  { name: "mit Anbieterkennung", anruf: { callControlId: "cc_1" }, leitungsplaetze: mitPlaetzen([]), erwartet: undefined },
  { name: "ohne Platztabelle", leitungsplaetze: undefined, erwartet: undefined },
];

for (const { name, anruf = {}, leitungsplaetze, erwartet } of ABFRAGE_FAELLE) {
  test(`queued: ein Anruf ${name} steht ${erwartet ? "als queued" : "nicht als queued"} in der Anrufabfrage`, async () => {
    const { status, body } = await liesEinzeln({ anruf: { ...WARTENDER_ANRUF, ...anruf }, leitungsplaetze });
    assert.equal(status, HTTP_OK);
    assert.equal(body.queued, erwartet);
    assert.equal(body.id, WARTENDER_ANRUF.id);
  });
}

test("queued: sind die Leitungsplätze nicht lesbar, meldet die Anrufabfrage einen Fehler, statt den wartenden Anruf als wählend zu zeigen", async (t) => {
  t.mock.method(console, "error", () => {});
  const leitungsplaetze = { belegteAnrufe: () => Promise.reject(new Error("Datenbank weg")) };
  const { status, text } = await liesEinzeln({ anruf: WARTENDER_ANRUF, leitungsplaetze });
  assert.equal(status, HTTP_SERVER_FEHLER, text);
});

test("queued: die Platztabelle wird nur nach Anrufen gefragt, die warten koennen", async () => {
  const gefragt = [];
  const leitungsplaetze = {
    belegteAnrufe: async (kennungen) => {
      gefragt.push(kennungen);
      return new Set();
    },
  };
  await liesEinzeln({ anruf: { ...WARTENDER_ANRUF, status: "completed" }, leitungsplaetze });
  assert.deepEqual(gefragt, []);
  await liesEinzeln({ anruf: WARTENDER_ANRUF, leitungsplaetze });
  assert.deepEqual(gefragt, [[WARTENDER_ANRUF.id]]);
});

test("queued: belegteAnrufe nennt nur Anrufe mit gueltigem Platz, im Speicher und in Postgres", async () => {
  const { db, runner } = await makePgTestStore();
  const anfrage = (callId) => ({ callId, tenantId: MANDANT, weg: "elevenlabs", hoechstzahlKunde: 2 });
  const sql = (text, werte) => db.query(text, werte);
  for (const callId of ["c_mit_platz", "c_frei_gegeben"]) await legeLaufendenAnrufAn(sql, { callId, tenantId: MANDANT });
  const imSpeicher = speicher.makeLeitungsplaetze();
  const faelle = [
    { plaetze: imSpeicher, gibFrei: (callId) => imSpeicher.freigeben(callId) },
    { plaetze: speicher.makePostgresLeitungsplaetze(runner), gibFrei: (callId) => beendeAnrufOhneLeitung(sql, callId) },
  ];
  for (const { plaetze, gibFrei } of faelle) {
    await plaetze.belegenAusgehend(anfrage("c_mit_platz"));
    await plaetze.belegenAusgehend(anfrage("c_frei_gegeben"));
    await gibFrei("c_frei_gegeben");
    const belegt = await plaetze.belegteAnrufe(["c_mit_platz", "c_frei_gegeben", "c_unbekannt"]);
    assert.deepEqual([...belegt], ["c_mit_platz"]);
    assert.deepEqual([...(await plaetze.belegteAnrufe([]))], []);
  }
  await db.query("UPDATE leitungsplatz SET ablauf_um = now() - interval '1 minute'");
  const abgelaufen = await speicher.makePostgresLeitungsplaetze(runner).belegteAnrufe(["c_mit_platz"]);
  assert.deepEqual([...abgelaufen], []);
});

test("queued: get_call_status zeigt bei einem wartenden Anruf die letzten Transkriptzeilen", async () => {
  const eintrag = { ...EINTRAG, status: "active", queued: true, transcript: [{ role: "counterparty", text: "Hallo?" }] };
  await mitGateway({ "/api/calls/call_q": eintrag }, async (handlers) => {
    const status = (await handlers.get("get_call_status")({ call_id: "call_q", language: "de" })).structuredContent;
    assert.equal(status.status, "queued");
    assert.deepEqual(status.last_transcript_lines, [{ role: "counterparty", text: "Hallo?" }], "die Zeile steht als Rolle und Text");
  });
});
