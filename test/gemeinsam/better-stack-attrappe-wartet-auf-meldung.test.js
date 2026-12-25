import assert from "node:assert/strict";
import { test } from "node:test";

import { abrufMitFrist } from "./antwortfrist.mjs";
import { starteBetterStackAttrappe } from "./better-stack-attrappe.mjs";
import { mitKurzerFrist } from "./kurze-antwortfrist.mjs";

const ZEITGRENZE = { timeout: 30_000 };
const RUNDEN_FUER_EINEN_ABBRUCH = 20;
const VORFALL = { text: "Hermes ist gestört", incident: { id: "vorfall-spaet", status: "open" } };

const naechsteRunde = () => new Promise((fertig) => setImmediate(fertig));

test("Better-Stack-Attrappe: kommt die Meldung erst, nachdem jede eigene Frist abgelaufen wäre, bekommt der wartende Test sie trotzdem", ZEITGRENZE, async (t) => {
  const attrappe = await starteBetterStackAttrappe();
  t.after(() => attrappe.close());
  await mitKurzerFrist(async () => {
    const ergebnis = attrappe.aufMeldungen(1).catch((fehler) => `nicht gewartet: ${fehler.message}`);
    for (let runde = 0; runde < RUNDEN_FUER_EINEN_ABBRUCH; runde += 1) await naechsteRunde();
    await abrufMitFrist(attrappe.url, { method: "POST", body: JSON.stringify(VORFALL) });
    const meldungen = await ergebnis;
    assert.ok(Array.isArray(meldungen), `Das Warten endete vor der Meldung: ${meldungen}`);
    assert.deepEqual(meldungen.map(({ id, text }) => ({ id, text })), [{ id: VORFALL.incident.id, text: VORFALL.text }]);
  });
});
