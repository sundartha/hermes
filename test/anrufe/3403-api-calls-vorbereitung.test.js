import assert from "node:assert/strict";
import { after, before, it } from "node:test";

import express from "express";

import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannDiAttrappe, vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";
import { schalteNebenkanaeleAb, seedCall, seedState } from "../helpers.js";
import { oeffneFassadeAufPglite, starteHermesAufPglite } from "../pg-helpers.js";
import { calleeVon } from "./el-bein-attrappe.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const HTTP_BAD_GATEWAY = 502;
const HTTP_SERVICE_UNAVAILABLE = 503;
const PEER = "+4915112345678";
const ANDERER_PEER = "+4915198765432";
const AUFTRAG = "Termin vereinbaren";
const ANRUFE_GLEICHZEITIG_JE_KUNDE = 2;

const auftrag = (to, angaben = {}) => ({ to, objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG), ...angaben });

async function post(basis, pfad, { body, kopf = {} } = {}) {
  const antwort = await abrufMitFrist(`${basis}${pfad}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...kopf },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const istJson = antwort.headers.get("content-type")?.startsWith("application/json");
  return { status: antwort.status, koerper: await (istJson ? antwort.json() : antwort.text()) };
}

const mandanten = vorspannMandanten({ kennung: "web_anrufstart", anzahl: 8, angaben: { ownerName: "Kunde" } });
const kundeMitRueckfrage = mandanten.naechster();
const kundeMitBeendetemAnruf = mandanten.naechster();
const kundeMitLaufendemAnruf = mandanten.naechster();
const fremderKunde = mandanten.naechster();
const beendet = seedCall({ id: "call_beendet", tenantId: kundeMitBeendetemAnruf.id, status: "completed", endedAt: "2026-12-01T10:00:00.000Z" });
const laufend = seedCall({ id: "call_laufend", tenantId: kundeMitLaufendemAnruf.id });
let srv;

const mitRueckfrageRecht = ({ id }) => [id, { maxCallsPerHour: null, allowConsult: true }];
const sende = (pfad, { kopf }, body) => post(srv.localUrl, pfad, { body, kopf });
const starte = (kunde, body) => sende("/api/calls", kunde, body);
const gespeichert = async (callId) => (await srv.leseSpeicher()).calls.find(({ id }) => id === callId);

before(async () => {
  srv = await starteHermesAufPglite({
    env: {
      ALLOWED_COUNTRY_CODES: "+49",
      PRECALL_BRIEFING_ENABLED: "false",
      CONSULT_ENABLED: "true",
      ASSISTANT_CONTEXT_ENABLED: "true",
      ...mandanten.env,
    },
    seed: seedState({
      ...mandanten.saat,
      profiles: {
        ...mandanten.saat.profiles,
        ...Object.fromEntries([kundeMitRueckfrage, kundeMitBeendetemAnruf, kundeMitLaufendemAnruf, fremderKunde].map(mitRueckfrageRecht)),
      },
      calls: [beendet, laufend],
    }),
  });
}, GRENZE);

after(async () => {
  await srv?.stop();
}, GRENZE);

it("objective gilt vor goal, ein leeres objective fällt auf goal zurück", GRENZE, async () => {
  const kunde = mandanten.naechster();
  const beide = await starte(kunde, auftrag(PEER, { objective: "Ziel A", goal: "Ziel B" }));
  assert.equal(beide.status, HTTP_OK, JSON.stringify(beide.koerper));
  assert.equal((await gespeichert(beide.koerper.callId)).goal, "Ziel A");
  const leer = await starte(kunde, auftrag(ANDERER_PEER, { objective: "", goal: "Ziel C" }));
  assert.equal(leer.status, HTTP_OK, JSON.stringify(leer.koerper));
  assert.equal((await gespeichert(leer.koerper.callId)).goal, "Ziel C");
});

it("offene Fragen lassen sich abholen, vorläufig bestätigen und endgültig beantworten", GRENZE, async () => {
  const fragen = ["Welcher Tag?", "Welche Uhrzeit?"];
  const angelegt = await starte(kundeMitRueckfrage, auftrag(PEER, { context: { open_questions: fragen } }));
  assert.equal(angelegt.status, HTTP_OK, JSON.stringify(angelegt.koerper));
  const pfad = `/api/calls/${angelegt.koerper.callId}/consult`;

  const abfrage = await abrufMitFrist(`${srv.localUrl}${pfad}`, { headers: kundeMitRueckfrage.kopf });
  const { eventId, questions } = await abfrage.json();
  assert.deepEqual(questions, fragen);

  assert.deepEqual(await sende(`${pfad}/answer`, kundeMitRueckfrage, { event_id: eventId, status: "working" }), {
    status: HTTP_OK,
    koerper: { accepted: true, merged_facts: 0 },
  });
  assert.deepEqual(await sende(`${pfad}/answer`, kundeMitRueckfrage, { event_id: eventId, answers: ["Montag", "10 Uhr"] }), {
    status: HTTP_OK,
    koerper: { accepted: true, merged_facts: 2 },
  });
});

const UNGUELTIGE_ANTWORTEN = [
  ["mit einer Zahl", { answers: [123] }, { error: "list_entry_not_a_string", field: "context.key_facts" }],
  ["als Text statt Liste", { answers: "kein-array" }, { error: "not_a_list", field: "context.key_facts" }],
  ["als leere Liste", { answers: [] }, { error: "answers_required" }],
  ["ohne answers", {}, { error: "answers_required" }],
];
for (const [name, angaben, fehler] of UNGUELTIGE_ANTWORTEN)
  it(`eine Antwort auf eine Rückfrage ${name} wird mit dem Grund abgelehnt`, GRENZE, async () => {
    const antwort = await sende(`/api/calls/${beendet.id}/consult/answer`, kundeMitBeendetemAnruf, { event_id: "c0", ...angaben });
    assert.deepEqual(antwort, { status: HTTP_BAD_REQUEST, koerper: fehler });
  });

it("ein fremder Kunde findet den Anruf weder beim Abfragen noch beim Antworten oder Abbrechen", GRENZE, async () => {
  const nichtGefunden = { status: HTTP_NOT_FOUND, koerper: { error: "not_found" } };
  const pfad = `/api/calls/${laufend.id}`;
  const abfrage = await abrufMitFrist(`${srv.localUrl}${pfad}/consult`, { headers: fremderKunde.kopf });
  assert.deepEqual({ status: abfrage.status, koerper: await abfrage.json() }, nichtGefunden);
  assert.deepEqual(await sende(`${pfad}/consult/answer`, fremderKunde, { event_id: "c0", answers: ["a"] }), nichtGefunden);
  assert.deepEqual(await sende(`${pfad}/cancel`, fremderKunde), nichtGefunden);
  assert.equal((await gespeichert(laufend.id)).status, "active");
});

it("wer keinem Kunden zugeordnet ist, wird beim Antworten abgewiesen und erfährt nicht, ob es den Anruf gibt", GRENZE, async () => {
  const ohneKunde = { kopf: { "x-internal-identity": "unbekannt" } };
  for (const callId of [laufend.id, "call_gibt_es_nicht"])
    assert.deepEqual(
      await sende(`/api/calls/${callId}/consult/answer`, ohneKunde, { event_id: "c0", answers: ["a"] }),
      { status: HTTP_FORBIDDEN, koerper: { error: "no_tenant_linked" } },
      callId,
    );
});

for (const [name, identitaet] of [
  ["der Betreiber", {}],
  ["ein angemeldeter Nutzer", { "x-internal-identity": "alice" }],
])
  it(`${name} startet denselben Auftrag zweimal: es bleibt bei einem Anruf, und Abbrechen legt sofort auf`, GRENZE, async () => {
    const { id, kopf } = mandanten.naechster();
    const kunde = { kopf: { ...kopf, ...identitaet } };
    const erster = await starte(kunde, auftrag(PEER));
    assert.equal(erster.status, HTTP_OK, JSON.stringify(erster.koerper));
    assert.equal(erster.koerper.deduplicated, false);
    const { callId } = erster.koerper;

    const zweiter = await starte(kunde, auftrag(PEER));
    assert.equal(zweiter.status, HTTP_OK, JSON.stringify(zweiter.koerper));
    assert.equal(zweiter.koerper.deduplicated, true);
    assert.equal(zweiter.koerper.callId, callId);
    const anrufe = (await srv.leseSpeicher()).calls.filter(({ tenantId }) => tenantId === id);
    assert.equal(anrufe.length, 1);

    assert.deepEqual(await sende(`/api/calls/${callId}/cancel`, kunde), { status: HTTP_OK, koerper: { status: "cancelled" } });
    assert.equal((await gespeichert(callId)).status, "cancelled");
    assert.ok(srv.vorspannAttrappe.pfade.includes(`/v2/calls/${calleeVon(callId)}/actions/hangup`), "mit der Antwort ist das Auflegen beim Anbieter angefordert");
  });

it("lässt sich ein Anruf nicht anlegen, sagt die Antwort das, und kein Leitungsplatz bleibt belegt", GRENZE, async () => {
  const kunde = mandanten.naechster();
  await srv.sql("CREATE FUNCTION anlegen_scheitert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'anlage-kaputt'; END $$");
  await srv.sql(
    `CREATE TRIGGER anlegen_scheitert BEFORE INSERT ON call FOR EACH ROW WHEN (NEW.tenant_id = '${kunde.id}') EXECUTE FUNCTION anlegen_scheitert()`,
  );
  for (let versuch = 0; versuch < ANRUFE_GLEICHZEITIG_JE_KUNDE; versuch += 1)
    assert.deepEqual(await starte(kunde, auftrag(PEER)), { status: HTTP_SERVICE_UNAVAILABLE, koerper: { error: "call_not_created" } });
  const { rows } = await srv.sql("SELECT call_id FROM leitungsplatz WHERE tenant_id = $1", [kunde.id]);
  assert.deepEqual(rows, []);

  await srv.sql("DROP TRIGGER anlegen_scheitert ON call");
  const danach = await starte(kunde, auftrag(PEER));
  assert.equal(danach.status, HTTP_OK, JSON.stringify(danach.koerper));
});

const TENANT = "T";

schalteNebenkanaeleAb();
const { speicher, db } = await oeffneFassadeAufPglite();
await db.query("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [TENANT]);
const { makeCallRoutes } = await import("../../src/anrufe/routen/api-calls.ts");

let zielZaehler = 0;
const naechstesZiel = () => `+4915${String((zielZaehler += 1)).padStart(7, "0")}`;

const konfiguration = () =>
  withConfigNamespaces({
    outboundFrozen: false,
    assistantContextEnabled: false,
    paymentEnabled: false,
    multiTenant: false,
    ownerSelfCallEnabled: false,
    ownerSelfCallTenantIds: [],
    telnyxElevenLabs: {},
    telnyxAssistant: { enabled: false },
    voiceEngine: "budget",
    publicUrl: "http://127.0.0.1:1",
    telnyxCallControlAppId: "cc_app_3403",
    elevenLabsInbound: {
      scope: "allowlist",
      tenantIds: [TENANT],
      sipUser: "sip-user-3403",
      sipPassword: "p".repeat(40),
      initWebhookToken: "t".repeat(40),
    },
  });

const freieFahrt = (kunde) => ({
  name: "freie-fahrt",
  run: (ctx) => {
    Object.assign(ctx, {
      tenantId: TENANT,
      context: {},
      outboundProvider: "telnyx",
      fromNumber: "+491700000000",
      requestedBy: "test",
      ...(kunde && { kunde }),
    });
    return null;
  },
});

async function mitRoute(t, { store = speicher, gates = [freieFahrt()], ...abhaengigkeiten }, run) {
  t.mock.method(console, "error", () => {});
  await db.query("DELETE FROM leitungsplatz WHERE tenant_id = $1", [TENANT]);
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...vorspannDiAttrappe(),
      store,
      leitungsplaetze: speicher.makeLeitungsplaetze(),
      config: konfiguration(),
      audit: () => {},
      outboundGates: gates,
      callQuotaDenial: async () => null,
      voiceControl: () => ({}),
      terminateAndBillCall: async () => {},
      hangUpAction: () => null,
      billThunk: () => () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {} },
      tenant: { requestTenant: () => TENANT, requireTenant: () => TENANT, tenantOwnsCall: () => true },
      consultDelivery: { waitForEvent: async () => ({}) },
      internalIdentity: () => null,
      OWNER_ID: "owner",
      ...abhaengigkeiten,
    }),
  );
  const server = await new Promise((bereit) => {
    const lauscher = app.listen(0, "127.0.0.1", () => bereit(lauscher));
  });
  const basis = `http://127.0.0.1:${server.address().port}`;
  try {
    return await run({
      anlegen: () => post(basis, "/api/calls", { body: auftrag(naechstesZiel()) }),
      abbrechen: (callId) => post(basis, `/api/calls/${callId}/cancel`),
    });
  } finally {
    await new Promise((geschlossen) => server.close(geschlossen));
  }
}

it("ist das Profil des Kunden nach dem Anlegen nicht lesbar, kommt eine 500 statt gar keiner Antwort", GRENZE, async (t) => {
  const kunde = {
    privateNumber: null,
    get profile() {
      throw new Error("profil-kaputt");
    },
  };
  const antwort = await mitRoute(t, { gates: [freieFahrt(kunde)] }, ({ anlegen }) => anlegen());
  assert.equal(antwort.status, HTTP_SERVER_ERROR);
});

const mitStatus = (providerStatus) => Object.assign(new Error("abgelehnt"), { providerStatus });
const abgelehnt = (providerStatus) => ({ status: HTTP_BAD_GATEWAY, koerper: { error: "provider_rejected", providerStatus } });
const nichtGestartet = { status: HTTP_SERVER_ERROR, koerper: { error: "call_start_failed" } };
const STARTFEHLER = [
  ["einer Zahl als Anbieter-Status", mitStatus(401), abgelehnt(401)],
  ["einem Text als Anbieter-Status", mitStatus("429"), abgelehnt(429)],
  ["Null als Anbieter-Status", mitStatus(0), nichtGestartet],
  ["einem Wahrheitswert als Anbieter-Status", mitStatus(true), nichtGestartet],
  ["einem Fehler ohne Anbieter-Status", new Error("abgelehnt"), nichtGestartet],
  ["einem geworfenen Text", "nur-text", nichtGestartet],
  ["einem geworfenen null", null, nichtGestartet],
];
for (const [name, fehler, erwartet] of STARTFEHLER)
  it(`scheitert der Start mit ${name}, antwortet Hermes mit ${erwartet.status} ${erwartet.koerper.error}`, GRENZE, async (t) => {
    const store = {
      ...speicher,
      numberRecordByE164: async () => ({ providerAgentPhoneNumberId: "phnum_3403" }),
      recordCostProfile: async () => {
        throw fehler;
      },
    };
    assert.deepEqual(await mitRoute(t, { store }, ({ anlegen }) => anlegen()), erwartet);
  });

it("lässt sich eine Ablehnung nicht protokollieren, bekommt der Kunde sie trotzdem mit Grund", GRENZE, async (t) => {
  const sperre = {
    name: "sperre",
    run: () => ({ status: HTTP_FORBIDDEN, body: { error: "gesperrt" }, audit: { event: "anruf_abgelehnt", grund: "test_grund", detail: "d" } }),
  };
  const audit = () => {
    throw new Error("audit-kaputt");
  };
  assert.deepEqual(await mitRoute(t, { gates: [sperre], audit }, ({ anlegen }) => anlegen()), {
    status: HTTP_FORBIDDEN,
    koerper: { error: "gesperrt", reason: "test_grund" },
  });
});

it("scheitert beim Abbrechen das Auflegen, gilt der Anruf trotzdem als abgebrochen", GRENZE, async (t) => {
  const aktiv = { id: "call_3403_b6", tenantId: TENANT, status: "active", direction: "outbound", twilioSid: "CA_3403_b6" };
  const antwort = await mitRoute(
    t,
    {
      store: { ...speicher, leseCall: async () => aktiv, beendeAnrufEinmal: async () => aktiv },
      hangUpAction: () => async () => {},
      terminateAndBillCall: async ({ persistEnd, onHangUpError }) => {
        await persistEnd();
        onHangUpError(new Error("auflegen-kaputt"));
      },
    },
    ({ abbrechen }) => abbrechen(aktiv.id),
  );
  assert.deepEqual(antwort, { status: HTTP_OK, koerper: { status: "cancelled" } });
});

const NACH_FREMDEM_ENDE = [
  ["ist der Anruf danach gelöscht, antwortet Hermes mit 404", async () => null, HTTP_NOT_FOUND],
  [
    "ist das gespeicherte Ende nicht lesbar, antwortet Hermes mit 500 statt einen Status zu raten",
    async () => {
      throw new Error("lesen-kaputt");
    },
    HTTP_SERVER_ERROR,
  ],
];
for (const [name, leseNachEnde, erwartet] of NACH_FREMDEM_ENDE)
  it(`kommt dem Abbrechen ein anderes Ende zuvor und ${name}`, GRENZE, async (t) => {
    const aktiv = { id: "call_9901", tenantId: TENANT, status: "active", direction: "outbound", twilioSid: "CA_9901" };
    let lese = async () => aktiv;
    const store = {
      ...speicher,
      leseCall: () => lese(),
      beendeAnrufEinmal: async () => {
        lese = leseNachEnde;
        return null;
      },
    };
    const terminateAndBillCall = async ({ persistEnd }) => {
      await persistEnd();
    };
    const antwort = await mitRoute(t, { store, terminateAndBillCall }, ({ abbrechen }) => abbrechen(aktiv.id));
    assert.equal(antwort.status, erwartet, JSON.stringify(antwort.koerper));
  });
