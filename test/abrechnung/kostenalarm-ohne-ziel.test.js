import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesImTestprozess } from "./server-mit-testdatenbank.js";

const ZEITGRENZE_MS = 120_000;

const laufendesHermes = await starteHermesImTestprozess({ alarmPostfach: "" });

test("KV2-1 (e) Verhalten: ohne Alarmziel schreibt der Serverstart 'kosten_alarm_ohne_ziel' ins Prüfprotokoll", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = laufendesHermes();
  const eintraege = await hermes.warteAufProtokoll("kosten_alarm_ohne_ziel", undefined, t);
  assert.equal(eintraege.length, 1, "genau ein Eintrag aus dem Serverstart");
  assert.equal(eintraege[0].detail, "kanaele=keine", "der Eintrag nennt nur die Kanal-Art, kein Ziel");
  assert.equal(hermes.testPostfach.length, 0, "ohne Alarmziel geht keine Mail hinaus");
});
