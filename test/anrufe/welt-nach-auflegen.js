import assert from "node:assert/strict";

import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import {
  AUFGABE, ZUSAMMENFASSUNG,
  folgenVon, legeVerbundenenAnrufAn, legeEingehendenAnrufAn, letzteZeile, meldeEndstatus, meldeLeitungAufgelegt, starteModell, starteTelnyxUndGespraeche, umgebungNachAuflegen, werkzeug,
} from "./gespraech-nach-auflegen.js";
import { calleeVon, elVon, ENDE_SQL } from "./leitung-nachfrage-attrappe.js";
import { ANRUF_ANLEGEN_SQL, MINUTENTAKT_AUF_SIGNAL, MINUTE_MS, ZEILE_ANLEGEN_SQL, starteMinutenlauf } from "./transkript-lauf-hilfen.js";
import { transkriptGeschlossen } from "./transkript-protokoll.js";

const HTTP_OK = 200;
const BETREIBER = seedCall().tenantId;
const TAKT_MS = 50;
export const ABSTAND_MS = 1_000;
export const SEKUNDE_MS = 1_000;
export const ZWEITER_VERSUCH_NACH_MS = 5 * MINUTE_MS + SEKUNDE_MS;
export const DRITTER_VERSUCH_NACH_MS = 30 * MINUTE_MS + SEKUNDE_MS;
const KOSTENLAUF_AB_MS = 2 * MINUTE_MS;

const REGULAER_BEENDET = Object.freeze({ status: "completed", grund: null });

const NAECHSTE_ABFRAGE_SQL = `SELECT (extract(epoch FROM faellig_um) * 1000)::float8 AS ms FROM anruf_frist WHERE call_id = $1 AND art = 'abfrage'`;
const ZEILEN_LOESCHEN_SQL = "DELETE FROM transcript_segment WHERE call_id = $1";
const KOSTEN_SQL = "SELECT count(*)::int AS anzahl FROM anruf_kosten WHERE call_id = $1";
const SCHEITERN_UND_SCHLIESSEN_SQL = "UPDATE call SET status = 'failed', ended_at = $2::text, transcript_closed_at = $2::text::timestamptz WHERE id = $1";

export async function starteWelt({ allowSummaries = true, uhrVorMs = 0, env = {}, weitereMandanten = [] } = {}) {
  const anbieter = await starteTelnyxUndGespraeche();
  const modell = await starteModell();
  const signer = makeTelnyxSigner();
  const schliesse = async () => {
    await anbieter.close();
    await modell.close();
  };
  try {
    const srv = await starteHermesAufPglite({
      env: { ...umgebungNachAuflegen({ anbieter, modell, signer, taktMs: TAKT_MS, pollMs: ABSTAND_MS }), ...MINUTENTAKT_AUF_SIGNAL, ...env },
      seed: seedState({
        settings: { allowSummaries },
        tenants: [{ id: BETREIBER, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }, ...weitereMandanten],
      }),
    });
    const neu = {
      srv, anbieter, modell, signer,
      jetztMs: nowSeconds() * SEKUNDE_MS - uhrVorMs,
      zeugen: 0,
      async vergehen(ms) {
        this.jetztMs += ms;
        await stelleUhr(this);
      },
      neuerZeuge() {
        this.zeugen += 1;
        return `call_zeuge_${this.zeugen}`;
      },
      async stop() {
        await this.srv.stop();
        await schliesse();
      },
    };
    await stelleUhr(neu);
    return neu;
  } catch (fehler) {
    await schliesse();
    throw fehler;
  }
}

const stelleUhr = ({ srv, jetztMs }) => srv.uhr.stellen(new Date(jetztMs).toISOString());

export const warte = (t, { srv, anbieter, modell }, { worauf, bis }) =>
  warteAuf(() => worauf, (signal) => srv.warteBis({ signal }, bis, [anbieter.ereignisse, modell.ereignisse]), t.signal);

export async function verbunden({ srv, jetztMs }, callId) {
  await legeVerbundenenAnrufAn(srv.sql, { callId, tenantId: BETREIBER, jetztMs });
  return callId;
}

export async function verbundenOhneZeilen(welt, callId) {
  await verbunden(welt, callId);
  await welt.srv.sql(ZEILEN_LOESCHEN_SQL, [callId]);
  return callId;
}

export async function legeAuf({ srv, signer, jetztMs }, callId) {
  for (const leitung of [calleeVon(callId), elVon(callId)])
    assert.equal(await meldeLeitungAufgelegt(srv, { callId, leitung, signer, jetztMs }), HTTP_OK, `Antwort auf das Ende von ${leitung}`);
}

export async function aufgelegt(welt, callId) {
  await verbunden(welt, callId);
  await legeAuf(welt, callId);
  return callId;
}

export async function eingehend({ srv, jetztMs }, callId, { tenantId = BETREIBER, mitGespraech = true } = {}) {
  await legeEingehendenAnrufAn(srv.sql, { callId, tenantId, jetztMs, mitGespraech });
  return callId;
}

export const endstatus = ({ srv, signer, jetztMs }, callId, angaben = {}) => meldeEndstatus(srv, { callId, signer, jetztMs, ...angaben });

export async function eingehendAufgelegt(welt, callId, angaben) {
  await eingehend(welt, callId, angaben);
  assert.equal(await endstatus(welt, callId), HTTP_OK);
  return callId;
}

export async function endeVon({ srv }, callId) {
  const { rows: [zeile] } = await srv.sql(ENDE_SQL, [callId]);
  return { status: zeile.status, grund: zeile.failure_reason, ende: zeile.ended_at && new Date(zeile.ended_at).toISOString(), minuten: zeile.minuten, buchungen: zeile.buchungen };
}

export async function posteingang({ srv }, callId) {
  const { entries } = await werkzeug(srv, "check_inbox", { include_seen: true, language: "de" });
  return entries.filter((eintrag) => eintrag.call_id === callId).map(({ result_summary }) => result_summary);
}

export async function gefragtOhneErgebnis(t, welt, callId) {
  const { srv, modell, jetztMs } = welt;
  await warte(t, welt, { worauf: `${callId} ist aufgelegt und noch ohne Ergebnis, also muss Hermes ElevenLabs weiter nach dem Gespräch fragen`, bis: async () => {
    const { rows } = await srv.sql(NAECHSTE_ABFRAGE_SQL, [callId]);
    return modell.aufrufe(callId).length > 0 || rows[0]?.ms === jetztMs + ABSTAND_MS;
  } });
  assert.equal(modell.aufrufe(callId).length, 0, "ElevenLabs hat das Gespräch noch nicht fertig, also darf Hermes es noch nicht bewerten");
}

export const ergebnisVon = ({ srv }, callId) => werkzeug(srv, "get_call_result", { call_id: callId });

export const ergebnisDa = (t, welt, callId) =>
  warte(t, welt, { worauf: `get_call_result sagt für ${callId} nicht mehr, dass das Ergebnis noch kommt (result_pending: false)`, bis: async () => {
    const ergebnis = await ergebnisVon(welt, callId);
    return ergebnis.result_pending === false && ergebnis;
  } });

export async function erwarteNochOffen(welt, callId, { ende = REGULAER_BEENDET, meldungen = 0 } = {}) {
  const { status, failure_reason: grund } = await werkzeug(welt.srv, "get_call_status", { call_id: callId });
  assert.deepEqual({ status, grund }, ende);
  const { result_pending, result_summary, reached } = await ergebnisVon(welt, callId);
  assert.deepEqual(
    { result_pending, result_summary, reached },
    { result_pending: true, result_summary: null, reached: null },
    "solange das Gespräch nicht fertig ist, sagt Hermes, dass das Ergebnis noch kommt, und schließt nicht aus der Begrüßung, wer erreicht wurde",
  );
  const { meldungen: bisher } = await folgenVon(welt.srv.sql, callId);
  assert.equal(bisher.length, meldungen, JSON.stringify(bisher));
}

export async function erwarteErgebnisAusGanzemGespraech(t, welt, { callId, modellaufrufe = 1, meldungenVorher = 0 }) {
  const ergebnis = await ergebnisDa(t, welt, callId);
  assert.equal(ergebnis.result_summary, ZUSAMMENFASSUNG);
  await warte(t, welt, { worauf: `Meldung an den Kunden über das Ergebnis von ${callId}`, bis: async () => {
    const { meldungen: bisher } = await folgenVon(welt.srv.sql, callId);
    return bisher.length > meldungenVorher;
  } });
  const aufrufe = welt.modell.aufrufe(callId);
  assert.equal(aufrufe.length, modellaufrufe, "Zahl der bezahlten Bewertungen");
  for (const aufruf of aufrufe) assert.ok(aufruf.includes(letzteZeile(callId)), "bewertet wird das ganze Gespräch bis zur letzten Zeile");
  const { meldungen, aufgaben, zeilen } = await folgenVon(welt.srv.sql, callId);
  const ueberErgebnis = meldungen.filter((meldung) => meldung.includes(ZUSAMMENFASSUNG));
  assert.deepEqual([ueberErgebnis.length, meldungen.length], [1, meldungenVorher + 1], `das Ergebnis wird genau einmal gemeldet: ${JSON.stringify(meldungen)}`);
  assert.deepEqual(aufgaben, [AUFGABE]);
  assert.equal(zeilen, 0, "nach dem Ergebnis ist das Transkript gelöscht");
  return ergebnis;
}

export async function erwarteKeineAuswertungMoeglich(t, welt, { callId, modellaufrufe = 0, ende = REGULAER_BEENDET, meldungen: erwarteteMeldungen = 0 }) {
  const ergebnis = await ergebnisDa(t, welt, callId);
  assert.deepEqual(
    { summary: ergebnis.result_summary, reached: ergebnis.reached },
    { summary: null, reached: null },
    "ohne Auswertung bleibt offen, wer erreicht wurde, auch wenn nur die Begrüßung vorliegt",
  );
  const { status, failure_reason: grund } = await werkzeug(welt.srv, "get_call_status", { call_id: callId });
  assert.deepEqual({ status, grund }, ende, "das Ausbleiben der Auswertung ändert nichts daran, wie der Anruf endete");
  assert.equal(welt.modell.aufrufe(callId).length, modellaufrufe);
  const { meldungen, zeilen } = await folgenVon(welt.srv.sql, callId);
  assert.equal(meldungen.length, erwarteteMeldungen, JSON.stringify(meldungen));
  assert.equal(zeilen, 0, "das Transkript ist gelöscht");
}

const anfragenZu = ({ modell }, callId) => modell.aufrufe(callId).length;

export const bewertungBegonnen = (t, welt, { callId, aufrufe }) =>
  warte(t, welt, { worauf: `${aufrufe}. Versuch, ${callId} zu bewerten`, bis: () => anfragenZu(welt, callId) >= aufrufe });

export async function bewertungGescheitert(t, welt, { callId, aufrufe }) {
  await bewertungBegonnen(t, welt, { callId, aufrufe });
  await erwarteNochOffen(welt, callId);
  assert.equal(anfragenZu(welt, callId), aufrufe);
}

export async function minutenlauf(t, welt) {
  const { srv, jetztMs } = welt;
  const zeuge = welt.neuerZeuge();
  const vor = (ms) => new Date(jetztMs - ms).toISOString();
  await srv.sql(ANRUF_ANLEGEN_SQL, [zeuge, BETREIBER, vor(KOSTENLAUF_AB_MS + MINUTE_MS)]);
  await srv.sql(SCHEITERN_UND_SCHLIESSEN_SQL, [zeuge, vor(KOSTENLAUF_AB_MS)]);
  await srv.sql(ZEILE_ANLEGEN_SQL, [zeuge, BETREIBER, "agent", "Guten Tag.", vor(KOSTENLAUF_AB_MS)]);
  starteMinutenlauf(srv);
  await srv.warteBis(t, async () => (await kostenzeilen(srv, zeuge)) === 1 && transkriptGeschlossen(srv.sql, zeuge));
}

export async function kostenzeilen(srv, callId) {
  const { rows: [{ anzahl }] } = await srv.sql(KOSTEN_SQL, [callId]);
  return anzahl;
}
