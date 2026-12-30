import assert from "node:assert/strict";

import { OWNER_TEST_FIRST_NAME, makeTelnyxSigner, nowSeconds, seedCall, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import {
  AUFGABE, ZUSAMMENFASSUNG,
  beideLeitungenAufgelegt, folgenVon, legeVerbundenenAnrufAn, legeEingehendenAnrufAn, letzteZeile, meldeEndstatus, starteModell, starteTelnyxUndGespraeche, umgebungNachAuflegen, werkzeug,
} from "./gespraech-nach-auflegen.js";
import { ENDE_SQL } from "./leitung-nachfrage-attrappe.js";
import { legeZuletztBeendetenZeugenAn, zeugeIstDurch } from "./minutenlauf-zeuge.js";
import { MINUTENTAKT_AUF_SIGNAL, MINUTE_MS, ZEILE_ANLEGEN_SQL, starteMinutenlauf } from "./transkript-lauf-hilfen.js";
import { transkriptGeschlossen } from "./transkript-protokoll.js";

const HTTP_OK = 200;
const BETREIBER = seedCall().tenantId;
const TAKT_MS = 50;
const ABFRAGE_IM_GESPRAECH_MS = 1_000;
export const SEKUNDE_MS = 1_000;
export const ERSTER_ABRUF_NACH_MS = 60 * SEKUNDE_MS;
export const LETZTER_ABRUF_NACH_MS = 600 * SEKUNDE_MS;
export const ZWEITER_VERSUCH_NACH_MS = 5 * MINUTE_MS + SEKUNDE_MS;
export const DRITTER_VERSUCH_NACH_MS = 30 * MINUTE_MS + SEKUNDE_MS;
const KOSTENLAUF_AB_MS = 2 * MINUTE_MS;

const REGULAER_BEENDET = Object.freeze({ status: "completed", grund: null });

const NAECHSTER_ABRUF_SQL = `SELECT (extract(epoch FROM f.faellig_um) * 1000)::float8 AS ms, c.ended_at AS ende
  FROM anruf_frist f JOIN call c ON c.id = f.call_id WHERE f.call_id = $1 AND f.art = 'abfrage'`;
const ZEILEN_LOESCHEN_SQL = "DELETE FROM transcript_segment WHERE call_id = $1";
const KOSTEN_SQL = "SELECT count(*)::int AS anzahl FROM anruf_kosten WHERE call_id = $1";
const TRANSKRIPT_GESCHLOSSEN_SQL = "UPDATE call SET transcript_closed_at = $2 WHERE id = $1";

export async function starteWelt({ allowSummaries = true, uhrVorMs = 0, env = {}, weitereMandanten = [] } = {}) {
  const anbieter = await starteTelnyxUndGespraeche();
  const modell = await starteModell();
  const signer = makeTelnyxSigner();
  const schliesse = async () => {
    await anbieter.close();
    await modell.close();
  };
  try {
    const srv = await starteHermesAufTestdatenbank({
      env: { ...umgebungNachAuflegen({ anbieter, modell, signer, taktMs: TAKT_MS, pollMs: ABFRAGE_IM_GESPRAECH_MS }), ...MINUTENTAKT_AUF_SIGNAL, ...env },
      seed: seedState({
        settings: { allowSummaries },
        tenants: [{ id: BETREIBER, status: "active", ownerName: "Jonas Beispiel", firstName: OWNER_TEST_FIRST_NAME }, ...weitereMandanten],
      }),
    });
    const neu = {
      srv, anbieter, modell, signer,
      jetztMs: nowSeconds() * SEKUNDE_MS - uhrVorMs,
      letzterAbrufNachMs: Number(env.ERGEBNIS_WARTEZEIT_MS ?? LETZTER_ABRUF_NACH_MS),
      async vergehen(ms) {
        this.jetztMs += ms;
        await stelleUhr(this);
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
  assert.deepEqual(await beideLeitungenAufgelegt([srv, srv], { callId, signer, jetztMs }), [HTTP_OK, HTTP_OK]);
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

export async function wartetAufNaechstenAbruf(t, welt, callId) {
  const { srv, anbieter, modell, jetztMs, letzterAbrufNachMs } = welt;
  const gelesen = {};
  const inSekunden = (ms) => `${ms / SEKUNDE_MS} s`;
  const abrufGeplant = async () => {
    const { rows: [frist] } = await srv.sql(NAECHSTER_ABRUF_SQL, [callId]);
    const endeMs = Date.parse(frist?.ende);
    const erwartet = jetztMs - endeMs < ERSTER_ABRUF_NACH_MS ? ERSTER_ABRUF_NACH_MS : letzterAbrufNachMs;
    Object.assign(gelesen, { erwartet: inSekunden(erwartet), geplant: inSekunden(frist?.ms - endeMs) });
    return modell.aufrufe(callId).length > 0 || gelesen.geplant === gelesen.erwartet;
  };
  await warteAuf(
    () => `${callId} ist aufgelegt und noch ohne Ergebnis: Hermes liest das Gespräch das nächste Mal ${gelesen.erwartet} nach dem Auflegen, geplant ist ${gelesen.geplant}`,
    (signal) => srv.warteBis({ signal }, abrufGeplant, [anbieter.ereignisse, modell.ereignisse]),
    t.signal,
  );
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
  const beendetUm = new Date(jetztMs - KOSTENLAUF_AB_MS).toISOString();
  const zeuge = await legeZuletztBeendetenZeugenAn(srv, { beendetUm });
  await srv.sql(TRANSKRIPT_GESCHLOSSEN_SQL, [zeuge, beendetUm]);
  await srv.sql(ZEILE_ANLEGEN_SQL, [zeuge, BETREIBER, "agent", "Guten Tag.", beendetUm]);
  starteMinutenlauf(srv);
  await srv.warteBis(t, async () => (await zeugeIstDurch(srv, zeuge)) && transkriptGeschlossen(srv.sql, zeuge));
}

export async function kostenzeilen(srv, callId) {
  const { rows: [{ anzahl }] } = await srv.sql(KOSTEN_SQL, [callId]);
  return anzahl;
}
