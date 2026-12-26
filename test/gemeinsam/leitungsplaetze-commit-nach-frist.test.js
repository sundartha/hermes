import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { LEITUNGSPLATZ_DB_FRIST_MS } from "../../src/begriffe/speicher.ts";
import { makePostgresLeitungsplaetze } from "../../src/store.js";
import { legeLaufendenAnrufAn } from "../anrufe/laufender-anruf.js";
import { makePgTestStore, warteBis } from "../pg-helpers.js";

const CALL_ID = "call_commit_nach_frist";
const BELEGEN = Object.freeze({ callId: CALL_ID, tenantId: "tenant_cnf", weg: "elevenlabs", maxDauerS: 60, hoechstzahlKunde: 2 });
const FREIGEBEN = "DELETE FROM leitungsplatz WHERE call_id = $1";
const ZEITGRENZE_MS = 120_000;

const weiter = () => new Promise((fertig) => setImmediate(fertig));

async function runnerMitOffenemCommit({ freigabeFehler = false } = {}) {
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
      if (text === FREIGEBEN && freigabeFehler) return Promise.reject(new Error("Freigabe kaputt"));
      return echt.query(text, parameter);
    },
  });
  return { aufrufe, zustand, runner: { withClient: (arbeit) => pglite.withClient((echt) => arbeit(steuere(echt))) } };
}

function bisCommitOffen(t, zustand) {
  return warteBis(t, { quellen: [zustand.ereignisse] }, () => zustand.commitFertig);
}

const freigaben = (aufrufe) => aufrufe.filter((a) => a.text === FREIGEBEN);

for (const [name, aktion] of [["belegenAusgehend", "belegenAusgehend"], ["belegenEingehend", "belegenEingehend"]]) {
  test(`${name}: COMMIT nach der Frist gibt nur ausgehend den Platz der callId wieder frei`, { timeout: ZEITGRENZE_MS }, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    t.after(() => t.mock.timers.reset());
    const { runner, aufrufe, zustand } = await runnerMitOffenemCommit();
    const lauf = makePostgresLeitungsplaetze(runner)[aktion](BELEGEN);
    await bisCommitOffen(t, zustand);
    t.mock.timers.tick(LEITUNGSPLATZ_DB_FRIST_MS);
    const antwort = await lauf;
    t.mock.timers.reset();
    if (aktion === "belegenAusgehend") assert.deepEqual(antwort, { entscheidung: "anbieter_voll" });
    assert.equal(freigaben(aufrufe).length, 0);
    zustand.commitFertig({ rows: [] });
    if (aktion === "belegenAusgehend") {
      await warteBis(t, { quellen: [zustand.ereignisse] }, () => freigaben(aufrufe).length > 0);
    } else {
      await weiter();
      await weiter();
    }
    assert.deepEqual(freigaben(aufrufe).map((a) => a.parameter), aktion === "belegenAusgehend" ? [[CALL_ID]] : []);
  });
}

test("COMMIT rechtzeitig: nichts wird freigegeben, Entscheidung frei", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { runner, aufrufe, zustand } = await runnerMitOffenemCommit();
  const lauf = makePostgresLeitungsplaetze(runner).belegenAusgehend(BELEGEN);
  await bisCommitOffen(t, zustand);
  zustand.commitFertig({ rows: [] });
  assert.deepEqual(await lauf, { entscheidung: "frei" });
  await weiter();
  assert.equal(freigaben(aufrufe).length, 0);
});

test("Freigabe nach spaetem COMMIT scheitert: Antwort bleibt anbieter_voll, Fehler ohne Wurf protokolliert", { timeout: ZEITGRENZE_MS }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => t.mock.timers.reset());
  const meldungGeschrieben = new EventEmitter();
  let meldungenGeschrieben = 0;
  const protokoll = t.mock.method(console, "error", () => {
    meldungenGeschrieben += 1;
    meldungGeschrieben.emit("aenderung", "meldung");
  });
  const { runner, aufrufe, zustand } = await runnerMitOffenemCommit({ freigabeFehler: true });
  const lauf = makePostgresLeitungsplaetze(runner).belegenAusgehend(BELEGEN);
  await bisCommitOffen(t, zustand);
  t.mock.timers.tick(LEITUNGSPLATZ_DB_FRIST_MS);
  assert.deepEqual(await lauf, { entscheidung: "anbieter_voll" });
  t.mock.timers.reset();
  zustand.commitFertig({ rows: [] });
  await warteBis(t, { quellen: [zustand.ereignisse, meldungGeschrieben] }, () => freigaben(aufrufe).length > 0 && meldungenGeschrieben > 0);
  assert.equal(freigaben(aufrufe).length, 1);
  const meldungen = protokoll.mock.calls.map((c) => c.arguments.join(" "));
  assert.ok(meldungen.some((m) => m.includes("Freigabe kaputt") && m.includes("[leitungsplaetze]")));
});
