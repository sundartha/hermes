import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { beinLegtAuf, vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const GRENZE = { timeout: 120_000 };
const PEER = "+4915112345678";
const STATE_CALLS_LIMIT = 30;
const OVER_LIMIT = 33;
const HOECHSTDAUER_S = 7200;
const ANZAHL_KUNDEN = 6;

const mandanten = vorspannMandanten({ kennung: "3395_routen", anzahl: ANZAHL_KUNDEN, angaben: { ownerName: "Erika Beispiel" } });
const KUNDE_EINGABEN = mandanten.naechster();
const KUNDE_SPRACHE = mandanten.naechster();
const KUNDE_ANLEGEN = mandanten.naechster();
const KUNDE_ABBRECHEN = mandanten.naechster();
const KUNDE_KONSULTATION = mandanten.naechster();
const KUNDE_LESEN = mandanten.naechster();

const BASE_ENV = { ...mandanten.env, ALLOWED_COUNTRY_CODES: "+49", PRECALL_BRIEFING_ENABLED: "false" };
const KONSULTATION_ENV = { ...BASE_ENV, CONSULT_ENABLED: "true", ASSISTANT_CONTEXT_ENABLED: "true" };

const beendeterAnruf = () =>
  seedCall({ id: "call_k", tenantId: KUNDE_KONSULTATION.id, status: "completed", endedAt: "2026-12-05T10:00:00.000Z" });

const standardSaat = () =>
  seedState({
    ...mandanten.saat,
    calls: [
      seedCall({ id: "call_aktiv", tenantId: KUNDE_ABBRECHEN.id, status: "active", twilioSid: "CA_3395_aktiv", maxDurationS: HOECHSTDAUER_S }),
      seedCall({ id: "call_fertig", tenantId: KUNDE_ABBRECHEN.id, status: "completed", to: "+4915199999999" }),
      beendeterAnruf(),
      ...Array.from({ length: OVER_LIMIT }, (_, i) =>
        seedCall({ id: `call_l${i}`, tenantId: KUNDE_LESEN.id, status: "completed", to: `+49151100000${String(i).padStart(2, "0")}` }),
      ),
    ],
  });

const konsultationSaat = () => {
  const profiles = { ...mandanten.saat.profiles, [KUNDE_KONSULTATION.id]: { maxCallsPerHour: null, allowConsult: true } };
  return seedState({ ...mandanten.saat, profiles, calls: [beendeterAnruf()] });
};

const umgebung = { server: [] };

before(async () => {
  const starte = async (env, seed) => {
    const srv = await starteHermesAufTestdatenbank({ env, seed });
    umgebung.server.push(srv);
    return srv;
  };
  [umgebung.srv, umgebung.mitKonsultation] = await Promise.all([
    starte(BASE_ENV, standardSaat()),
    starte(KONSULTATION_ENV, konsultationSaat()),
  ]);
}, GRENZE);

after(() => Promise.all(umgebung.server.map((srv) => srv.stop())), GRENZE);

const lies = (kunde, path) => abrufMitFrist(`${umgebung.srv.localUrl}${path}`, { headers: kunde.kopf });

const sendeAn = (srv) => (kunde, path, body) =>
  abrufMitFrist(`${srv.localUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...kunde.kopf },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const post = (...anfrage) => sendeAn(umgebung.srv)(...anfrage);

async function anrufeVon({ id }) {
  const { calls } = await umgebung.srv.leseSpeicher();
  return calls.filter((c) => c.tenantId === id);
}

async function belegtePlaetze({ id }) {
  const { rows } = await umgebung.srv.sql("SELECT 1 FROM leitungsplatz WHERE tenant_id = $1", [id]);
  return rows.length;
}

async function legtAuf(t, kunde, callId) {
  await beinLegtAuf(umgebung.srv, callId);
  await umgebung.srv.warteBis(t, async () => (await belegtePlaetze(kunde)) === 0);
}

async function angenommen(t, kunde, felder) {
  const res = await post(kunde, "/api/calls", { to: PEER, ...felder });
  const body = await res.json();
  assert.equal(res.status, HTTP_OK, JSON.stringify(body));
  if (!body.deduplicated) t.after((haken) => legtAuf(haken, kunde, body.callId), GRENZE);
  return body;
}

test("3395-R1: POST /api/calls lehnt unvollstaendige und falsch formatierte Anfragen mit genauem Text ab", GRENZE, async () => {
  const pflicht = { error: "to_and_objective_required" };
  for (const body of [{ objective: "x" }, { to: PEER }, {}, { to: "", objective: "x" }]) {
    const res = await post(KUNDE_EINGABEN, "/api/calls", body);
    assert.equal(res.status, HTTP_BAD_REQUEST, JSON.stringify(body));
    assert.deepEqual(await res.json(), pflicht, JSON.stringify(body));
  }
  const nullNachVorwahl = await post(KUNDE_EINGABEN, "/api/calls", { to: "+4901511234567", objective: "x", opening_sentence: "Es geht um Folgendes: x." });
  assert.equal(nullNachVorwahl.status, HTTP_BAD_REQUEST);
  assert.deepEqual(await nullNachVorwahl.json(), { error: "invalid_e164", reason: "format" }, "die Formatablehnung trägt die Kennung invalid_e164 und den Grund format statt eines Satzes");
});

test("3395-R2: Sprachwahl - unbekannte Sprache wird mit Kennung abgelehnt, bekannte wird angenommen", GRENZE, async (t) => {
  const unbekannt = await post(KUNDE_SPRACHE, "/api/calls", { to: PEER, objective: "x", language: "x9", opening_sentence: "Es geht um Folgendes: x." });
  assert.equal(unbekannt.status, HTTP_BAD_REQUEST);
  assert.deepEqual(await unbekannt.json(), { error: "invalid_language", code: "invalid_language" }, "die ungültige Sprache trägt nur die Kennung invalid_language");

  await angenommen(t, KUNDE_SPRACHE, { objective: "x", language: "de", opening_sentence: "Es geht um Folgendes: x." });
});

test("3395-R3: Anruf anlegen - goal gilt als objective, Antwort ist vollstaendig, zweiter Aufruf liefert denselben Anruf", GRENZE, async (t) => {
  const erst = await angenommen(t, KUNDE_ANLEGEN, { goal: "Tisch reservieren", opening_sentence: "Es geht um Folgendes: Tisch reservieren." });
  assert.equal(erst.ok, true);
  assert.equal(erst.status, "dialing");
  assert.equal(erst.deduplicated, false);
  assert.deepEqual(erst.context_received, {
    active: false,
    summary: false,
    key_facts_count: 0,
    recipient_relationship: false,
    desired_outcome: false,
  });

  const zweit = await angenommen(t, KUNDE_ANLEGEN, { objective: "anderes Ziel", opening_sentence: "Es geht um Folgendes: anderes Ziel." });
  assert.equal(zweit.deduplicated, true);
  assert.equal(zweit.callId, erst.callId);

  const gespeichert = await anrufeVon(KUNDE_ANLEGEN);
  assert.deepEqual(
    gespeichert.map(({ id, goal, to, direction }) => ({ id, goal, to, direction })),
    [{ id: erst.callId, goal: "Tisch reservieren", to: PEER, direction: "outbound" }],
  );
});

test("3395-R4: Abbrechen - unbekannter Anruf 404, aktiver wird beendet, schon beendeter meldet nur den Status", GRENZE, async () => {
  const unbekannt = await post(KUNDE_ABBRECHEN, "/api/calls/call_gibtsnicht/cancel");
  assert.equal(unbekannt.status, HTTP_NOT_FOUND);
  assert.deepEqual(await unbekannt.json(), { error: "not_found" });

  const fertig = await post(KUNDE_ABBRECHEN, "/api/calls/call_fertig/cancel");
  assert.deepEqual(await fertig.json(), { status: "completed" });

  const aktiv = await post(KUNDE_ABBRECHEN, "/api/calls/call_aktiv/cancel");
  assert.equal(aktiv.status, HTTP_OK);
  assert.deepEqual(await aktiv.json(), { status: "cancelled" });
  const beendet = (await anrufeVon(KUNDE_ABBRECHEN)).find((c) => c.id === "call_aktiv");
  assert.equal(beendet.status, "cancelled");
});

test("3395-R5: Konsultation ohne Freigabe - Antwort 403, Lesen und unbekannter Anruf 404", GRENZE, async () => {
  const verboten = await post(KUNDE_KONSULTATION, "/api/calls/call_k/consult/answer", { event_id: "c0", answers: ["a"] });
  assert.equal(verboten.status, HTTP_FORBIDDEN);
  assert.deepEqual(await verboten.json(), { error: "consult_not_enabled" });
  const gelesen = await lies(KUNDE_KONSULTATION, "/api/calls/call_k/consult");
  assert.equal(gelesen.status, HTTP_NOT_FOUND);
  const unbekannt = await post(KUNDE_KONSULTATION, "/api/calls/call_x/consult/answer", { event_id: "c0" });
  assert.equal(unbekannt.status, HTTP_NOT_FOUND);
});

test("3395-R5: Konsultation mit Freigabe - Event-ID, Status und Antworten werden geprueft", GRENZE, async () => {
  const faelle = [
    [{ event_id: 7, answers: ["a"] }, "invalid_event_id"],
    [{ event_id: "c0", answers: ["a"], status: "fertig" }, "invalid_status"],
    [{ event_id: "c0", answers: [] }, "answers_required"],
    [{ event_id: "c0" }, "answers_required"],
  ];
  for (const [body, fehler] of faelle) {
    const res = await sendeAn(umgebung.mitKonsultation)(KUNDE_KONSULTATION, "/api/calls/call_k/consult/answer", body);
    assert.equal(res.status, HTTP_BAD_REQUEST, JSON.stringify(body));
    assert.equal((await res.json()).error, fehler, JSON.stringify(body));
  }
});

test("3395-R6: Lesewege - Zustand kappt Anrufe, fremder oder unbekannter Anruf ist 404, Export liefert nur eigene Anrufe", GRENZE, async () => {
  const state = await (await lies(KUNDE_LESEN, "/api/state")).json();
  assert.equal(state.calls.length, STATE_CALLS_LIMIT);
  assert.equal(state.agent.model, "claude-haiku-4-5");

  const eins = await lies(KUNDE_LESEN, "/api/calls/call_l1");
  assert.equal(eins.status, HTTP_OK);
  assert.equal((await eins.json()).id, "call_l1");
  for (const id of ["call_nein", "call_fertig"]) {
    const nein = await lies(KUNDE_LESEN, `/api/calls/${id}`);
    assert.equal(nein.status, HTTP_NOT_FOUND, id);
    assert.deepEqual(await nein.json(), { error: "not_found" }, id);
  }

  const export_ = await (await lies(KUNDE_LESEN, "/api/tenant-data/export")).json();
  const eigene = Array.from({ length: OVER_LIMIT }, (_, i) => `call_l${i}`);
  assert.deepEqual(export_.calls.map(({ id }) => id).sort(), eigene.sort());
  const fremdeImZustand = state.calls.filter(({ id }) => !eigene.includes(id));
  assert.deepEqual(fremdeImZustand, [], "der Zustand zeigt nur eigene Anrufe");
});
