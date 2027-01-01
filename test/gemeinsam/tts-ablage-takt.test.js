import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { ladeSprachdienste } from "../../src/elevenlabs/registry.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { warteBis } from "../pg-helpers.js";
import { datenbankAntwortetWeiter, oeffneSpeicherMitHaltestellen, ohneZuWarten } from "./speicher-mit-haltestellen.js";

const ZEITGRENZE_MS = 120_000;
const TOKEN = "token-takt";
const SATZ = Buffer.from([0xff, 0xfb, 0x90, 0x00]);
const EINE_MELDUNG_JE_TRANSAKTION_SQL = `CREATE FUNCTION nachfrage_melden() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  PERFORM pg_notify('nachfrage', 'immer derselbe Text'); RETURN NULL; END $$;
  CREATE TRIGGER nachfrage_melden AFTER DELETE ON tts_ablage FOR EACH STATEMENT EXECUTE FUNCTION nachfrage_melden();
  LISTEN nachfrage`;

async function zaehleNachfragen(db) {
  const melder = await db.verbinden();
  const ereignisse = new EventEmitter();
  let anzahl = 0;
  melder.on("notification", () => {
    anzahl += 1;
    ereignisse.emit("aenderung");
  });
  await melder.query(EINE_MELDUNG_JE_TRANSAKTION_SQL);
  const angekommen = async () => {
    await datenbankAntwortetWeiter({ sql: (text) => melder.query(text) });
    return anzahl;
  };
  return { angekommen, bisZurErsten: (t) => warteBis(t, { quellen: [ereignisse] }, () => anzahl >= 1) };
}

test("Wartet ein Abruf auf einen Satz, der noch erzeugt wird, fragt er die Datenbank erst nach 100 Millisekunden wieder und liefert dann den Satz", { timeout: ZEITGRENZE_MS }, async (t) => {
  const speicher = await oeffneSpeicherMitHaltestellen(t);
  if (!speicher) return;
  const { ttsAblage } = await ladeSprachdienste();
  const nachfragen = await zaehleNachfragen(speicher.db);
  const erzeugung = Promise.withResolvers();
  steuereTestUhr({ art: "anhalten" });
  t.after(() => steuereTestUhr({ art: "vorstellen", ms: ZEITGRENZE_MS }));

  const { fertig } = await ttsAblage.ablegen(TOKEN, { contentType: "audio/mpeg", bytes: erzeugung.promise });
  const abruf = ttsAblage.holen(TOKEN);
  await nachfragen.bisZurErsten(t);
  erzeugung.resolve(SATZ);
  assert.equal(await fertig, true, "der Satz ist abgelegt");
  assert.equal(await nachfragen.angekommen(), 1, "Nachfragen, bevor Zeit vergeht");

  steuereTestUhr({ art: "vorstellen", ms: 99 });
  assert.equal(await nachfragen.angekommen(), 1, "Nachfragen in den ersten 99 Millisekunden");

  steuereTestUhr({ art: "vorstellen", ms: 1 });
  const geholt = await ohneZuWarten(abruf, "Der Abruf hat den fertigen Satz nach 100 Millisekunden nicht geliefert");
  assert.deepEqual(geholt, { bytes: SATZ, contentType: "audio/mpeg" }, "der abgerufene Satz");
  assert.equal(await nachfragen.angekommen(), 2, "Nachfragen nach 100 Millisekunden");
});
