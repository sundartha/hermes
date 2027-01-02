import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mock, test } from "node:test";

import { mitVerbindung, POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { gemeinsameUmgebung } from "../gemeinsam/zwei-prozesse.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";

const ZEITGRENZE_MS = 120_000;
const TAKT_MS = 10_000;

test("Lebenszeichen: eine haengende Uebernahme haelt das Lebenszeichen nicht auf und wird nicht angereiht", { timeout: ZEITGRENZE_MS }, async (t) => {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return;
  Object.assign(process.env, gemeinsameUmgebung(db.adresse, {}));
  const speicher = await import("../../src/store/eingang.ts");
  const { warteBis } = await import("../pg-helpers.js");
  const { postgresAenderungen } = await import("../anrufe/hermes-mit-postgres.js");
  await speicher.oeffneSpeicher();
  const aenderungen = await postgresAenderungen(t, db.adresse);
  const aufrufeGemeldet = new EventEmitter();
  const bis = (bedingung) => warteBis(t, { quellen: [aenderungen, aufrufeGemeldet] }, bedingung);
  const verwaltung = new URL(process.env[POSTGRES_VARIABLE]);
  verwaltung.pathname = new URL(db.adresse).pathname;
  await mitVerbindung(verwaltung.href, async (sql) => {
    const gemeldet = async () => (await sql.query(`SELECT gemeldet_um::text AS um FROM instanz_lebenszeichen`)).rows.map((zeile) => zeile.um);
    mock.timers.enable({ apis: ["setInterval"] });
    t.after(() => mock.timers.reset());
    let aufrufe = 0;
    let freigeben = () => {};
    const takt = await speicher.starteInstanzTakt({
      nachMeldung: () => {
        aufrufe += 1;
        aufrufeGemeldet.emit("aenderung");
        return new Promise((fertig) => {
          freigeben = fertig;
        });
      },
    });
    const [start] = await gemeldet();
    mock.timers.tick(TAKT_MS);
    await bis(() => aufrufe === 1);
    mock.timers.tick(TAKT_MS);
    await bis(async () => (await gemeldet())[0] !== start);
    const zweiter = (await gemeldet())[0];
    mock.timers.tick(TAKT_MS);
    await bis(async () => (await gemeldet())[0] !== zweiter);
    assert.equal(aufrufe, 1, "solange die Uebernahme laeuft, startet kein Takt eine zweite");
    freigeben();
    await new Promise((fertig) => setImmediate(fertig));
    mock.timers.tick(TAKT_MS);
    await bis(() => aufrufe === 2);
    freigeben();
    await takt.stoppen();
    await takt.abmelden();
    assert.deepEqual(await gemeldet(), []);
  });
});
