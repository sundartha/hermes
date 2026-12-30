import assert from "node:assert/strict";
import { test } from "node:test";

import { verlangeEingestelltenKunden } from "../gemeinsam/kundenregel.js";
import { ERGEBNIS_DEUTSCH, eingehenderAnruf, ergebnisVon, starteHermes, starteUebersetzer } from "./ergebnis-uebersetzer.js";

test("Gibt die Datenbank Übersetzungen nur dem eingestellten Kunden, bekommt er ein Ergebnis beim zweiten Abruf im selben Wortlaut, und das Modell übersetzt nur einmal", { timeout: 120_000 }, async (t) => {
  const modell = await starteUebersetzer();
  t.after(() => modell.close());
  const srv = await starteHermes(modell, [eingehenderAnruf("call_uebersetzt")]);
  t.after(() => srv.stop());
  await verlangeEingestelltenKunden(srv.sql, ["zusammenfassung_uebersetzt"]);

  const erster = await ergebnisVon(srv, "call_uebersetzt");
  const zweiter = await ergebnisVon(srv, "call_uebersetzt");

  assert.deepEqual({ erster, zweiter, modellanfragen: modell.ergebnisAnfragen().length }, { erster: ERGEBNIS_DEUTSCH, zweiter: ERGEBNIS_DEUTSCH, modellanfragen: 1 });
});
