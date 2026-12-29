import assert from "node:assert/strict";
import { test } from "node:test";

import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { starteGelingendesZusammenfassungsModell } from "../helpers/zusammenfassungs-modell.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { EIGENE_NUMMER, NEUER_WEG, starteHermes } from "./elevenlabs-waehlt-hermes.js";
import { werkzeug } from "./gespraech-nach-auflegen.js";
import { ENDE_SQL } from "./leitung-nachfrage-attrappe.js";
import { BESETZT, leitungsmeldung, NACH_GESPRAECH_AUFGELEGT, stelleMeldungZu } from "./telnyx-leitung-melden.js";
import { WEBHOOK_ZUSTELLUNG_SECRET } from "./zwei-instanzen-postgres.js";

const ZEITGRENZE = { timeout: 120_000 };
const ZIEL = "+4915112997477";
const DOPPELSCHUTZ_VORBEI_MS = 181_000;
const NACH_KLINGELZEIT_ABGEBROCHEN = { hangup_cause: "originator_cancel", hangup_source: "caller", sip_hangup_cause: "487" };
const ZUSAMMENFASSUNG = "Termin am Donnerstag um 10 Uhr vereinbart.";
const GESPRAECH_FERTIG = {
  status: "done",
  transcript: [
    { role: "agent", message: "Hallo, hier ist Hermes, der KI-Assistent von Jonas Beispiel." },
    { role: "user", message: "Donnerstag um zehn passt." },
  ],
  metadata: { call_duration_secs: 10, error: null },
};
const ALLE_PLAETZE_BELEGEN_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  SELECT 'voll_' || nr, 'elevenlabs', 't_voll_' || nr, 'infinity' FROM generate_series(1, 4) AS nr`;
const auftragErteiltSql = ({ kostenprofil, leitung }) => [
  `CREATE FUNCTION anruf_vorbelegt() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN
     NEW.cost_profile := '${kostenprofil}';
     NEW.call_control_id := ${leitung};
     NEW.max_duration_s := 600;
     RETURN NEW; END $f$`,
  "CREATE TRIGGER anruf_vorbelegt BEFORE INSERT ON call FOR EACH ROW EXECUTE FUNCTION anruf_vorbelegt()",
  `CREATE FUNCTION auftrag_erteilt() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $f$ BEGIN
     INSERT INTO anrufstart_marker (call_id, tenant_id, versucht_at, leitung) VALUES (NEW.id, NEW.tenant_id, clock_timestamp() - interval '30 minutes', ${leitung});
     RETURN NULL; END $f$`,
  "CREATE TRIGGER auftrag_erteilt AFTER INSERT ON call FOR EACH ROW EXECUTE FUNCTION auftrag_erteilt()",
];
const LEITUNG_GEMELDET = "'leitung_1'";
const KEINE_LEITUNG = "NULL";
const ABGLEICH_FERTIG_SQL = `SELECT c.status <> 'active' OR EXISTS (SELECT FROM anruf_frist f WHERE f.call_id = c.id AND f.art = 'hoechstdauer') AS fertig
  FROM call c WHERE c.id = $1`;

const angenommen = (kennung) => ({ status: 200, koerper: { success: true, message: "Success", conversation_id: kennung, sip_call_id: "sip_1" } });
const spaeter = (iso, ms) => new Date(Date.parse(iso) + ms).toISOString();

const meldungZu = ({ signer }, angaben) => leitungsmeldung(signer, { leitung: "leitung_1", von: EIGENE_NUMMER, an: ZIEL, ...angaben });
const melde = (hermes, angaben) => stelleMeldungZu(hermes.srv, meldungZu(hermes, angaben));

async function anrufeAnsZiel(srv) {
  const { calls } = await srv.leseSpeicher();
  return calls.filter(({ to }) => to === ZIEL).toSorted((a, b) => a.startedAt.localeCompare(b.startedAt));
}

async function abgleichFertig(srv, callId) {
  const { rows } = await srv.sql(ABGLEICH_FERTIG_SQL, [callId]);
  return rows[0].fertig;
}

async function starteAnrufAnsZiel(srv) {
  const { status, koerper } = await starteAnruf(srv, ZIEL);
  assert.equal(status, 200, JSON.stringify(koerper));
  return koerper.callId;
}

async function standVon(srv, callId) {
  const [zeile] = (await srv.sql(ENDE_SQL, [callId])).rows;
  const iso = (zeitpunkt) => zeitpunkt && new Date(zeitpunkt).toISOString();
  return { status: zeile.status, grund: zeile.failure_reason, abgehobenUm: iso(zeile.answered_at), beendetUm: iso(zeile.ended_at), minuten: zeile.minuten, buchungen: zeile.buchungen };
}

async function zweiAuftraegeNacheinander(t, antwortAufDenZweiten) {
  const antworten = [angenommen("conv_aelter"), antwortAufDenZweiten];
  const hermes = await starteHermes(t, { env: NEUER_WEG, startantwort: async () => antworten.shift() });
  const { srv } = hermes;
  await uhrAnhalten(srv);
  await starteAnruf(srv, ZIEL);
  await uhrVorstellen(srv, DOPPELSCHUTZ_VORBEI_MS);
  await starteAnruf(srv, ZIEL);
  await uhrVorstellen(srv, 2_000);
  const anrufe = await anrufeAnsZiel(srv);
  assert.equal(anrufe.length, 2, "Vorbedingung: Es gibt zwei Anrufe mit denselben Nummern");
  const [aelterer, neuerer] = anrufe;
  const kundeSieht = async ({ id }) => (await werkzeug(srv, "get_call_status", { call_id: id })).status;
  const staende = async () => ({ aelterer: await kundeSieht(aelterer), neuerer: await kundeSieht(neuerer) });
  return { hermes, aelterer, neuerer, staende };
}

test("Trifft das Auflegen nach einem Gespräch vor dem Abheben ein, bekommt Telnyx 503, und nach Abheben und Wiederholung stehen dieselben Zeiten und Minuten da wie in der normalen Reihenfolge", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: { ...NEUER_WEG, WEBHOOK_ZUSTELLUNG_SECRET } });
  const { srv } = hermes;
  await uhrAnhalten(srv);
  const callId = await starteAnrufAnsZiel(srv);
  const [{ startedAt }] = await anrufeAnsZiel(srv);
  const abgehobenUm = spaeter(startedAt, 5_000);
  const beendetUm = spaeter(startedAt, 125_000);
  await uhrVorstellen(srv, 130_000);
  const aufgelegt = meldungZu(hermes, { typ: "call.hangup", um: beendetUm, ursache: NACH_GESPRAECH_AUFGELEGT });

  assert.equal(await stelleMeldungZu(srv, aufgelegt), 503, "Auflegen vor dem Abheben");
  assert.equal((await standVon(srv, callId)).status, "active", "solange das Abheben fehlt");
  assert.equal(await melde(hermes, { typ: "call.answered", um: abgehobenUm }), 200, "Abheben");
  assert.equal(await stelleMeldungZu(srv, aufgelegt), 200, "Wiederholung des Auflegens");

  assert.deepEqual(await standVon(srv, callId), { status: "completed", grund: null, abgehobenUm, beendetUm, minuten: 2, buchungen: 1 });
});

test("Hebt niemand ab, bis ElevenLabs das Klingeln abbricht, nennt der Anruf „keine Antwort“ als Grund, ohne gebuchte Minuten", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: NEUER_WEG });
  const callId = await starteAnrufAnsZiel(hermes.srv);
  assert.equal(await melde(hermes, { typ: "call.initiated" }), 200);

  assert.equal(await melde(hermes, { typ: "call.hangup", ursache: NACH_KLINGELZEIT_ABGEBROCHEN }), 200);

  const { status, grund, minuten } = await standVon(hermes.srv, callId);
  assert.deepEqual({ status, grund, minuten }, { status: "failed", grund: "no-answer", minuten: 0 });
});

test("Erfährt Hermes erst nach Ablauf der Wartezeit auf das Ergebnis vom Auflegen und danach von ElevenLabs die Gesprächskennung, liefert get_call_result trotzdem das Ergebnis", ZEITGRENZE, async (t) => {
  const modell = await starteGelingendesZusammenfassungsModell(ZUSAMMENFASSUNG);
  t.after(() => modell.close());
  const tor = Promise.withResolvers();
  t.after(() => tor.resolve());
  const hermes = await starteHermes(t, {
    env: { ...NEUER_WEG, ANTHROPIC_BASE_URL: modell.url, ERGEBNIS_WARTEZEIT_MS: "10000" },
    startantwort: () => tor.promise,
    fertigeGespraeche: { conv_1: GESPRAECH_FERTIG },
  });
  const { srv, anbieter } = hermes;
  await uhrAnhalten(srv);
  await srv.hintergrund.anhalten();
  const start = starteAnruf(srv, ZIEL);
  await srv.warteBis(t, () => anbieter.elevenLabsAuftraege().length === 1, [anbieter.ereignisse]);
  const [{ id, startedAt }] = await anrufeAnsZiel(srv);
  await uhrVorstellen(srv, 15_000);
  assert.equal(await melde(hermes, { typ: "call.answered", um: spaeter(startedAt, 2_000) }), 200);
  assert.equal(await melde(hermes, { typ: "call.hangup", um: spaeter(startedAt, 3_000), ursache: NACH_GESPRAECH_AUFGELEGT }), 200);
  assert.equal((await standVon(srv, id)).status, "completed", "vor der Antwort von ElevenLabs");

  await srv.hintergrund.starte("fristen");

  tor.resolve();
  await start;
  await srv.hintergrund.starte("fristen");

  assert.equal((await werkzeug(srv, "get_call_result", { call_id: id })).result_summary, ZUSAMMENFASSUNG);
  const { status, minuten, buchungen } = await standVon(srv, id);
  assert.deepEqual({ status, minuten, buchungen }, { status: "completed", minuten: 1, buchungen: 1 });
});

for (const { fall, antwort, erwartet } of [
  { fall: "lehnt ElevenLabs den zweiten von zwei Anrufen mit denselben Nummern ab, gehört die nächste Leitung zum ersten", antwort: { status: 422, koerper: { detail: "invalid" } }, erwartet: { aelterer: "in_progress", neuerer: "failed" } },
  { fall: "ist beim zweiten von zwei Anrufen mit denselben Nummern unklar, ob ElevenLabs wählt (504), gehört die nächste Leitung zum zweiten", antwort: { status: 504, koerper: { detail: "Gateway Timeout" } }, erwartet: { aelterer: "dialing", neuerer: "failed" } },
])
  test(`Zuordnung nach gescheitertem Auftrag: ${fall}`, ZEITGRENZE, async (t) => {
    const { hermes, neuerer, staende } = await zweiAuftraegeNacheinander(t, antwort);
    assert.deepEqual(await staende(), { aelterer: "dialing", neuerer: "failed" }, "vor der ersten Meldung von Telnyx");

    assert.equal(await melde(hermes, { typ: "call.answered", um: spaeter(neuerer.startedAt, 1_000) }), 200);

    assert.deepEqual(await staende(), erwartet);
  });

test("Kommt das Auflegen eines früheren Anrufs verspätet, endet dieser und nicht der inzwischen gestartete Anruf mit denselben Nummern", ZEITGRENZE, async (t) => {
  const { hermes, aelterer, neuerer, staende } = await zweiAuftraegeNacheinander(t, angenommen("conv_neuer"));

  assert.equal(await melde(hermes, { typ: "call.hangup", leitung: "leitung_1", um: spaeter(aelterer.startedAt, 5_000), ursache: BESETZT }), 200);
  assert.deepEqual(await staende(), { aelterer: "failed", neuerer: "dialing" }, "nach dem verspäteten Auflegen");
  assert.equal(await melde(hermes, { typ: "call.answered", leitung: "leitung_2", um: spaeter(neuerer.startedAt, 1_000) }), 200);

  assert.deepEqual(await staende(), { aelterer: "failed", neuerer: "in_progress" }, "nachdem der zweite Angerufene abgehoben hat");
});

test("Geht die Uhr von Telnyx eine Sekunde nach, findet eine Meldung ihren gerade gestarteten Anruf trotzdem", ZEITGRENZE, async (t) => {
  const hermes = await starteHermes(t, { env: NEUER_WEG });
  await uhrAnhalten(hermes.srv);
  const callId = await starteAnrufAnsZiel(hermes.srv);
  const [{ startedAt }] = await anrufeAnsZiel(hermes.srv);

  assert.equal(await melde(hermes, { typ: "call.answered", um: spaeter(startedAt, -1_000) }), 200);

  assert.equal((await werkzeug(hermes.srv, "get_call_status", { call_id: callId })).status, "in_progress");
});

async function stelleErteiltenAuftragErneutZu(t, vorbelegung) {
  const hermes = await starteHermes(t, { env: { ...NEUER_WEG, FRISTEN_TAKT_MS: "50" } });
  const { srv, anbieter } = hermes;
  for (const anweisung of auftragErteiltSql(vorbelegung)) await srv.sql(anweisung);
  await srv.sql(ALLE_PLAETZE_BELEGEN_SQL);
  const callId = await starteAnrufAnsZiel(srv);
  await srv.warteBis(t, () => abgleichFertig(srv, callId), [anbieter.ereignisse]);
  await srv.hintergrund.abwarten();
  return { hermes, callId };
}

test("Findet Hermes zu einem erneut zugestellten Auftrag kein Gespräch bei ElevenLabs, läuft der Anruf weiter, wenn Telnyx seine Leitung schon gemeldet hat", ZEITGRENZE, async (t) => {
  const { hermes, callId } = await stelleErteiltenAuftragErneutZu(t, { kostenprofil: "telnyx_outbound_el_waehlt", leitung: LEITUNG_GEMELDET });
  const { srv, anbieter } = hermes;

  const { status, grund } = await standVon(srv, callId);
  assert.deepEqual({ status, grund }, { status: "active", grund: null }, "nach dem Abgleich mit ElevenLabs");
  assert.equal(await melde(hermes, { typ: "call.answered" }), 200);
  assert.equal((await werkzeug(srv, "get_call_status", { call_id: callId })).status, "in_progress");
  assert.equal(anbieter.elevenLabsAuftraege().length, 0, "weitere Aufträge an ElevenLabs");
});

for (const { fall, vorbelegung } of [
  { fall: "wenn ElevenLabs selbst wählt und Telnyx keine Leitung gemeldet hat", vorbelegung: { kostenprofil: "telnyx_outbound_el_waehlt", leitung: KEINE_LEITUNG } },
  { fall: "wenn Hermes über Telnyx wählt, auch mit gemeldeter Leitung", vorbelegung: { kostenprofil: "telnyx_outbound_el_convai", leitung: LEITUNG_GEMELDET } },
])
  test(`Findet Hermes zu einem erneut zugestellten Auftrag kein Gespräch bei ElevenLabs, endet der Anruf als unklar gestartet, ohne Minuten und ohne zweiten Auftrag, ${fall}`, ZEITGRENZE, async (t) => {
    const { hermes, callId } = await stelleErteiltenAuftragErneutZu(t, vorbelegung);

    const { status, grund, minuten } = await standVon(hermes.srv, callId);
    assert.deepEqual({ status, grund, minuten }, { status: "failed", grund: "result-unknown:start-unclear", minuten: 0 });
    assert.equal(hermes.anbieter.elevenLabsAuftraege().length, 0, "weitere Aufträge an ElevenLabs");
  });
