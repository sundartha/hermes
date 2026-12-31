import assert from "node:assert/strict";
import { test } from "node:test";

import { stoereDatenbank, sucheUeberAlleKunden } from "../gemeinsam/datenbank-stoerung.js";
import { startMitDatenbank } from "./2973-h7b-start-helfer.js";

test("H7b-12: kann Hermes beim Start die laufenden Anrufe nicht lesen, startet kein Server, und der Start meldet den Fehler der Datenbank", async (t) => {
  let stoerung;
  const vorDemStart = async (db) => {
    stoerung = await stoereDatenbank(t, (text) => db.query(text), sucheUeberAlleKunden("anruf_frist"));
  };
  const { fehler, server } = await startMitDatenbank({ vorDemStart });
  assert.equal(fehler?.message, stoerung.meldung);
  assert.equal(server, undefined);
  await stoerung.beheben();
});
