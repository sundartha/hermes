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
const ANZAHL_KUNDEN = 5;

const mandanten = vorspannMandanten({ kennung: "3395_routen", anzahl: ANZAHL_KUNDEN, angaben: { ownerName: "Erika Beispiel" } });
const KUNDE_ANLEGEN = mandanten.naechster();
const KUNDE_DOPPELT = mandanten.naechster();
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

test("Ein Auftrag mit goal statt objective wird gewählt, und die Antwort sagt, was angekommen ist", GRENZE, async (t) => {
  const antwort = await angenommen(t, KUNDE_ANLEGEN, { goal: "Tisch reservieren", opening_sentence: "Es geht um Folgendes: Tisch reservieren." });
  const { ok, status, deduplicated, context_received: kontext } = antwort;
  assert.deepEqual(
    { ok, status, deduplicated, kontext },
    {
      ok: true,
      status: "dialing",
      deduplicated: false,
      kontext: { active: false, summary: false, key_facts_count: 0, recipient_relationship: false, desired_outcome: false },
    },
  );
  const gespeichert = await anrufeVon(KUNDE_ANLEGEN);
  assert.deepEqual(
    gespeichert.map(({ id, goal, to, direction }) => ({ id, goal, to, direction })),
    [{ id: antwort.callId, goal: "Tisch reservieren", to: PEER, direction: "outbound" }],
  );
});

test("Läuft zu einer Nummer schon ein Anruf, liefert ein zweiter Auftrag mit anderem Ziel denselben Anruf", GRENZE, async (t) => {
  const erst = await angenommen(t, KUNDE_DOPPELT, { objective: "Tisch reservieren", opening_sentence: "Es geht um Folgendes: Tisch reservieren." });
  const zweit = await angenommen(t, KUNDE_DOPPELT, { objective: "anderes Ziel", opening_sentence: "Es geht um Folgendes: anderes Ziel." });
  assert.deepEqual({ deduplicated: zweit.deduplicated, callId: zweit.callId }, { deduplicated: true, callId: erst.callId });
  assert.deepEqual((await anrufeVon(KUNDE_DOPPELT)).map(({ goal }) => goal), ["Tisch reservieren"]);
});

test("Abbrechen eines unbekannten Anrufs antwortet 404", GRENZE, async () => {
  const antwort = await post(KUNDE_ABBRECHEN, "/api/calls/call_gibtsnicht/cancel");
  assert.equal(antwort.status, HTTP_NOT_FOUND);
  assert.deepEqual(await antwort.json(), { error: "not_found" });
});

test("Abbrechen eines schon beendeten Anrufs meldet nur dessen Status", GRENZE, async () => {
  const antwort = await post(KUNDE_ABBRECHEN, "/api/calls/call_fertig/cancel");
  assert.deepEqual(await antwort.json(), { status: "completed" });
});

test("Abbrechen eines laufenden Anrufs beendet ihn", GRENZE, async () => {
  const antwort = await post(KUNDE_ABBRECHEN, "/api/calls/call_aktiv/cancel");
  assert.equal(antwort.status, HTTP_OK);
  assert.deepEqual(await antwort.json(), { status: "cancelled" });
  const beendet = (await anrufeVon(KUNDE_ABBRECHEN)).find(({ id }) => id === "call_aktiv");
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

for (const { fall, body, fehler } of [
  { fall: "mit einer Zahl als Kennung der Frage", body: { event_id: 7, answers: ["a"] }, fehler: "invalid_event_id" },
  { fall: "mit unbekanntem Status", body: { event_id: "c0", answers: ["a"], status: "fertig" }, fehler: "invalid_status" },
])
  test(`Eine Antwort auf eine Rückfrage ${fall} wird mit ${fehler} abgelehnt`, GRENZE, async () => {
    const res = await sendeAn(umgebung.mitKonsultation)(KUNDE_KONSULTATION, "/api/calls/call_k/consult/answer", body);
    assert.equal(res.status, HTTP_BAD_REQUEST);
    assert.equal((await res.json()).error, fehler);
  });

const EIGENE_ANRUFE = Array.from({ length: OVER_LIMIT }, (_, i) => `call_l${i}`).sort();

test("Die Übersicht zeigt höchstens 30 Anrufe und nur eigene", GRENZE, async () => {
  const { calls } = await (await lies(KUNDE_LESEN, "/api/state")).json();
  assert.equal(calls.length, STATE_CALLS_LIMIT);
  assert.deepEqual(calls.filter(({ id }) => !EIGENE_ANRUFE.includes(id)), []);
});

test("Ein eigener Anruf ist einzeln lesbar", GRENZE, async () => {
  const antwort = await lies(KUNDE_LESEN, "/api/calls/call_l1");
  assert.equal(antwort.status, HTTP_OK);
  assert.equal((await antwort.json()).id, "call_l1");
});

for (const { fall, id } of [
  { fall: "unbekannter", id: "call_nein" },
  { fall: "fremder", id: "call_fertig" },
])
  test(`Ein ${fall} Anruf ist beim Lesen nicht zu finden`, GRENZE, async () => {
    const antwort = await lies(KUNDE_LESEN, `/api/calls/${id}`);
    assert.equal(antwort.status, HTTP_NOT_FOUND);
    assert.deepEqual(await antwort.json(), { error: "not_found" });
  });

test("Der Datenexport enthält alle eigenen Anrufe und keinen fremden", GRENZE, async () => {
  const { calls } = await (await lies(KUNDE_LESEN, "/api/tenant-data/export")).json();
  assert.deepEqual(calls.map(({ id }) => id).sort(), EIGENE_ANRUFE);
});
