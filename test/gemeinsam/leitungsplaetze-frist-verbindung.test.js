import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { makePostgresLeitungsplaetze } from "../../src/store/eingang.js";
import { createPgPoolRunner } from "../../src/store/pg-runner.js";
import { mitVerbindung } from "./postgres-datenbank.js";
import { starteWeiche } from "./einfrierbare-leitung.js";
import { echteDatenbankMitRolle, verwaltungArbeitetFuer } from "./test-rolle.js";
import { legeLaufendenAnrufAn } from "../anrufe/laufender-anruf.js";
import { adminAdresse, postgresVorhanden, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const FRIST_MS = 5_000;
const OFFEN = "noch keine Antwort";
const BELEGEN = Object.freeze({ callId: "call_frist", tenantId: "tenant_frist", weg: "elevenlabs", hoechstzahlKunde: 2 });

const antwortOderOffen = (lauf) => Promise.race([lauf, new Promise((fertig) => setImmediate(fertig, OFFEN))]);

async function antwortetGenauNachDerFrist(t, lauf, erwartet) {
  t.mock.timers.tick(FRIST_MS - 1);
  assert.deepEqual(await antwortOderOffen(lauf), OFFEN, "Antwort nach 4.999 ms");
  t.mock.timers.tick(1);
  assert.deepEqual(await antwortOderOffen(lauf), erwartet, "Antwort nach 5.000 ms");
}

async function poolUeberWeiche(t) {
  const { adresse } = await echteDatenbankMitRolle(t);
  const weiche = await starteWeiche(new URL(adresse));
  const ueber = new URL(adresse);
  ueber.hostname = "127.0.0.1";
  ueber.port = String(weiche.port);
  const pool = await createPgPoolRunner(ueber.href);
  t.after(async () => {
    weiche.schliessen();
    await pool.close();
  });
  return { weiche, runner: pool.runner };
}

async function beginHaengt(t) {
  const { weiche, runner } = await poolUeberWeiche(t);
  await runner.withClient((client) => client.query("SELECT 1"));
  weiche.einfrieren();
  return { runner, haengt: () => warteBis(t, { quellen: [weiche.ereignisse] }, () => weiche.zurueckgehalten() > 0) };
}

async function verbindungsaufbauHaengt(t) {
  const { weiche, runner } = await poolUeberWeiche(t);
  weiche.einfrieren();
  return { runner, haengt: () => warteBis(t, { quellen: [weiche.ereignisse] }, () => weiche.angenommen() > 0) };
}

for (const [name, stelleHer] of [
  ["Antwortet die Datenbank auf einer offenen Verbindung nicht mehr", beginHaengt],
  ["Kommt keine Verbindung zur Datenbank zustande", verbindungsaufbauHaengt],
]) {
  for (const [aktion, erwartet] of [
    ["pruefenAusgehend", "anbieter_voll"],
    ["belegenAusgehend", { entscheidung: "anbieter_voll" }],
  ]) {
    test(`${name}, lehnt ${aktion} den Anruf nach genau 5 Sekunden ab`, { timeout: ZEITGRENZE_MS }, async (t) => {
      if (!postgresVorhanden()) return;
      const { runner, haengt } = await stelleHer(t);
      t.mock.timers.enable({ apis: ["setTimeout"] });
      const lauf = makePostgresLeitungsplaetze(runner)[aktion](BELEGEN);
      await haengt();
      await antwortetGenauNachDerFrist(t, lauf, erwartet);
    });
  }
}

test("Wird erst nach 5 Sekunden eine Verbindung frei, ist der Anruf abgelehnt und belegt auch spaeter keinen Leitungsplatz", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  const { adresse } = await echteDatenbankMitRolle(t);
  await (await starteHermesAufEchtemPostgres(adresse)).stop();
  await mitVerbindung(adminAdresse(adresse), async (verbindung) => {
    const sql = (text, werte) => verbindung.query(text, werte);
    await verwaltungArbeitetFuer(sql, BELEGEN.tenantId);
    await legeLaufendenAnrufAn(sql, BELEGEN);
  });
  const { runner, poolZustand, close } = await createPgPoolRunner(adresse, { max: 1 });
  t.after(close);
  const einzigeVerbindung = Promise.withResolvers();
  const belegt = Promise.withResolvers();
  const halter = runner.withClient(() => {
    belegt.resolve();
    return einzigeVerbindung.promise;
  });
  await belegt.promise;
  const ereignisse = new EventEmitter();
  const plaetze = makePostgresLeitungsplaetze({
    withClient(arbeit) {
      const lauf = runner.withClient(arbeit);
      ereignisse.emit("aenderung");
      return lauf;
    },
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lauf = plaetze.belegenAusgehend(BELEGEN);
  await warteBis(t, { quellen: [ereignisse] }, () => poolZustand().wartend === 1);

  await antwortetGenauNachDerFrist(t, lauf, { entscheidung: "anbieter_voll" });
  einzigeVerbindung.resolve();
  await halter;

  assert.deepEqual((await plaetze.belegung()).map(({ belegt: anzahl }) => anzahl), [0, 0]);
});
