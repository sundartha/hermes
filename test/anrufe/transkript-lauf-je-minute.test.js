import assert from "node:assert/strict";
import { test } from "node:test";

import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { dateiKontext } from "../gemeinsam/datei-kontext.js";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { exporteAbJetzt, startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import {
  ANRUF_ANLEGEN_SQL,
  ANRUF_BEENDEN_SQL,
  GESPRAECH,
  MINUTENTAKT_AUF_SIGNAL,
  MINUTE_MS,
  STAND_SQL,
  STUNDE_MS,
  ZEILE_ANLEGEN_SQL,
  beendetOhneSchliessen,
  gibLoeschenFrei,
  sperreLoeschen,
  starteMinutenlauf,
  ueberfaelligImNaechstenExport,
  ueberfaelligWerte,
} from "./transkript-lauf-hilfen.js";
import { transkriptGeschlossen } from "./transkript-protokoll.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const UEBER_24_STUNDEN_MS = 24 * STUNDE_MS + MINUTE_MS;
const UNTER_24_STUNDEN_MS = 23 * STUNDE_MS;
const ANGENOMMEN_VOR_S = 20;
const LOESCHEN_SICHER_FREI_SQL = "DROP TRIGGER IF EXISTS transkript_loeschen_gesperrt_8555 ON transcript_segment";

const callId = (name) => `call_8555_lauf_${name}`;

function laufenderAnruf(name) {
  const angenommenUm = isoVor(ANGENOMMEN_VOR_S);
  return seedCall({
    id: callId(name),
    direction: "outbound",
    status: "active",
    goal: "Termin vereinbaren",
    startedAt: angenommenUm,
    answeredAt: angenommenUm,
    maxDurationS: 3600,
    transcript: GESPRAECH.map((zeile) => ({ ...zeile, at: angenommenUm })),
  });
}

const KUNDE_MIT_ZUSAMMENFASSUNG = "kunde_mit_zusammenfassung_8555_lauf";
const KUNDE_B = "kunde_b_8555_lauf";
const KUNDE_ANLEGEN_SQL = "INSERT INTO tenant (id, status) VALUES ($1, 'active')";
const ZUSAMMENFASSUNG_ERLAUBEN_SQL = `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data)
  VALUES ($1, 'Hermes', 'Guten Tag', false, false, true, false, false)`;

const kontext = dateiKontext();
const empfaenger = await startEmpfaenger();
kontext.after(() => empfaenger.stop());
const srv = await starteHermesAufTestdatenbank({
  seed: seedState({ settings: { allowSummaries: false }, calls: [laufenderAnruf("spaet")] }),
  env: {
    METRIKEN_OTLP_URL: empfaenger.url,
    METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN,
    METRIKEN_INTERVALL_MS: "50",
    ...MINUTENTAKT_AUF_SIGNAL,
  },
});
kontext.after(() => srv.stop());
const ueberfaelligNachDemStart = await ueberfaelligImNaechstenExport({ t: kontext, srv, empfaenger });
await srv.sql(KUNDE_ANLEGEN_SQL, [KUNDE_MIT_ZUSAMMENFASSUNG]);
await srv.sql(ZUSAMMENFASSUNG_ERLAUBEN_SQL, [KUNDE_MIT_ZUSAMMENFASSUNG]);

const standVon = async (name) => (await srv.sql(STAND_SQL, [callId(name)])).rows[0];
const zeilenVon = async (name) => (await standVon(name)).zeilen;
const ohneSchliessen = (name, { tenantId, endeVorMs }) => beendetOhneSchliessen(srv.sql, { callId: callId(name), tenantId, endeVorMs });

async function geschlossenNachLauf(t, name) {
  starteMinutenlauf(srv);
  await srv.warteBis(t, () => transkriptGeschlossen(srv.sql, callId(name)));
}

const ueberfaellig = (t) => ueberfaelligImNaechstenExport({ t, srv, empfaenger });

async function neuUeberfaelligeNach(t, lauf) {
  const vorher = await ueberfaellig(t);
  const danachErfasste = exporteAbJetzt(empfaenger);
  await lauf();
  const geaendert = () => ueberfaelligWerte(danachErfasste()).find((wert) => wert !== vorher);
  const nachher = await warteAuf(
    () => `hermes.transcript.overdue soll nach dem Minutenlauf steigen, gemeldet ist weiter ${vorher}`,
    (signal) => srv.warteBis({ signal }, geaendert, [empfaenger.ereignisse]),
    t.signal,
  );
  return nachher - vorher;
}

const minutenlauf = async () => starteMinutenlauf(srv);

test("K3.1: eine Zeile, die nach dem Schliessen des Transkripts eintrifft, ist nach dem naechsten Minutenlauf geloescht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId("spaet")}`, {
    method: "POST",
    body: new URLSearchParams({ CallStatus: "completed" }),
  });
  assert.equal(antwort.status, HTTP_OK);
  await srv.hintergrund.abwarten();
  await srv.warteBis(t, () => transkriptGeschlossen(srv.sql, callId("spaet")));
  const geschlossenUm = (await standVon("spaet")).transcript_closed_at;

  await srv.sql(ZEILE_ANLEGEN_SQL, [callId("spaet"), BOOTSTRAP_TENANT_ID, "caller", "Hallo? Sind Sie noch da?", isoVor(0)]);
  assert.equal(await zeilenVon("spaet"), 1, "Voraussetzung: die verspaetete Zeile steht in transcript_segment");

  await geschlossenNachLauf(t, "spaet");
  assert.equal(await zeilenVon("spaet"), 0, "nach dem Lauf hat der Anruf keine Zeile mehr");
  assert.equal((await standVon("spaet")).transcript_closed_at, geschlossenUm, "der Lauf verschiebt den Zeitpunkt des Schliessens nicht");
});

test("K3.2: ein Transkript, dessen Anruf vor 24 h + 1 min endete, loescht der Minutenlauf, eines von vor 23 h bleibt noch", { timeout: ZEITGRENZE_MS }, async (t) => {
  await ohneSchliessen("alt", { tenantId: KUNDE_MIT_ZUSAMMENFASSUNG, endeVorMs: UEBER_24_STUNDEN_MS });
  await ohneSchliessen("jung", { tenantId: KUNDE_MIT_ZUSAMMENFASSUNG, endeVorMs: UNTER_24_STUNDEN_MS });
  assert.equal(await zeilenVon("alt"), GESPRAECH.length, "Voraussetzung: das alte Transkript steht noch");

  await geschlossenNachLauf(t, "alt");
  const alt = await standVon("alt");
  assert.equal(alt.zeilen, 0, "nach 24 h + 1 min hat der Anruf keine Zeile mehr");
  assert.notEqual(alt.transcript_closed_at, null, "der Lauf setzt transcript_closed_at");
  const jung = await standVon("jung");
  assert.equal(jung.zeilen, GESPRAECH.length, "nach 23 h ist das Transkript noch nicht faellig");
  assert.equal(jung.transcript_closed_at, null, "nach 23 h ist das Transkript nicht geschlossen");
});

test("K3.3: scheitert das Loeschen faelliger Transkripte, zaehlt jeder Lauf hermes.transcript.overdue um die Zahl der nicht geloeschten Anrufe hoch", { timeout: ZEITGRENZE_MS }, async (t) => {
  assert.equal(ueberfaelligNachDemStart, 0, "nach dem Start steht hermes.transcript.overdue mit 0 im Export");
  for (const name of ["gesperrt_1", "gesperrt_2", "frei"]) await ohneSchliessen(name, { tenantId: KUNDE_MIT_ZUSAMMENFASSUNG, endeVorMs: UEBER_24_STUNDEN_MS });
  await ohneSchliessen("jung_gesperrt", { tenantId: KUNDE_MIT_ZUSAMMENFASSUNG, endeVorMs: UNTER_24_STUNDEN_MS });
  t.after(() => srv.sql(LOESCHEN_SICHER_FREI_SQL));
  await sperreLoeschen(srv.sql, ["gesperrt_1", "gesperrt_2", "jung_gesperrt"].map(callId));

  assert.equal(await neuUeberfaelligeNach(t, () => geschlossenNachLauf(t, "frei")), 2, "erster Lauf: zwei faellige Transkripte sind nicht geloescht, das noch nicht faellige zaehlt nicht");
  assert.equal(await zeilenVon("gesperrt_1"), GESPRAECH.length, "Voraussetzung: das gesperrte Transkript steht noch");
  assert.equal(await neuUeberfaelligeNach(t, minutenlauf), 2, "zweiter Lauf: dieselben zwei Transkripte zaehlen noch einmal");

  const vorDemGelingen = await ueberfaellig(t);
  await gibLoeschenFrei(srv.sql);
  await geschlossenNachLauf(t, "gesperrt_1");
  await srv.hintergrund.abwarten();
  assert.equal(await zeilenVon("gesperrt_2"), 0, "ohne Sperre loescht der Lauf auch das zweite Transkript");
  assert.equal(await ueberfaellig(t), vorDemGelingen, "gelingt das Loeschen, steigt nichts");
  assert.equal(await zeilenVon("jung_gesperrt"), GESPRAECH.length, "das noch nicht faellige Transkript bleibt");
});

test("Kriterium 3: ein Anruf, der mit unlesbarer Endzeit endet, hat nach dem naechsten Minutenlauf kein Transkript mehr", { timeout: ZEITGRENZE_MS }, async (t) => {
  const beginn = isoVor(ANGENOMMEN_VOR_S);
  await srv.sql(ANRUF_ANLEGEN_SQL, [callId("kaputt"), BOOTSTRAP_TENANT_ID, beginn]);
  for (const zeile of GESPRAECH) await srv.sql(ZEILE_ANLEGEN_SQL, [callId("kaputt"), BOOTSTRAP_TENANT_ID, zeile.role, zeile.text, beginn]);
  await srv.sql(ANRUF_BEENDEN_SQL, [callId("kaputt"), "kaputt"]);
  assert.equal(await zeilenVon("kaputt"), GESPRAECH.length, "Voraussetzung: das Transkript steht noch");

  await geschlossenNachLauf(t, "kaputt");
  const stand = await standVon("kaputt");
  assert.equal(stand.zeilen, 0, "auch ohne lesbare Endzeit hat der Anruf keine Zeile mehr");
  assert.notEqual(stand.transcript_closed_at, null, "der Lauf setzt transcript_closed_at");
});

const SPEICHERN_KAPUTT_FUNKTION_SQL = `CREATE OR REPLACE FUNCTION transkript_speichern_kaputt_8555() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION 'Speichern kaputt 8555'; END $$ LANGUAGE plpgsql`;
const SCHEITERT_ERST_BEIM_COMMIT_SQL = `CREATE CONSTRAINT TRIGGER transkript_speichern_kaputt_8555 AFTER UPDATE ON call
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.tenant_id = '${KUNDE_B}') EXECUTE FUNCTION transkript_speichern_kaputt_8555()`;
const SPEICHERN_WIEDER_HEIL_SQL = "DROP TRIGGER IF EXISTS transkript_speichern_kaputt_8555 ON call";

test("Kriterium 3: scheitert das Loeschen bei einem Kunden erst beim COMMIT, zaehlt hermes.transcript.overdue trotzdem jeden Lauf hoch", { timeout: ZEITGRENZE_MS }, async (t) => {
  await srv.sql(KUNDE_ANLEGEN_SQL, [KUNDE_B]);
  await ohneSchliessen("a_gesperrt", { tenantId: BOOTSTRAP_TENANT_ID, endeVorMs: UEBER_24_STUNDEN_MS });
  for (const name of ["b_faellig_1", "b_faellig_2"]) await ohneSchliessen(name, { tenantId: KUNDE_B, endeVorMs: UEBER_24_STUNDEN_MS });
  t.after(async () => {
    await srv.sql(LOESCHEN_SICHER_FREI_SQL);
    await srv.sql(SPEICHERN_WIEDER_HEIL_SQL);
  });
  await sperreLoeschen(srv.sql, [callId("a_gesperrt")]);
  await srv.sql(SPEICHERN_KAPUTT_FUNKTION_SQL);
  await srv.sql(SCHEITERT_ERST_BEIM_COMMIT_SQL);

  assert.equal(await neuUeberfaelligeNach(t, minutenlauf), 3, "erster Lauf: das gesperrte Transkript von Kunde A und die zwei faelligen von Kunde B, deren COMMIT scheitert, zaehlen");
  assert.equal(await neuUeberfaelligeNach(t, minutenlauf), 3, "zweiter Lauf: solange der Fehler besteht, zaehlen alle drei wieder");
});
