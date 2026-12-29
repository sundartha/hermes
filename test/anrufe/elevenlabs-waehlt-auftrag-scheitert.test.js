import assert from "node:assert/strict";
import { test } from "node:test";

import { ELEVENLABS_MELDUNGEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { mandantenTokenFuer } from "../gemeinsam/mandanten-token.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { seedCall } from "../helpers.js";
import { isoVor } from "../_iel-inbound-harness.js";
import { BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";
import { starteAnruf } from "./el-bein-attrappe.js";
import { ENDET_BESETZT, kundeSieht, LAEUFT, sendeMeldung, signaturkopf, startGescheitert } from "./elevenlabs-meldung-senden.js";
import { NEUER_WEG, starteHermes, WERKZEUG_GEHEIMNIS } from "./elevenlabs-waehlt-hermes.js";

const ZEITGRENZE = { timeout: 120_000 };
const ZIEL = "+4915112997433";
const VERGLEICHSANRUF = "call_vergleich_9974";
const VERGLEICHSGESPRAECH = "conv_vergleich_9974";
const MELDUNG_ZU_CONV_1 = JSON.stringify(startGescheitert("1"));

const ALLE_PLAETZE_BELEGEN_SQL = `INSERT INTO leitungsplatz (call_id, anbieter, tenant_id, ablauf_um)
  SELECT 'voll_' || nr, 'elevenlabs', 't_voll_' || nr, 'infinity' FROM generate_series(1, 4) AS nr`;
const PLAETZE_FREIGEBEN_SQL = "DELETE FROM leitungsplatz WHERE call_id LIKE 'voll_%'";
const AUFTRAG_SCHON_ERTEILT_SQL = [
  `CREATE FUNCTION weg_schon_gewaehlt() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN
     NEW.cost_profile := 'telnyx_outbound_el_waehlt';
     RETURN NEW; END $f$`,
  "CREATE TRIGGER weg_schon_gewaehlt BEFORE INSERT ON call FOR EACH ROW EXECUTE FUNCTION weg_schon_gewaehlt()",
  `CREATE FUNCTION start_schon_versucht() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $f$ BEGIN
     INSERT INTO anrufstart_marker (call_id, tenant_id, versucht_at) VALUES (NEW.id, NEW.tenant_id, clock_timestamp());
     RETURN NULL; END $f$`,
  "CREATE TRIGGER start_schon_versucht AFTER INSERT ON call FOR EACH ROW EXECUTE FUNCTION start_schon_versucht()",
];

const anrufAnsZiel = async (srv) => (await srv.leseSpeicher()).calls.find((call) => call.to === ZIEL);

const endeDesAnrufs = async (srv) => {
  const { status, failureReason } = await anrufAnsZiel(srv);
  return { status, grund: failureReason };
};

const ersterAuftragDa = (t, { srv, anbieter }) => srv.warteBis(t, () => anbieter.elevenLabsAuftraege().length === 1, [anbieter.ereignisse]);

function ersteAntwortZurueckhalten(t) {
  const tor = Promise.withResolvers();
  t.after(() => tor.resolve());
  const antworten = [tor.promise];
  return { startantwort: async () => antworten.shift(), freigeben: () => tor.resolve() };
}

const NICHT_GESTARTET = [
  {
    fall: "Lehnt ElevenLabs den Auftrag mit 422 ab",
    antwort: { status: 422, koerper: { detail: [{ loc: ["body", "to_number"], msg: "invalid", type: "value_error" }] } },
    status: 502,
    fehler: "provider_rejected",
    grund: "not-placed:start-422",
  },
  {
    fall: "Lehnt ElevenLabs den Auftrag mit 200 und success false ab, obwohl es eine Gesprächskennung nennt",
    antwort: { status: 200, koerper: { success: false, message: "Call rejected", conversation_id: "conv_abgelehnt", sip_call_id: null } },
    status: 502,
    fehler: "provider_rejected",
    grund: "not-placed:start-rejected",
  },
  {
    fall: "Antwortet ElevenLabs auf den Auftrag mit 408",
    antwort: { status: 408, koerper: { detail: "Request Timeout" } },
    status: 502,
    fehler: "provider_rejected",
    grund: "result-unknown:start-408",
  },
  {
    fall: "Bestätigt ElevenLabs den Auftrag mit 200, nennt aber keine Gesprächskennung",
    antwort: { status: 200, koerper: { success: true, message: "Success", conversation_id: null, sip_call_id: null } },
    status: 500,
    fehler: "call_start_failed",
    grund: "result-unknown:start-no-status",
  },
];

for (const { fall, antwort, status, fehler, grund } of NICHT_GESTARTET)
  test(`${fall}, bekommt der Kunde ${status} ${fehler}, und der Anruf endet mit ${grund} ohne zweiten Auftrag`, ZEITGRENZE, async (t) => {
    const { srv, anbieter } = await starteHermes(t, { env: NEUER_WEG, startantwort: async () => antwort });

    const gemeldet = await starteAnruf(srv, ZIEL);

    assert.deepEqual({ status: gemeldet.status, fehler: gemeldet.koerper.error }, { status, fehler });
    assert.deepEqual(await endeDesAnrufs(srv), { status: "failed", grund });
    assert.equal(anbieter.elevenLabsAuftraege().length, 1, "Aufträge an ElevenLabs");
    assert.equal(anbieter.telnyxWahlen().length, 0, "Wahlen bei Telnyx");
  });

test("Antwortet ElevenLabs 20 Sekunden lang nicht auf den Auftrag, endet der Anruf als unklar, und es folgt kein zweiter Auftrag", ZEITGRENZE, async (t) => {
  const { startantwort } = ersteAntwortZurueckhalten(t);
  const { srv, anbieter } = await starteHermes(t, { env: NEUER_WEG, startantwort });
  await uhrAnhalten(srv);
  const anruf = starteAnruf(srv, ZIEL);
  await ersterAuftragDa(t, { srv, anbieter });

  await uhrVorstellen(srv, 19_000);
  assert.equal((await anrufAnsZiel(srv)).status, "active", "nach 19 Sekunden wartet Hermes noch");
  await uhrVorstellen(srv, 1_000);

  assert.equal((await anruf).status, 500);
  assert.deepEqual(await endeDesAnrufs(srv), { status: "failed", grund: "result-unknown:start-no-status" });
  await uhrVorstellen(srv, 60_000);
  await srv.hintergrund.abwarten();
  assert.equal(anbieter.elevenLabsAuftraege().length, 1, "Aufträge an ElevenLabs");
  assert.equal(anbieter.telnyxWahlen().length, 0, "Wahlen bei Telnyx");
});

test("Meldet ElevenLabs „besetzt“, bevor es auf den Auftrag antwortet, endet der Anruf mit diesem Grund, sobald Hermes die Gesprächskennung kennt", ZEITGRENZE, async (t) => {
  const { startantwort, freigeben } = ersteAntwortZurueckhalten(t);
  const { srv, anbieter } = await starteHermes(t, { env: { ...NEUER_WEG, ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS }, startantwort });
  const anruf = starteAnruf(srv, ZIEL);
  await ersterAuftragDa(t, { srv, anbieter });
  const { id } = await anrufAnsZiel(srv);

  assert.equal((await sendeMeldung(srv, MELDUNG_ZU_CONV_1, signaturkopf(MELDUNG_ZU_CONV_1))).status, 200);
  assert.deepEqual(await kundeSieht(srv, id), LAEUFT, "vor der Antwort auf den Auftrag");
  freigeben();
  await anruf;
  await srv.hintergrund.abwarten();

  assert.deepEqual(await kundeSieht(srv, id), ENDET_BESETZT);
});

test("Kommt dieselbe Anfrage noch einmal, während ElevenLabs den ersten Auftrag bearbeitet, nennt Hermes den laufenden Anruf und erteilt keinen zweiten Auftrag", ZEITGRENZE, async (t) => {
  const { startantwort, freigeben } = ersteAntwortZurueckhalten(t);
  const { srv, anbieter } = await starteHermes(t, { env: NEUER_WEG, startantwort });
  const erste = starteAnruf(srv, ZIEL);
  await ersterAuftragDa(t, { srv, anbieter });

  const zweite = await starteAnruf(srv, ZIEL);
  freigeben();

  const { callId } = (await erste).koerper;
  assert.deepEqual({ status: zweite.status, callId: zweite.koerper.callId, doppelt: zweite.koerper.deduplicated }, { status: 200, callId, doppelt: true });
  assert.equal(anbieter.elevenLabsAuftraege().length, 1, "Aufträge an ElevenLabs");
});

test("Wartet der Anruf auf eine freie Leitung, bekommt ElevenLabs den Auftrag erst, wenn sie frei ist, und genau einmal", ZEITGRENZE, async (t) => {
  const { srv, anbieter } = await starteHermes(t, { env: NEUER_WEG });
  await srv.sql(ALLE_PLAETZE_BELEGEN_SQL);
  assert.equal((await starteAnruf(srv, ZIEL)).status, 200);
  assert.equal(anbieter.elevenLabsAuftraege().length, 0, "Aufträge, solange alle Leitungen belegt sind");

  await srv.sql(PLAETZE_FREIGEBEN_SQL);
  await srv.warteBis(t, async () => (await anrufAnsZiel(srv)).elevenlabsConversationId === "conv_1", [anbieter.ereignisse]);
  await srv.hintergrund.abwarten();

  assert.equal(anbieter.elevenLabsAuftraege().length, 1, "Aufträge an ElevenLabs");
  assert.equal(anbieter.telnyxWahlen().length, 0, "Wahlen bei Telnyx");
});

test("Wird ein schon erteilter Auftrag aus der Warteschlange erneut zugestellt, übernimmt Hermes das Gespräch von ElevenLabs, ohne noch einmal anzurufen und ohne es danach abzufragen", ZEITGRENZE, async (t) => {
  const vergleich = seedCall({
    id: VERGLEICHSANRUF,
    provider: "telnyx",
    costProfile: "telnyx_outbound_el_convai",
    answeredAt: isoVor(5),
    startedAt: isoVor(5),
    maxDurationS: 3600,
    elevenlabsConversationId: VERGLEICHSGESPRAECH,
  });
  const { srv, anbieter } = await starteHermes(t, {
    env: { ...NEUER_WEG, ELEVENLABS_RESULT_POLL_MS: "1000", FRISTEN_TAKT_MS: "50" },
    calls: [vergleich],
    gespraeche: { conv_1: { callee: ZIEL, tenant_token: mandantenTokenFuer({ geheimnis: WERKZEUG_GEHEIMNIS, mandant: BOOTSTRAP_TENANT_ID }) } },
  });
  for (const anweisung of AUFTRAG_SCHON_ERTEILT_SQL) await srv.sql(anweisung);
  await srv.sql(ALLE_PLAETZE_BELEGEN_SQL);
  await uhrAnhalten(srv);

  assert.equal((await starteAnruf(srv, ZIEL)).status, 200);
  await srv.warteBis(t, async () => (await anrufAnsZiel(srv)).elevenlabsConversationId === "conv_1", [anbieter.ereignisse]);
  await srv.hintergrund.abwarten();
  const abfragenBeimUebernehmen = anbieter.gespraechsabfragen("conv_1");

  await setzeFrist(srv.sql, { callId: VERGLEICHSANRUF, art: "abfrage", inZeit: "-1 hour" });
  const vorher = anbieter.gespraechsabfragen(VERGLEICHSGESPRAECH);
  for (const abfragen of [1, 2, 3]) {
    await uhrVorstellen(srv, 2_000);
    await srv.warteBis(t, () => anbieter.gespraechsabfragen(VERGLEICHSGESPRAECH) >= vorher + abfragen, [anbieter.ereignisse]);
    await srv.hintergrund.abwarten();
  }
  assert.equal(anbieter.gespraechsabfragen("conv_1"), abfragenBeimUebernehmen, "Abfragen zu conv_1, nachdem das Vergleichsgespräch dreimal abgefragt wurde");
  assert.equal((await anrufAnsZiel(srv)).status, "active");
  assert.equal(anbieter.elevenLabsAuftraege().length, 0, "weitere Aufträge an ElevenLabs");
  assert.equal(anbieter.telnyxWahlen().length, 0, "Wahlen bei Telnyx");
});
