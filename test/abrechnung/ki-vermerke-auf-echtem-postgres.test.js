import assert from "node:assert/strict";
import { test } from "node:test";

import { config } from "../../src/config.ts";
import { pgSpeicherKonfiguration } from "../gemeinsam/pg-start-umgebung.js";
import { echteDatenbank } from "../gemeinsam/postgres-datenbank.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { legeMandantAn } from "../pg-helpers.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const KUNDE = "t_ki_vermerk_postgres";
const VERMERK_DATIEREN = "UPDATE anruf_ki_offen SET erfasst_am = $2 WHERE id = $1";

const OHNE_PREIS = Object.freeze({
  id: "ki_ohne_preis", tenantId: KUNDE, callId: "call_ohne_preis", zweck: "zusammenfassung", modell: "claude-sonnet-5",
  eingabeTokens: 1000, cacheSchreibTokens: 2000, cacheLeseTokens: 4000, ausgabeTokens: 500,
});
const NICHT_GESPEICHERT = Object.freeze({
  id: "ki_nicht_gespeichert", tenantId: KUNDE, callId: "call_nicht_gespeichert", zweck: "uebersetzung", modell: "claude-sonnet-5",
  eingabeTokens: 7, cacheSchreibTokens: 11, cacheLeseTokens: 0, ausgabeTokens: 3,
});
const OHNE_NUTZUNG = Object.freeze({
  id: "ki_ohne_nutzung", tenantId: KUNDE, callId: "call_ohne_nutzung", zweck: "briefing", modell: "claude-sonnet-5",
  eingabeTokens: 0, cacheSchreibTokens: 0, cacheLeseTokens: 0, ausgabeTokens: 0,
});

test("KI-Antworten, deren Kosten noch fehlen, liest Hermes über die Verbindung des Betriebs mit Tokens als Zahlen statt Texten, die älteste zuerst", ZEITGRENZE, async (t) => {
  const datenbank = await echteDatenbank(t);
  if (!datenbank) return;
  Object.assign(config.store, pgSpeicherKonfiguration(datenbank.adresse));
  const { anrufkosten } = await oeffneSpeicherAn(await import("../../src/store/eingang.js"));
  const db = await datenbank.verbinden();
  await legeMandantAn(db, KUNDE);
  await anrufkosten.kiAntwortVormerken(OHNE_NUTZUNG, "nutzung");
  await anrufkosten.kiAntwortVormerken(NICHT_GESPEICHERT, "speicher");
  await anrufkosten.kiAntwortVormerken(OHNE_PREIS, "preis");
  await db.query(VERMERK_DATIEREN, [OHNE_PREIS.id, "2026-01-02T10:00:00.000Z"]);
  await db.query(VERMERK_DATIEREN, [NICHT_GESPEICHERT.id, "2026-01-02T10:05:00.000Z"]);
  await db.query(VERMERK_DATIEREN, [OHNE_NUTZUNG.id, "2026-01-02T10:10:00.000Z"]);

  const offene = await anrufkosten.offeneKiAntworten();

  assert.deepEqual(offene, [
    { ...OHNE_PREIS, grund: "preis", erfasstAm: "2026-01-02T10:00:00.000Z" },
    { ...NICHT_GESPEICHERT, grund: "speicher", erfasstAm: "2026-01-02T10:05:00.000Z" },
    { ...OHNE_NUTZUNG, grund: "nutzung", erfasstAm: "2026-01-02T10:10:00.000Z" },
  ]);
});
