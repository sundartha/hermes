import assert from "node:assert/strict";
import { test } from "node:test";

import { createPgPoolRunner } from "../../src/store/eingang.js";
import { echteDatenbank } from "../gemeinsam/postgres-datenbank.js";
import { legeMandantAn, makePgStore } from "../pg-helpers.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const KUNDE = "t_paket_postgres";
const AUFTRAG = "7f3b0f52-6f0e-4a55-9d43-0a1f6b1d8c11";
const BESTELLT = new Date("2026-01-02T10:00:00.000Z");
const BEZAHLT = new Date("2026-01-02T10:05:00.000Z");

test("Ein bestelltes Paket über 10 Minuten zu 599 Cent liest Hermes über die Verbindung des Betriebs mit Zahlen statt Texten, offen ohne Zahlungszeitpunkt und bezahlt mit", ZEITGRENZE, async (t) => {
  const datenbank = await echteDatenbank(t);
  if (!datenbank) return;
  const { runner, close } = await createPgPoolRunner(datenbank.adresse);
  t.after(close);
  const store = makePgStore(runner);
  await store.init();
  await legeMandantAn(await datenbank.verbinden(), KUNDE);
  const bestellt = { rechnung: "in_postgres", auftrag: AUFTRAG, paket: "small", minuten: 10, preisCents: 599, sprache: "de", bestelltAt: BESTELLT };

  await store.minutenpaketAnlegen(KUNDE, { ...bestellt, zustimmungWortlaut: "Zustimmung" });
  const offene = await store.offeneMinutenpakete(KUNDE);
  await store.minutenpaketGutschreiben(KUNDE, "in_postgres", BEZAHLT);
  const bezahlt = await store.minutenpaketZumAuftrag(KUNDE, AUFTRAG);

  assert.deepEqual(offene, [{ ...bestellt, bezahltAt: null, storniertAt: null }], "vor der Zahlung");
  assert.deepEqual(bezahlt, { ...bestellt, bezahltAt: BEZAHLT, storniertAt: null }, "nach der Zahlung");
});
