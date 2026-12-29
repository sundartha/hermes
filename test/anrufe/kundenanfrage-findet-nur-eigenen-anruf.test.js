import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";

import { makeCallRoutes } from "../../src/anrufe/routen/api-calls.ts";
import { makeReadRoutes } from "../../src/anrufe/routen/api-read.ts";
import { config } from "../../src/config.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { lesenDesAnrufs, stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { makePgStore, macheRueckfrageSql, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

config.tenancy.consultEnabled = true;
config.tenancy.assistantContextEnabled = true;

const KUNDE_A = "t_kundenanfrage_a";
const KUNDE_B = "t_kundenanfrage_b";
const ANBIETERKENNUNG = "CA_kundenanfrage_a";
const BEENDET = "2026-01-01T09:05:00.000Z";

async function instanzAuf(db) {
  const runner = { withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }) };
  const store = makePgStore(runner);
  await store.init();
  return Object.assign(store, { rueckfrageGelesen: macheRueckfrageSql({ runner }).lesen });
}

async function zweiInstanzenUndZweiKunden() {
  const db = await pgliteAlsRolleOhneSuperuser();
  const a = await instanzAuf(db);
  for (const kunde of [KUNDE_A, KUNDE_B]) {
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [kunde]);
    await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [kunde]);
  }
  return { db, sql: (text, werte) => db.query(text, werte), a, b: await instanzAuf(db) };
}

async function anrufVon(store, tenantId, felder = {}) {
  const call = store.createCall({ direction: "outbound", from: "+4930555000340", to: "+4915112349340", goal: "Termin vereinbaren", tenantId, provider: "telnyx" });
  const angelegteId = call.id;
  Object.assign(call, felder);
  await store.persistCall(angelegteId);
  return call.id;
}

const beendeterAnruf = (store) => anrufVon(store, KUNDE_A, { twilioSid: ANBIETERKENNUNG, status: "completed", endedAt: BEENDET });

async function sucheUeberAlleKundenFaelltAus(t, { db, sql, b }) {
  await db.query("DELETE FROM anruf_schluessel");
  const stoerung = await stoereDatenbank(t, sql, sucheUeberAlleKunden("call"));
  await assert.rejects(b.numberHasActiveCall("+4915112349340"), { message: stoerung.meldung }, "Ausgangslage: die Suche ueber alle Kunden ist gestoert");
  return stoerung;
}

async function starteRouten(t, store, angemeldet) {
  const tenant = { requestTenant: () => angemeldet, requireTenant: () => angemeldet, tenantOwnsCall: (call, tenantId) => call.tenantId === tenantId };
  const mitRueckfragen = Object.assign(Object.create(store), {
    resolveProfile: () => ({ allowConsult: true }),
    kundeOderRueckfall: async (tenantId) => ({ ...(await store.kundeOderRueckfall(tenantId)), profile: { allowConsult: true } }),
  });
  const app = express();
  app.use(express.json());
  app.use(makeReadRoutes({ store, config, audit: () => {}, tenant }));
  app.use(
    makeCallRoutes({
      store: mitRueckfragen,
      config,
      audit: () => {},
      consultDelivery: { waitForEvent: async () => ({ event: "done" }) },
      terminateAndBillCall: async ({ persistEnd }) => persistEnd(),
      hangUpAction: () => async () => {},
      billThunk: () => async () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      tenant,
      internalIdentity: () => "intern",
      OWNER_ID: "owner",
    }),
  );
  const server = await new Promise((lauscht) => {
    const offen = app.listen(0, "127.0.0.1", () => lauscht(offen));
  });
  t.after(() => {
    server.closeAllConnections();
    return new Promise((geschlossen) => server.close(geschlossen));
  });
  return async ({ methode, pfad, koerper }) => {
    const antwort = await abrufMitFrist(`http://127.0.0.1:${server.address().port}${pfad}`, {
      method: methode,
      headers: { "content-type": "application/json" },
      body: koerper && JSON.stringify(koerper),
    });
    const text = await antwort.text();
    return { status: antwort.status, koerper: antwort.headers.get("content-type")?.includes("json") ? JSON.parse(text) : { text } };
  };
}

const KUNDENWEGE = [
  { weg: "GET /api/calls/:id", methode: "GET", ende: "", status: 200, zeigt: { status: "completed" } },
  { weg: "GET /api/calls/:id/consult", methode: "GET", ende: "/consult", status: 200, zeigt: { event: "done" } },
  { weg: "POST /api/calls/:id/consult/answer", methode: "POST", ende: "/consult/answer", koerper: { event_id: "keine-rueckfrage", answers: ["Ja"] }, status: 400, zeigt: { error: "invalid_event_id" } },
  { weg: "POST /api/calls/:id/cancel", methode: "POST", ende: "/cancel", status: 200, zeigt: { status: "completed" } },
];

for (const { weg, methode, ende, koerper, status, zeigt } of KUNDENWEGE) {
  test(`${weg}: Ein Kunde erreicht seinen Anruf ueber Anruf-Id und Anbieterkennung auf einer anderen Instanz, auch waehrend die Suche ueber alle Kunden ausfaellt`, async (t) => {
    t.mock.method(console, "error", () => {});
    const umgebung = await zweiInstanzenUndZweiKunden();
    const callId = await beendeterAnruf(umgebung.a);
    const rufe = await starteRouten(t, umgebung.b, KUNDE_A);
    const stoerung = await sucheUeberAlleKundenFaelltAus(t, umgebung);
    const antworten = [];
    for (const kennung of [callId, ANBIETERKENNUNG]) {
      const antwort = await rufe({ methode, pfad: `/api/calls/${kennung}${ende}`, koerper });
      antworten.push({ kennung, status: antwort.status, ...Object.fromEntries(Object.keys(zeigt).map((feld) => [`antwort.${feld}`, antwort.koerper[feld]])) });
    }
    await stoerung.beheben();
    const erwartet = Object.fromEntries(Object.entries(zeigt).map(([feld, wert]) => [`antwort.${feld}`, wert]));
    assert.deepEqual(antworten, [
      { kennung: callId, status, ...erwartet },
      { kennung: ANBIETERKENNUNG, status, ...erwartet },
    ]);
  });
}

test("Ist der Anruf nicht lesbar, wenn sein Kunde eine Rueckfrage abholt, bekommt er 500, nicht 404", async (t) => {
  t.mock.method(console, "error", () => {});
  const { sql, a, b } = await zweiInstanzenUndZweiKunden();
  const callId = await beendeterAnruf(a);
  const rufe = await starteRouten(t, b, KUNDE_A);
  const stoerung = await stoereDatenbank(t, sql, lesenDesAnrufs(callId));
  const { status } = await rufe({ methode: "GET", pfad: `/api/calls/${callId}/consult` });
  await stoerung.beheben();
  assert.equal(status, 500);
});

const UNTER_KUNDE = [
  { lage: "der Kunde des Anrufs", mandant: KUNDE_A, gefunden: true },
  { lage: "ein anderer Kunde", mandant: KUNDE_B, gefunden: false },
  { lage: "kein Kunde (undefined)", mandant: undefined, gefunden: false },
  { lage: "kein Kunde (null)", mandant: null, gefunden: false },
  { lage: "kein Kunde (leerer Text)", mandant: "", gefunden: false },
];

for (const { lage, mandant, gefunden } of UNTER_KUNDE) {
  test(`Fragt ${lage} nach einem laufenden Anruf, ${gefunden ? "bekommt er ihn" : "findet Hermes nichts"}, und der Anruf bleibt bewacht`, async () => {
    const { a } = await zweiInstanzenUndZweiKunden();
    const callId = await anrufVon(a, KUNDE_A, { twilioSid: ANBIETERKENNUNG });
    const gelesen = [];
    for (const kennung of [callId, ANBIETERKENNUNG]) gelesen.push((await a.leseCall(kennung, { mandant }))?.id ?? null);
    assert.deepEqual(gelesen, gefunden ? [callId, callId] : [null, null]);
    assert.equal(a.anrufHierBewacht(callId), true, "der laufende Anruf bleibt auf seiner Instanz bewacht");
  });
}

test("Trifft eine Kennung bei einem Kunden die Id eines Anrufs und die Anbieterkennung eines anderen, bekommt er den Anruf mit dieser Id", async (t) => {
  const { a, b } = await zweiInstanzenUndZweiKunden();
  const callId = await anrufVon(a, KUNDE_A);
  await anrufVon(a, KUNDE_A, { id: "call_0_kundenanfrage", twilioSid: callId });
  const rufe = await starteRouten(t, b, KUNDE_A);
  assert.equal((await b.leseCall(callId, { mandant: KUNDE_A }))?.id, callId);
  assert.equal((await rufe({ methode: "GET", pfad: `/api/calls/${callId}` })).koerper.id, callId);
});

test("Tragen die Anrufe zweier Kunden dieselbe Anbieterkennung, bekommt jeder Kunde seinen eigenen", async (t) => {
  const { a, b } = await zweiInstanzenUndZweiKunden();
  const vonA = await anrufVon(a, KUNDE_A, { twilioSid: ANBIETERKENNUNG });
  const vonB = await anrufVon(a, KUNDE_B, { twilioSid: ANBIETERKENNUNG });
  const alsA = await starteRouten(t, b, KUNDE_A);
  const alsB = await starteRouten(t, b, KUNDE_B);
  const anfrage = { methode: "GET", pfad: `/api/calls/${ANBIETERKENNUNG}` };
  assert.deepEqual([(await alsA(anfrage)).koerper.id, (await alsB(anfrage)).koerper.id], [vonA, vonB]);
});

for (const { weg, methode, ende, koerper } of KUNDENWEGE) {
  test(`${weg}: Ist der Anruf auf einer anderen Instanz geloescht, bekommt sein Kunde 404, und die Bewachung endet`, async (t) => {
    const { a, b } = await zweiInstanzenUndZweiKunden();
    const callId = await anrufVon(a, KUNDE_A);
    const rufe = await starteRouten(t, a, KUNDE_A);
    await b.eraseTenantData(KUNDE_A);
    const { status } = await rufe({ methode, pfad: `/api/calls/${callId}${ende}`, koerper });
    assert.deepEqual({ status, bewacht: a.anrufHierBewacht(callId) }, { status: 404, bewacht: false });
  });
}
