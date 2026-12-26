import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { LEITUNGSPLATZ_DB_FRIST_MS } from "../../src/begriffe/speicher.ts";
import { makePostgresLeitungsplaetze } from "../../src/store.js";
import { legeLaufendenAnrufAn } from "../anrufe/laufender-anruf.js";
import { makePgTestStore, warteBis } from "../pg-helpers.js";

const CALL_ID = "call_eingehend_bleibt";
const BELEGEN = Object.freeze({ callId: CALL_ID, tenantId: "tenant_ebg", weg: "elevenlabs", maxDauerS: 60, hoechstzahlKunde: 2 });
const FREIGEBEN = "DELETE FROM leitungsplatz WHERE call_id = $1";
const ZEITGRENZE_MS = 120_000;

const weiter = () => new Promise((fertig) => setImmediate(fertig));

async function runnerMitOffenemCommit() {
  const { runner: pglite, db } = await makePgTestStore();
  await legeLaufendenAnrufAn((text, werte) => db.query(text, werte), BELEGEN);
  const aufrufe = [];
  const zustand = { commitFertig: null, ereignisse: new EventEmitter() };
  const steuere = (echt) => ({
    query(text, parameter) {
      aufrufe.push({ text, parameter });
      if (text === "COMMIT") {
        return new Promise((fertig) => {
          zustand.commitFertig = fertig;
          zustand.ereignisse.emit("aenderung", "commit");
        });
      }
      if (text === FREIGEBEN) zustand.ereignisse.emit("aenderung", "freigabe");
      return echt.query(text, parameter);
    },
  });
  return { aufrufe, zustand, runner: { withClient: (arbeit) => pglite.withClient((echt) => arbeit(steuere(echt))) } };
}

async function spaeterCommit(t, aktion) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => t.mock.timers.reset());
  const { runner, aufrufe, zustand } = await runnerMitOffenemCommit();
  const lauf = makePostgresLeitungsplaetze(runner)[aktion](BELEGEN);
  await warteBis(t, { quellen: [zustand.ereignisse] }, () => zustand.commitFertig);
  t.mock.timers.tick(LEITUNGSPLATZ_DB_FRIST_MS);
  t.mock.method(console, "error", () => {});
  const antwort = await lauf;
  t.mock.timers.reset();
  zustand.commitFertig({ rows: [] });
  if (aktion === "belegenAusgehend") {
    await warteBis(t, { quellen: [zustand.ereignisse] }, () => aufrufe.some((a) => a.text === FREIGEBEN));
  } else {
    await weiter();
    await weiter();
  }
  return { antwort, loeschungen: aufrufe.filter((a) => a.text === FREIGEBEN) };
}

test("belegenEingehend: COMMIT nach der Frist loescht die Zeile des laufenden Anrufs nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { loeschungen } = await spaeterCommit(t, "belegenEingehend");
  assert.deepEqual(loeschungen, []);
});

test("belegenAusgehend: COMMIT nach der Frist antwortet anbieter_voll und loescht genau die Zeile der callId", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { antwort, loeschungen } = await spaeterCommit(t, "belegenAusgehend");
  assert.deepEqual(antwort, { entscheidung: "anbieter_voll" });
  assert.deepEqual(loeschungen.map((a) => a.parameter), [[CALL_ID]]);
});
