import assert from "node:assert/strict";
import { test } from "node:test";

import { isoVor } from "../_iel-inbound-harness.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { seedCall, seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import {
  ANRUF_ANLEGEN_SQL,
  ANRUF_BEENDEN_SQL,
  FRIST_SQL,
  GESPRAECH,
  LOESCHEN_GESPERRT_TEXT,
  MINUTENTAKT_AUF_SIGNAL,
  MINUTE_MS,
  STAND_SQL,
  STUNDE_MS,
  SUCHTEXT_IM_HANDBUCH_TRANSKRIPT_UEBERFAELLIG,
  ZEILE_ANLEGEN_SQL,
  beendetOhneSchliessen,
  gibLoeschenFrei,
  laufGescheitertZeile,
  sperreLoeschen,
  starteMinutenlauf,
  ueberfaelligImNaechstenExport,
  ueberfaelligWerte,
  zeilenMit,
} from "./transkript-lauf-hilfen.js";
import { transkriptGeschlossen } from "./transkript-protokoll.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const UEBER_24_STUNDEN_MS = 24 * STUNDE_MS + MINUTE_MS;
const UNTER_24_STUNDEN_MS = 23 * STUNDE_MS;
const ANGENOMMEN_VOR_S = 20;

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

const MODELL_NICHT_ERREICHBAR = Object.freeze({ ANTHROPIC_BASE_URL: "http://127.0.0.1:9", LLM_MAX_RETRIES: "0" });

async function mitHermes(t, { anrufe = [], zusammenfassungScheitert = false } = {}, ablauf) {
  const empfaenger = await startEmpfaenger();
  let srv;
  try {
    srv = await starteHermesAufPglite({
      seed: seedState({ settings: { allowSummaries: zusammenfassungScheitert }, calls: anrufe }),
      env: {
        ...(zusammenfassungScheitert ? MODELL_NICHT_ERREICHBAR : {}),
        METRIKEN_OTLP_URL: empfaenger.url,
        METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN,
        METRIKEN_INTERVALL_MS: "50",
        ...MINUTENTAKT_AUF_SIGNAL,
      },
    });
    await ablauf({ t, srv, empfaenger });
  } finally {
    await srv?.stop();
    await empfaenger.stop();
  }
}

const standVon = async (srv, name) => (await srv.sql(STAND_SQL, [callId(name)])).rows[0];
const zeilenVon = async (srv, name) => (await standVon(srv, name)).zeilen;
const ohneSchliessen = (srv, name, endeVorMs) =>
  beendetOhneSchliessen(srv.sql, { callId: callId(name), tenantId: BOOTSTRAP_TENANT_ID, endeVorMs });

function standVorLauf({ srv, empfaenger }) {
  return { vorher: ueberfaelligWerte(empfaenger.exporte).at(-1) ?? null, exportAb: empfaenger.exporte.length, ausgabeAb: srv.stdout.length };
}

async function geschlossenNachLauf({ t, srv }, name) {
  starteMinutenlauf(srv);
  await srv.warteBis(t, () => transkriptGeschlossen(srv.sql, callId(name)));
}

const neuerUeberfaelligWert = (empfaenger, stand) => ueberfaelligWerte(empfaenger.exporte.slice(stand.exportAb)).find((wert) => wert !== stand.vorher);

async function erwarteLaufZaehlt({ t, srv, empfaenger }, stand, { erwartet, meldung }) {
  const laufEnde = () => {
    const gescheitert = laufGescheitertZeile(srv.stdout.slice(stand.ausgabeAb));
    if (gescheitert) return { gescheitert };
    const wert = neuerUeberfaelligWert(empfaenger, stand);
    return wert === undefined ? undefined : { wert };
  };
  const ende = await srv.warteBis(t, laufEnde, [empfaenger.ereignisse]);
  assert.equal(ende.gescheitert, undefined, `der Minutenlauf ist als Ganzes gescheitert, statt hermes.transcript.overdue zu zaehlen: ${ende.gescheitert}`);
  assert.equal(ende.wert, erwartet, meldung);
}

async function erwarteImNaechstenExport(dienst, erwartet, meldung) {
  assert.equal(await ueberfaelligImNaechstenExport(dienst), erwartet, meldung);
}

async function zaehlenderLauf(dienst, erwartet, meldung) {
  const stand = standVorLauf(dienst);
  starteMinutenlauf(dienst.srv);
  await erwarteLaufZaehlt(dienst, stand, { erwartet, meldung });
}

test("K3.1: eine Zeile, die nach dem Schliessen des Transkripts eintrifft, ist nach dem naechsten Minutenlauf geloescht", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, { anrufe: [laufenderAnruf("spaet")] }, async (dienst) => {
    const { srv } = dienst;
    const antwort = await abrufMitFrist(`${srv.localUrl}/voice/status?callId=${callId("spaet")}`, {
      method: "POST",
      body: new URLSearchParams({ CallStatus: "completed" }),
    });
    assert.equal(antwort.status, HTTP_OK);
    await srv.abschlussAbwarten();
    await srv.warteBis(t, () => transkriptGeschlossen(srv.sql, callId("spaet")));
    const geschlossenUm = (await standVon(srv, "spaet")).transcript_closed_at;

    await srv.sql(ZEILE_ANLEGEN_SQL, [callId("spaet"), BOOTSTRAP_TENANT_ID, "caller", "Hallo? Sind Sie noch da?", isoVor(0)]);
    assert.equal(await zeilenVon(srv, "spaet"), 1, "Voraussetzung: die verspaetete Zeile steht in transcript_segment");

    await geschlossenNachLauf(dienst, "spaet");
    assert.equal(await zeilenVon(srv, "spaet"), 0, "nach dem Lauf hat der Anruf keine Zeile mehr");
    assert.equal((await standVon(srv, "spaet")).transcript_closed_at, geschlossenUm, "der Lauf verschiebt den Zeitpunkt des Schliessens nicht");
  });
});

test("K3.2: endet ein Anruf, ist sein Transkript 24 Stunden nach dem Ende faellig", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, {}, async ({ srv }) => {
    await ohneSchliessen(srv, "frist", 0);
    const { rows } = await srv.sql(FRIST_SQL, [callId("frist")]);
    assert.equal(rows[0].frist_passt, true, "transcript_delete_by ist ended_at + 24 Stunden");
  });
});

test("K3.2: ein Transkript, dessen Anruf vor 24 h + 1 min endete, loescht der Minutenlauf, eines von vor 23 h bleibt, solange seine Zusammenfassung scheitert", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, { zusammenfassungScheitert: true }, async (dienst) => {
    const { srv } = dienst;
    await ohneSchliessen(srv, "alt", UEBER_24_STUNDEN_MS);
    await ohneSchliessen(srv, "jung", UNTER_24_STUNDEN_MS);
    assert.equal(await zeilenVon(srv, "alt"), GESPRAECH.length, "Voraussetzung: das alte Transkript steht noch");

    await geschlossenNachLauf(dienst, "alt");
    const alt = await standVon(srv, "alt");
    assert.equal(alt.zeilen, 0, "nach 24 h + 1 min hat der Anruf keine Zeile mehr");
    assert.notEqual(alt.transcript_closed_at, null, "der Lauf setzt transcript_closed_at");
    const jung = await standVon(srv, "jung");
    assert.equal(jung.zeilen, GESPRAECH.length, "nach 23 h bleibt das Transkript, weil seine Zusammenfassung noch nachgeholt werden soll");
    assert.equal(jung.transcript_closed_at, null, "nach 23 h ist das Transkript nicht geschlossen");
  });
});

test("K3.3: scheitert das Loeschen faelliger Transkripte, zaehlt jeder Lauf hermes.transcript.overdue um die Zahl der nicht geloeschten Anrufe hoch", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, { zusammenfassungScheitert: true }, async (dienst) => {
    const { srv } = dienst;
    await erwarteImNaechstenExport(dienst, 0, "nach dem Start steht hermes.transcript.overdue mit 0 im Export");
    for (const name of ["gesperrt_1", "gesperrt_2", "frei"]) await ohneSchliessen(srv, name, UEBER_24_STUNDEN_MS);
    await ohneSchliessen(srv, "jung_gesperrt", UNTER_24_STUNDEN_MS);
    await sperreLoeschen(srv.sql, ["gesperrt_1", "gesperrt_2", "jung_gesperrt"].map(callId));

    const vorErstemLauf = standVorLauf(dienst);
    await geschlossenNachLauf(dienst, "frei");
    await erwarteLaufZaehlt(dienst, vorErstemLauf, { erwartet: 2, meldung: "erster Lauf: zwei faellige Transkripte sind nicht geloescht, das noch nicht faellige zaehlt nicht" });
    assert.equal(await zeilenVon(srv, "gesperrt_1"), GESPRAECH.length, "Voraussetzung: das gesperrte Transkript steht noch");

    const fehlzeile = () => zeilenMit(srv.stdout.slice(vorErstemLauf.ausgabeAb), LOESCHEN_GESPERRT_TEXT).find((zeile) => zeile.includes(callId("gesperrt_1")));
    const zeile = await srv.warteBis(t, fehlzeile);
    const suchtext = SUCHTEXT_IM_HANDBUCH_TRANSKRIPT_UEBERFAELLIG;
    assert.ok(zeile.includes(`${suchtext}${callId("gesperrt_1")}`), `wer nach docs/betrieb/alarme/transkript-ueberfaellig.md in den Logs nach "${suchtext}" sucht, findet die Fehlerzeile mit der Anrufkennung; die Zeile lautet: ${zeile}`);

    await zaehlenderLauf(dienst, 4, "zweiter Lauf: dieselben zwei Transkripte zaehlen noch einmal");

    await gibLoeschenFrei(srv.sql);
    await geschlossenNachLauf(dienst, "gesperrt_1");
    assert.equal(await zeilenVon(srv, "gesperrt_2"), 0, "ohne Sperre loescht der Lauf auch das zweite Transkript");
    await erwarteImNaechstenExport(dienst, 4, "gelingt das Loeschen, steigt nichts");
    assert.equal(await zeilenVon(srv, "jung_gesperrt"), GESPRAECH.length, "das noch nicht faellige Transkript, dessen Zusammenfassung scheitert, bleibt");
  });
});

test("K3.4: ein Anruf, der vor dem Einspielen endete (ohne transcript_delete_by), behaelt seine Zeilen", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, {}, async (dienst) => {
    const { srv } = dienst;
    await ohneSchliessen(srv, "vorher", 2 * UEBER_24_STUNDEN_MS);
    await srv.sql("UPDATE call SET transcript_delete_by = NULL WHERE id = $1", [callId("vorher")]);
    await ohneSchliessen(srv, "nachher", UEBER_24_STUNDEN_MS);

    await geschlossenNachLauf(dienst, "nachher");
    const vorher = await standVon(srv, "vorher");
    assert.equal(vorher.zeilen, GESPRAECH.length, "der alte Anruf behaelt seine Zeilen");
    assert.equal(vorher.transcript_closed_at, null);
  });
});

test("Kriterium 3: ein Anruf, der mit unlesbarer Endzeit endet, hat nach dem naechsten Minutenlauf kein Transkript mehr", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, {}, async (dienst) => {
    const { srv } = dienst;
    const beginn = isoVor(ANGENOMMEN_VOR_S);
    await srv.sql(ANRUF_ANLEGEN_SQL, [callId("kaputt"), BOOTSTRAP_TENANT_ID, beginn]);
    for (const zeile of GESPRAECH) await srv.sql(ZEILE_ANLEGEN_SQL, [callId("kaputt"), BOOTSTRAP_TENANT_ID, zeile.role, zeile.text, beginn]);
    await srv.sql(ANRUF_BEENDEN_SQL, [callId("kaputt"), "kaputt"]);
    assert.equal(await zeilenVon(srv, "kaputt"), GESPRAECH.length, "Voraussetzung: das Transkript steht noch");

    await geschlossenNachLauf(dienst, "kaputt");
    const stand = await standVon(srv, "kaputt");
    assert.equal(stand.zeilen, 0, "auch ohne lesbare Endzeit hat der Anruf keine Zeile mehr");
    assert.notEqual(stand.transcript_closed_at, null, "der Lauf setzt transcript_closed_at");
  });
});

const KUNDE_B = "kunde_b_8555_lauf";
const KUNDE_B_ANLEGEN_SQL = "INSERT INTO tenant (id, status) VALUES ($1, 'active')";
const ARBEIT_KAPUTT_FUNKTION_SQL = `CREATE OR REPLACE FUNCTION transkript_arbeit_kaputt_8555() RETURNS trigger AS $$ BEGIN
  RAISE EXCEPTION 'mandant_arbeit kaputt 8555'; END $$ LANGUAGE plpgsql`;
const ARBEIT_KAPUTT_TRIGGER_SQL = `CREATE TRIGGER transkript_arbeit_kaputt_8555 BEFORE UPDATE OR DELETE ON mandant_arbeit
  FOR EACH ROW WHEN (OLD.art = 'transkript' AND OLD.tenant_id = '${KUNDE_B}') EXECUTE FUNCTION transkript_arbeit_kaputt_8555()`;

test("Kriterium 3: scheitert der Lauf bei einem Kunden ausserhalb des einzelnen Anrufs, zaehlt hermes.transcript.overdue trotzdem jeden Lauf hoch", { timeout: ZEITGRENZE_MS }, async (t) => {
  await mitHermes(t, {}, async (dienst) => {
    const { srv } = dienst;
    await erwarteImNaechstenExport(dienst, 0, "nach dem Start steht hermes.transcript.overdue mit 0 im Export");
    await srv.sql(KUNDE_B_ANLEGEN_SQL, [KUNDE_B]);
    await ohneSchliessen(srv, "a_gesperrt", UEBER_24_STUNDEN_MS);
    for (const name of ["b_faellig_1", "b_faellig_2"]) await beendetOhneSchliessen(srv.sql, { callId: callId(name), tenantId: KUNDE_B, endeVorMs: UEBER_24_STUNDEN_MS });
    await sperreLoeschen(srv.sql, [callId("a_gesperrt")]);
    await srv.sql(ARBEIT_KAPUTT_FUNKTION_SQL);
    await srv.sql(ARBEIT_KAPUTT_TRIGGER_SQL);

    await zaehlenderLauf(dienst, 3, "erster Lauf: das gesperrte Transkript von Kunde A und die zwei faelligen von Kunde B, dessen Lauf scheitert, zaehlen");
    await zaehlenderLauf(dienst, 6, "zweiter Lauf: solange der Fehler besteht, zaehlen alle drei wieder");
  });
});
