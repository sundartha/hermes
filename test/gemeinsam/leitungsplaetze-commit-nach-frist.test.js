import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { makePostgresLeitungsplaetze } from "../../src/store/eingang.js";
import { legeLaufendenAnrufAn } from "../anrufe/laufender-anruf.js";
import { bisDatenbankRuhig, makePgTestStore, warteBis } from "../pg-helpers.js";
import { stoereDatenbank } from "./datenbank-stoerung.js";

const CALL_ID = "call_commit_nach_frist";
const BELEGEN = Object.freeze({ callId: CALL_ID, tenantId: "tenant_cnf", weg: "elevenlabs", hoechstzahlKunde: 2 });
const BEIDE_PLAETZE = [
  { callId: CALL_ID, anbieter: "elevenlabs" },
  { callId: CALL_ID, anbieter: "telnyx" },
];
const FREIGEBEN_SCHEITERT = Object.freeze({ tabelle: "leitungsplatz", bei: "DELETE", wenn: `OLD.call_id = '${CALL_ID}'` });
const FRIST_MS = 5_000;
const ZEITGRENZE_MS = 120_000;

async function belegenMitGehaltenemCommit(t, { stoerung } = {}) {
  t.after(() => t.mock.timers.reset());
  const { runner, db } = await makePgTestStore();
  const sql = (text, werte) => db.query(text, werte);
  await legeLaufendenAnrufAn(sql, BELEGEN);
  const gestoert = stoerung && (await stoereDatenbank(t, sql, stoerung));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ereignisse = new EventEmitter();
  const freigabe = Promise.withResolvers();
  let commitWartet = false;
  const haeltCommit = (client) => ({
    ...client,
    async query(text, werte) {
      if (text === "COMMIT") {
        commitWartet = true;
        ereignisse.emit("aenderung");
        await freigabe.promise;
      }
      return client.query(text, werte);
    },
  });
  const plaetze = makePostgresLeitungsplaetze({ withClient: (arbeit) => runner.withClient((client) => arbeit(haeltCommit(client))) });
  const antwort = plaetze.belegenAusgehend(BELEGEN);
  await warteBis(t, { quellen: [ereignisse] }, () => commitWartet);
  return {
    antwort,
    gestoert,
    async commitAusfuehren() {
      freigabe.resolve();
      await bisDatenbankRuhig(runner);
    },
    async belegtePlaetze() {
      const { rows } = await sql('SELECT call_id AS "callId", anbieter FROM leitungsplatz ORDER BY anbieter');
      return rows;
    },
  };
}

test("Speichert die Datenbank die Leitungsplaetze erst nach der Frist, ist der Anruf abgelehnt und kein Platz bleibt belegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { antwort, commitAusfuehren, belegtePlaetze } = await belegenMitGehaltenemCommit(t);
  t.mock.timers.tick(FRIST_MS);
  assert.deepEqual(await antwort, { entscheidung: "anbieter_voll" });
  await commitAusfuehren();
  assert.deepEqual(await belegtePlaetze(), []);
});

test("Speichert die Datenbank die Leitungsplaetze rechtzeitig, darf der Anruf starten und seine Plaetze bleiben belegt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { antwort, commitAusfuehren, belegtePlaetze } = await belegenMitGehaltenemCommit(t);
  t.mock.timers.tick(FRIST_MS - 1);
  await commitAusfuehren();
  assert.deepEqual(await antwort, { entscheidung: "frei" });
  assert.deepEqual(await belegtePlaetze(), BEIDE_PLAETZE);
});

test("Scheitert nach der Frist auch das Freigeben der Leitungsplaetze, bleibt der Anruf abgelehnt und Hermes laeuft weiter", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { antwort, gestoert, commitAusfuehren, belegtePlaetze } = await belegenMitGehaltenemCommit(t, { stoerung: FREIGEBEN_SCHEITERT });
  t.mock.timers.tick(FRIST_MS);
  assert.deepEqual(await antwort, { entscheidung: "anbieter_voll" });
  await commitAusfuehren();
  assert.deepEqual(await belegtePlaetze(), BEIDE_PLAETZE);
  await gestoert.beheben();
});
