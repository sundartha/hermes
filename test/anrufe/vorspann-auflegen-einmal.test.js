import assert from "node:assert/strict";
import test from "node:test";

import { postgresVorhanden } from "./hermes-mit-postgres.js";
import {
  ABRECHNUNG_SQL,
  HTTP_OK,
  bisWartende,
  elAuflegen,
  ereignis,
  istVerarbeitet,
  mitAnbieter,
  platziereUndHebeAb,
} from "./vorspann-zwei-instanzen-hilfen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ZEITGRENZE_MS = 120_000;
const HTTP_NOT_FOUND = 404;
const HTTP_NICHT_ERREICHBAR = 503;
const ZEILE_SPERREN_SQL = "SELECT id FROM call WHERE id = $1 FOR UPDATE";
const ENDE_SQL = "SELECT status, failure_reason FROM call WHERE id = $1";
const ZEILEN_SQL = "SELECT count(*)::int AS anzahl FROM vorspann_zustand";
const ABLAGE_SQL = "SELECT count(*)::int AS anzahl FROM tts_ablage";
const TOKEN_SQL = "SELECT token FROM vorspann_zustand WHERE call_id = $1";
const ZWEI_INSTANZEN = 2;
const GRUND_JE_ENDE = { completed: null, failed: "zustand_fehlt" };
const VERBRAUCH_SQL = "SELECT calls::int AS anrufe FROM usage";

const anzahl = async (srv, abfrage) => {
  const { rows } = await srv.sql(abfrage);
  return rows[0].anzahl;
};
const ersteZeile = async (srv, abfrage, callId) => (await srv.sql(abfrage, [callId])).rows[0];
const audio = (srv, token) => abrufMitFrist(new URL(`/voice/tts/${encodeURIComponent(token)}`, srv.b.localUrl).href);

test("Haben beide Instanzen beim Auflegen den Anruf als aktiv gelesen, legt genau eine das EL-Bein auf und der Anruf endet einmal mit passendem Grund", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async (srv) => {
    const { callId } = await platziereUndHebeAb(t, srv);
    const { rows: zeile } = await srv.sql(TOKEN_SQL, [callId]);
    const token = zeile[0].token;
    await srv.warteBis(t, () => istVerarbeitet(srv.b, callId, "abgehoben"));
    await srv.sql("BEGIN");
    const antworten = [];
    try {
      await srv.sql(ZEILE_SPERREN_SQL, [callId]);
      antworten.push(ereignis(srv.signer, srv.a, { callId, art: "call.hangup", kennung: "a" }));
      await bisWartende(t, { sperren: srv.sperren }, 1);
      await srv.warteBis(t, async () => (await anzahl(srv, ZEILEN_SQL)) === 0);
      antworten.push(ereignis(srv.signer, srv.b, { callId, art: "call.hangup", kennung: "b" }));
      await bisWartende(t, { sperren: srv.sperren }, ZWEI_INSTANZEN);
    } finally {
      await srv.sql("COMMIT");
    }
    assert.deepEqual((await Promise.all(antworten)).map((antwort) => antwort.status), [HTTP_OK, HTTP_OK]);
    await srv.warteBis(t, async () => (await ersteZeile(srv, ENDE_SQL, callId)).status !== "active");
    await srv.warteBis(t, async () => (await ersteZeile(srv, ABRECHNUNG_SQL, callId)).billed_at !== null);
    await srv.warteBis(t, () => [srv.a, srv.b].every((instanz) => istVerarbeitet(instanz, callId, "aufgelegt")));
    assert.equal(elAuflegen(srv.aufrufe).length, 1, "das EL-Bein wird genau einmal aufgelegt");
    const ende = await ersteZeile(srv, ENDE_SQL, callId);
    assert.equal(ende.failure_reason, GRUND_JE_ENDE[ende.status], `Grund zum Ende ${ende.status}`);
    assert.deepEqual((await srv.sql(VERBRAUCH_SQL)).rows, [{ anrufe: 1 }], "der Anruf ist genau einmal abgerechnet");
    assert.equal(await anzahl(srv, ZEILEN_SQL), 0);
    assert.equal(await anzahl(srv, ABLAGE_SQL), 0);
    assert.equal((await audio(srv, token)).status, HTTP_NOT_FOUND);
  });
});

const AUFLEGEN_LAEUFT_SQL = "SELECT count(*)::int AS anzahl FROM leitung_auflegen WHERE lease_bis IS NOT NULL";
const ENDE_SPERRE_SQL = `CREATE FUNCTION ende_gesperrt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'ende gesperrt'; END $$;
  CREATE TRIGGER ende_gesperrt BEFORE UPDATE OF status ON call FOR EACH ROW WHEN (NEW.status <> 'active') EXECUTE FUNCTION ende_gesperrt()`;

test("Scheitert das Beenden in der Datenbank beim Auflegen, legt Hermes das EL-Bein trotzdem einmal auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async (srv) => {
    const { callId } = await platziereUndHebeAb(t, srv);
    await srv.sql(ENDE_SPERRE_SQL);
    assert.equal((await ereignis(srv.signer, srv.a, { callId, art: "call.hangup", kennung: "a" })).status, HTTP_NICHT_ERREICHBAR);
    await srv.warteBis(t, async () => elAuflegen(srv.aufrufe).length >= 1 && (await anzahl(srv, AUFLEGEN_LAEUFT_SQL)) === 0);
    assert.equal(elAuflegen(srv.aufrufe).length, 1);
    const { rows } = await srv.sql(ENDE_SQL, [callId]);
    assert.equal(rows[0].status, "active");
  });
});

const ZEILE_LOESCHEN_SQL = "DELETE FROM vorspann_zustand WHERE call_id = $1";
const FREMD_BEENDEN_SQL = "UPDATE call SET status = 'completed', ended_at = started_at WHERE id = $1";

test("Verliert die Instanz ohne Zustandszeile das Beenden, legt sie nicht auf und schreibt keinen Grund", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  await mitAnbieter(t, async (srv) => {
    const { callId } = await platziereUndHebeAb(t, srv);
    await srv.sql(ZEILE_LOESCHEN_SQL, [callId]);
    let antwort;
    await srv.sql("BEGIN");
    try {
      await srv.sql(FREMD_BEENDEN_SQL, [callId]);
      antwort = ereignis(srv.signer, srv.b, { callId, art: "call.hangup", kennung: "b" });
      await bisWartende(t, { sperren: srv.sperren }, 1);
    } finally {
      await srv.sql("COMMIT");
    }
    assert.equal((await antwort).status, HTTP_OK);
    await srv.warteBis(t, () => istVerarbeitet(srv.b, callId, "aufgelegt"));
    assert.equal(elAuflegen(srv.aufrufe).length, 0);
    assert.deepEqual((await srv.sql(ENDE_SQL, [callId])).rows[0], { status: "completed", failure_reason: null });
  });
});
