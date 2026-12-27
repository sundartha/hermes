import assert from "node:assert/strict";

import { neueAnrufNummer } from "../anrufe/el-bein-attrappe.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { vorspannMandanten } from "./vorspann-fahrzeug.js";

let vergebeneNummern = 0;

export const kundenJeFall = (kennung, anzahl) =>
  vorspannMandanten({ kennung, anzahl, angaben: { ownerName: "Jonas Beispiel", firstName: "Jonas" } });

export async function sendeAuftrag({ srv, anbieter, mandanten }, felder = {}) {
  const to = neueAnrufNummer((vergebeneNummern += 1));
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...mandanten.naechster().kopf },
    body: JSON.stringify({ to, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren.", ...felder }),
  });
  const { calls } = await srv.leseSpeicher();
  return {
    status: antwort.status,
    koerper: await antwort.json(),
    anrufe: calls.filter((anruf) => anruf.direction === "outbound" && anruf.to === to),
    waehlauftraege: anbieter.waehlaufrufe.filter((auftrag) => auftrag.to === to),
  };
}

export function pruefeAbgelehnt({ status, koerper, anrufe, waehlauftraege }, erwarteterFehler) {
  assert.equal(status, 400, JSON.stringify(koerper));
  assert.deepEqual(koerper, erwarteterFehler, "Fehlerkennung mit Feld und Grenze");
  assert.deepEqual(anrufe, [], "kein Anruf angelegt");
  assert.deepEqual(waehlauftraege, [], "kein Waehlauftrag beim Anbieter");
}

export function gewaehlterAnruf({ status, koerper, anrufe, waehlauftraege }) {
  assert.equal(status, 500, `die Eingabe ist angenommen, erst der Anbieter bricht die Wahl ab: ${JSON.stringify(koerper)}`);
  assert.equal(anrufe.length, 1, "genau ein Anruf angelegt");
  assert.equal(waehlauftraege.length, 1, "genau ein Waehlauftrag beim Anbieter");
  return anrufe[0];
}
